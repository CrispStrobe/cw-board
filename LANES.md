## Wired 386DX idle VGA text — 2026-12-29

Done. Codex from ec0e300f. The wired VGA renderer reuses idle text
pictures and replaces transferred buffers. Five regression cases failed
on the parent. All 68 VGA, video BIOS and video memory tests passed on
the change. See PLAN.md for the bounded cache and benchmark comparison.

## Wired 386DX CGA text and cursor — 2026-12-29

Done on PR #1008. CGA text uses guest row counts and a wrapping
14-bit cursor. Blink pictures survive timing writes and regenerate
after buffer transfer. All 15 focused CGA checks passed. Nine of the
ten new cases reproduced failures before their fixes.

## Board CI queue — 2026-12-29

Done. Ordinary updates supersede stale checks per PR across five
workflows. Label-triggered and manual runs have separate slots. Only the
corresponding labels start DOS package and AT profile prerequisites.
The inert DOS controls now mock missing saved-ID functions on macOS.
Local checks passed in two serial runs, 32 queue, package and AT checks
plus six DOS acceptance tests. Hosted cancellation still needs observation.

## Wired 386DX VGA register changes — 2026-12-29

Done. Codex from dae3949f. Fixed cursor wrap and incomplete modes and
separated register invalidation for retrace, colour and scanout. All 52
wired VGA, video BIOS and VGA memory checks passed locally. The first
four regression cases failed on the parent. See PLAN.md for frame reuse.

Follow-up in the same lane from 2f0705fa. All nine additional text
readback cases failed before sharing the scan line calculation and passed
afterwards. A comparison of 192 frames matched the previous renderer.
The 52-test run above predates the follow-up.

## Wired 386DX text and planar graphics — 2026-12-29

Done. Codex from 00b24838. Own wired VGA rendering, VGA mode helper,
focused tests and benchmark, P1 notes. All 47 focused checks passed.
Matched 256 frames against the previous renderer and checked glyph and
plane output independently. See the P1 receipt for measurement limits.

## Wired 386DX VGA scanout — 2026-12-29

Done. Codex from 4296eef3. Direct palette lookup for unshifted 256-colour
rows, cached palette and a running guest benchmark. All 45 focused checks
passed including wrap, split, panning, DAC updates and mask changes.
See PLAN.md for the three interleaved comparisons.

## Wired 386DX VGA frame reuse — 2026-12-29

Done. Codex at /private/tmp/cw-vga-1229 from e0687320. Own wired VGA,
VGA memory write reporting, focused VGA tests and P1 notes.
Passed 43 distinct checks across wired VGA, VGA BIOS and plane memory.
The repeated-write test reused 28 of 32 frames with exact pixel agreement.

## Wired 386DX instruction cache and text RAM — 2026-12-29

Done. Codex at /private/tmp/cw-dx-slices-1229 from 470621d7.
Check instruction fetches after guest writes to text memory and on restored
banks. Own the direct memory adapter, wired CGA renderer, focused cache tests and P1 notes.

The compiled solver returned 11h after a guest changed its instruction
to load 5Ah. Both solvers now return 5Ah, including when the instruction
straddles two cache lines and the RAM data wires are swapped. Unchanged
CGA frames reuse their sampled bytes. Passed 31 serial checks covering
instruction fetch, batch execution, halt, CGA and edited wiring.

## Wired 386DX phase batches without snapshots — 2026-12-28

Done. Codex, base `f113c34f`. Add a phase count API for the wired board
scheduler and verify it against the existing batch API across halt, wake
and both connectivity solvers. Leave Circuit UI adoption to its own lane.

Five focused halt and IRQ tests passed with both connectivity solvers.

## Wired 386DX hard disk revisions — 2026-12-28

Base `4021e63c`. Expose the ATA commit counter for each wired disk so
Controller can skip unchanged image exports. A checkpoint load invalidates
the host copy. No new guest state or checkpoint format changes.

## Wired 386DX guest LAN scheduling and cleanup — 2026-12-28

Base `3f884c85`. The floppy runner reads live phase and serial counters
without taking full snapshots for LAN scheduling or keyboard pacing.
A serial sample on a retransmit tick yields immediately. Listeners, the
card and gateway are released on early exits and errors. The focused
tests cover COM1 echo, resumed clocks, halted guests, cleanup failures
and the raw floppy CLI. Guest throughput remains unmeasured.

## Wired 386DX printer interrupt timing — 2026-12-27

Owner: Codex. Base: `0d43da9c`. With a 387 present, its phase setup could
clear pending device outputs before the printer and PIC settled. The circuit
now processes the pending phase before the next batch. A boot guest that
timed out in a single large batch now prints the same six bytes and halts
at phase 254371 across three execution schedules. The printer port test
compares full final snapshots at budgets of 1, 600 and 500000 phases.

## Windowless ATA export and reopen verification — DONE, 2026-12-17

Owner: Codex. Base: `25ae8e5`.
Scope: isolate the ATA player checks with `--ata-only`, report per-stage
and total test time on failure, and fix the floppy fixture filename.
Verification: both the focused ATA run and the full windowless WebKit
suite passed against a fresh offline install of PC emulator 0.36.4.
The full run covered floppy swaps, pending ATA write guards, named ATA
export and reopen, boot order, rollback, and Worker cleanup. The probe
reproduced the broken floppy fixture before the correction.
No runtime package files used by Brickwright changed.

## PS/2 polling with automatic reports disabled — DONE, 2026-12-17

Owner: Codex. Base: `bf4691b`.
Scope: accept and retain mouse samples after F5 in Stream Mode so guests
can read them through EB without generating unsolicited packets. Clear
the accumulated motion when the guest enables reporting again.
Verification: 81 focused checks, 13 installed package checks, and two
installed Worker ROM probes passed. Both new disabled-stream regressions
failed on the previous build. The windowless WebKit probe passed the
pointer sequences and timed out later reopening an exported ATA disk.
Hosted CI was skipped.

## PS/2 Wrap Mode diagnostics — DONE, 2026-12-17

Owner: Codex. Base: `2d7a49c`.
Scope: echo guest diagnostic bytes through the 8042 aux port, hold the
prior mode across checkpoints and refused queue writes, and restore it
when the guest exits Wrap Mode.
Verification: 79 focused checks, 13 installed package checks, and the
installed Worker guest ROM probe passed. Both controller and Worker
regressions failed on the previous build. Hosted CI was skipped.

## PS/2 stream motion scaling — DONE, 2026-12-17

Owner: Codex. Base: `dfd11e5`.
Scope: apply guest-selected 2:1 scaling to streamed mouse packets,
preserving raw Read Data counts.
Verification: 77 focused controller, Worker, session and 386 checks,
13 offline package checks and two installed Worker ROM checks passed.
The scaling controller and Worker regressions failed on the previous
implementation. Hosted CI was skipped.
## Wired 386DX shared I/O selection and peripheral data — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `5163eca3`. Branch: `perf/wired-386dx-io-select`.
Scope: share I/O selection for devices on identical physical nets and
drive compiled peripheral data by word and release mask. Two interleaved
524,288-phase FreeDOS pairs matched guest state, serial and SRAM. Host
CPU time fell by 5.5–8.7%.

## Wired 386DX steady control outputs — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `9b2ed089`. Branch: `perf/wired-386dx-output-latches`.
Scope: retain unchanged compiled control output levels and DMA handshake
words. Two interleaved 524,288-phase FreeDOS pairs matched guest state,
serial output and all SRAM bytes and write counts. Host CPU time fell
by about 7% in both orders.

## Wired 386DX PGA input bindings and indexed net drivers — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `14d61d67`. Branch: `perf/wired-386dx-pga-inputs`.
Scope: prebind physical PGA signal readers and use contiguous driver
indices in the compiled solver. The repeated 524,288-phase FreeDOS
slice matched all reported state and reduced host CPU time from
13.64 seconds to 13.01 seconds. All 134 focused tests passed.

## Wired 386DX stable memory pins — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `8bb4418b`. Branch: `perf/wired-memory-stable-pins`.
Scope: skip compiled bank passes when settled inputs are steady and
skip address and data changes when every bank is inactive. The
1,048,576-phase FreeDOS replay matched all reported state and reduced
host CPU time from 25.31 to 23.33 seconds.

## Wired 386DX DMA arbitration and net settlement — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `f3076157`. Branch: `perf/wired-386dx-dma-arbitration`.
Scope: skip redundant request updates in the wired 8237s, scan priority
in place and reduce compiled net resolution and watcher work. Both
300,000-phase FreeDOS pairs matched the reported state and reduced host
CPU time by 9–14%. All 169 focused tests passed.

## Wired 386DX bound read words — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `0445fcb9`. Branch: `perf/wired-386dx-phase-io`.
Scope: sample acknowledged CPU and DMA data words through bound pins
and bind memory control inputs. The 300,000-phase FreeDOS startup
replay matched all reported state and reduced host CPU time from
8.78 to 8.00 seconds.

## Wired 386DX packed memory decoder — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `13d998e3`. Branch: `perf/wired-386dx-decoder`.
Scope: stage the memory decoder's binary outputs at their compiled
driver indices. The FreeDOS startup replay matched guest and device
state. The reverse-order 150,000-phase pair reduced host CPU time
from 5.44 seconds to 4.36 seconds.

## Wired 386DX fixed pin access — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `cd7820f8`. Branch: `perf/wired-386dx-bound-pins`.
Scope: prebind frequently sampled pins and skip repeated drives of
unchanged CPU and DMA output words. The first 150,000 FreeDOS boot
phases reported identical guest and device state and used 6.61 seconds
of host CPU time, down from 7.51 seconds.

## Wired 386DX net settlement — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `30e8bbf9`. Branch: `perf/wired-386dx-net-settle`.
Scope: indexed compiled net and driver worklists, direct publication for
nets without combinational work, and change-driven DMA handshake sampling.
The first 150,000 phases of the original FreeDOS floppy reported identical
guest and device state and used 7.17 seconds of host CPU time, down from
8.86 seconds.

## Wired 386DX control pin updates — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `be1a8940`. Branch: `perf/wired-386dx-bus-control`.
Scope: bind CPU and DMA control pins to compiled vector drivers, including
HOLD and bus release. A 150,000-phase FreeDOS startup slice reported identical
guest and device state and used 8.88 seconds of host CPU time, down from
11.24 seconds.

## 386 DOS prompt timing — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `8c6606cb`. Branch: `docs/386-dos-boot-status`.
Scope: time the functional FreeDOS proof from reset to its first shell
prompt and record the separate wired-board cold boot. The functional
guest reached `A:\>` at step 40,750,000 in 21.2–25.8 seconds and listed
the marker file on its generated FAT16 C: drive. The wired board
reached the kernel decompressor in 4,200,000 phases and 236.4 seconds
wall time, with no circuit fault.

## Wired 386DX memory output updates — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `22258632`. Branch: `perf/wired-386dx-memory-outputs`.
Scope: drive compiled memory output bytes and high-impedance release
through the existing vector driver and remove repeated net settlement.
A 100,000-phase FreeDOS slice matched guest, DMA and serial state and
used 7.20 seconds of host CPU time, down from 7.86 seconds.

## Wired 386DX memory input sampling — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `b5425d72`. Branch: `perf/wired-386dx-memory-inputs`.
Scope: sample compiled memory address and data nets as words and use
the existing registered model for cycle transitions and write edges.
A 100,000-phase FreeDOS cold-boot slice matched guest, DMA and serial
state and used 6.83 seconds of host CPU time, down from 7.88 seconds.

## Wired 386DX PGA validation during cold boot — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `710d3f0a`. Branch: `fix/wired-386dx-freedos-cold-qualification`.
Scope: compiled-circuit net change notifications for package power,
CLK2 and fixed inputs. Tests check stable inputs and faults on changed signals.
The official FreeDOS 1.4 disk reached `0060:B585` from reset after
2,097,152 phases before the run stopped under host contention.

## Wired 386DX BIOS format parameter table — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `1f89f91d`. Branch: `fix/wired-386dx-bios-format-table`.
Scope: INT 13h AH=05h reads the guest's INT 1Eh format parameters.
Guest tests cover the fill byte, segment and physical range validation,
tables across a RAM boundary, and the ROM defaults.

## Wired 386DX BIOS format media selection — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `03239590`. Branch: `fix/wired-386dx-bios-format-media`.
Scope: INT 13h AH=17h and AH=18h validate the mounted media before a
format and expose the existing parameter table. Guest tests run media
selection followed by a track format and check mismatch and empty-drive
status without issuing DMA.

## Wired 386DX BIOS sector verification — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `54128b0f`. Branch: `fix/wired-386dx-bios-sector-verify`.
Scope: INT 13h AH=04h through floppy channel 2 verify mode with no
guest memory or I/O data cycle. Tests exercise CHS limits, DACK and
terminal count, ignored READY, and a cross-head verify on both solvers.

## Wired 386DX BIOS disk change detection — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `05f7abd3`. Branch: `fix/wired-386dx-bios-disk-change`.
Scope: INT 13h drive type and media-change status from the wired floppy
controller on known multi-cylinder layouts. Guest tests check one-shot
reporting, empty and absent drives, replacement reads and compatibility
on single-cylinder media.

## Wired 386DX floppy media replacement — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `9c7ce981`. Branch: `fix/wired-386dx-floppy-media-swap`.
Scope: drive A ejection and same-geometry replacement at idle, wired
DIR and CCR access, disk-change latch behavior, and BIOS not-ready
status when accessing an empty drive. Guests exercise the swap and read
the new media on both solver backends.

## Wired 386DX BIOS multitrack floppy I/O — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `c2802f6a`. Branch: `fix/wired-386dx-bios-multitrack`.
Scope: BIOS reads and writes across both heads of a double-sided cylinder
using a single FDC command and DMA transfer. Guest tests cover the head
transition, terminal count, cylinder and DMA limits, and write protection.

## Wired 386DX BIOS format track — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `42de3bbf`. Branch: `fix/wired-386dx-bios-format-track`.
Scope: INT 13h AH=05h for mounted writable floppy images through channel 2
DMA. Guest tests cover formatting and preserving adjacent tracks on both
solvers, plus write protection, a wrong-track sector ID, an invalid DMA
buffer and an out-of-range record count.

## Wired 386DX BIOS text mode setup — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `250bcbcf`. Branch: `fix/wired-386dx-bios-text-mode`.
Scope: BIOS mode 03h and 83h, page-zero selection, and a consistent
4 KiB text aperture and BIOS data area. Guest tests cover clearing,
preserving contents, cursor reset and video-mode queries.

## Wired 386DX BIOS string output — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `69b9f34c`. Branch: `fix/wired-386dx-bios-write-string`.
Scope: INT 10h AH=13h on text page zero with uniform and inline
attributes, cursor control, and UTF-8 output on COM1.
Guest tests cover source offset wrapping, screen wrapping and scrolling,
and Unicode prompt matching through the floppy CLI.

## Wired 386DX BIOS text window scrolling — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `7092bb19`. Branch: `fix/wired-386dx-bios-window-scroll`.
Scope: INT 10h scrolling up and down in text windows, including clipped
bounds, exposed rows, and matching COM1 output. Preserve full-page
terminal scrolling and verify overlapping copies on both wired solvers.

## Wired 386DX BIOS text colors — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `9ffe0339`. Branch: `fix/wired-386dx-bios-text-colors`.
Scope: INT 10h character-only writes and matching COM1 erase colors.
Guest tests cover mixed attributes, cursor preservation, UTF-8 output,
and page and rectangular erases on the wired solvers.

## Wired 386DX CP437 console — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `eb06c7b9`. Branch: `fix/wired-386dx-cp437-console`.
Scope: BIOS text cells and teletype glyphs rendered as UTF-8 over COM1.
Guest tests verify raw CP437 bytes in video SRAM, UTF-8 glyphs and ANSI
formatting on COM1, and Unicode prompt matching in the floppy CLI.

## Wired 386DX BIOS keyboard buffer — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `622f82f6`. Branch: `fix/wired-386dx-bios-key-buffer`.
Scope: BIOS data area keyboard ring, INT 16h keystroke insertion, and
serial peeks through the same guest-visible queue. Tests cover capacity,
wraparound, scan codes, guest flushing, and keys supplied by a timer hook
during a blocking read.

## Wired 386DX BIOS timer callback and keyboard wait — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `94cf79de`. Branch: `fix/wired-386dx-bios-timer-hook`.
Scope: dispatch IRQ0 callbacks through INT 1Ch and preserve the caller's
interrupt state during blocking BIOS keyboard input. The regression boots
a guest from a floppy, installs its own hook, and checks tick order and
interrupt masking on both wired solvers.

## Wired 386DX BIOS serial and keyboard services — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `f78d5413`. Branch: `fix/wired-386dx-bios-console`.
Scope: INT 14h COM1 transmit, receive and status and INT 16h shift flags.
Tests boot a guest on both wired solvers and check COM1 data, status,
pending keyboard input, receive timeout and the existing raw floppy
CLI serial markers.

## Wired 386DX reset boot phase cost — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `27f8fd68`. Branch: `feat/wired-386dx-freedos-menu-reset`.
Scope: bind the compiled memory decoder and DMA signals to the wired nets.
The 38 DMA and batch tests and two targeted decoder tests passed. The
original FreeDOS 1.4 run from reset transferred 16,896 bytes at the
524,288-phase checkpoint. The confirmation prompt remains unverified
from reset.

## Wired 386DX FreeDOS confirmation — DONE CANDIDATE, 2026-12-16

Owner: Codex. Base: `1daad34d`. Branch: `feat/wired-386dx-freedos-confirmation`.
Scope: match styled BIOS serial prompts in the raw floppy CLI.
An original FreeDOS 1.4 checkpoint accepted N and Enter over COM1
and echoed the choice through the wired board. The raw report retains
terminal commands.

## Portable 386 interpreter fetch — ACTIVE, 2026-12-16

## Portable 386 native decode retry — ACTIVE, 2026-12-16

## PS/2 remote-mode motion polling — DONE, 2026-12-16

Owner: Codex. Base: `07b11a4`.
Scope: retain host mouse samples in remote mode for the guest's Read Data
command and preserve pending samples across checkpoints and refused replies.
Verification: 121 focused controller, Worker, session and 386 checks
plus 13 offline installed-package checks passed. The previous controller
and guest Worker rejected remote-mode input. The regression checks
poll motion and buttons, clear motion after a successful read and retain
it across a full reply queue and legacy/current checkpoint restore.
Hosted CI was skipped.

## Standalone 386 preserves large pointer motion — DONE, 2026-12-16

Owner: Codex. Base: `9805b10`.
Scope: split large pointer deltas into ordered PS/2 packets, retain retry
and release semantics, and distinguish keyboard bytes in the live test.
Verification: 118 focused PS/2, device, Worker, session and 386 checks
plus 13 offline installed-package checks passed. The baseline regression
clipped large motion. The targeted installed WebKit check received all
three motion packets and preserved a retried click with a key between
its edges. The full windowless WebKit probe also passed after the
resume check used a bounded trace of Worker requests and explicitly
delivered the first resumed frame. Hosted CI was skipped.

## Standalone 386 pauses pending input frames — DONE, 2026-12-16

Owner: Codex. Base: `7d2a257`.
Scope: prevent a previously scheduled display frame from dispatching
serial or PS/2 input after pause, and verify ordering on resume.
Verification: 118 focused PS/2, device, Worker, session and 386 checks
plus 11 offline installed-package checks passed. The old installed
player sent input from a stale frame after Pause. The fixed player
kept serial input queued and sent it and the mouse release before
the first guest slice after Resume in the targeted WebKit probe.
The probe now waits for Worker requests before measuring their order,
so buffered console output cannot satisfy the wait. The full rerun
timed out at the busy-click fixture before reaching the pause check.
Hosted CI was skipped.

## Standalone 386 retries mouse packets when the 8042 queue is full — DONE, 2026-12-16

Owner: Codex. Base: `00ca6c7`.
Scope: distinguish temporary PS/2 queue pressure from disabled reporting
and retry pointer packets through the installed PC player.
Verification: 118 focused PS/2, device, Worker, session and 386 checks
plus 11 offline installed-package checks passed. The controller and
Worker cases filled the actual 8042 queue, checked the legacy boolean
response and delivered a retried packet after the guest emptied it.
Pointer tests check ordered retry and cancellation after input discard.
Hosted CI was skipped.

## Standalone 386 pointer input queued during refusal — DONE, 2026-12-16

Owner: Codex. Base: `de22e51`.
Scope: keep queued pointer events after an older sample is refused by the
guest and exercise the ordering through the installed PC player.
Verification: 37 PS/2, device, Worker and session checks plus nine
offline installed-package checks passed. The one device file was rerun
with its dependencies present in the sparse clone. The prior player's
targeted WebKit run reached the relative mouse timeout. The fixed
player passed that run, including click edges and blur release.
Hosted CI was skipped.

## Portable 386 long-running WASM cycle accounting — DONE, 2026-12-16

Owner: Codex. Base: `34b736e`.
Scope: keep the full CPU cycle counter in the host, preserve native
execution past the WASM counter's 32-bit limit and verify event parity.
Verification: 289 focused Node checks and eight offline installed-package
checks passed. Tests cover rollover, high counts, interpreter fallback,
REP byte stores and the limit of exact host integer arithmetic. The
rollover and REP controls reproduced native fallback on 0.34.
Hosted CI was skipped.

## Portable 386 resident WASM instruction blocks — DONE, 2026-12-16

Owner: Codex. Base: `ec0cc63`.
Scope: retain prepared instruction blocks in the WASM program buffer
between successive batches with ownership and invalidation checks.
Verification: 285 focused Node checks and eight offline installed-package
checks passed. Controls cover switching prepared programs, raw uploads,
shared and isolated memory, custom WASM and foreign-board rejection.
The foreign-board test reproduced wrong-runner execution on 0.33.
Hosted CI was skipped.

## Portable 386 repeated read-window validation — DONE, 2026-12-16

Owner: Codex. Base: `ea86a44`.
Scope: share identical RAM read guards within a decoded WASM block while
preserving per-instruction bounds and independent segment and page checks.
Verification: 282 focused Node checks and eight offline installed-package
checks passed. The same-page case reproduced three guards on the prior
version. Controls cover a later page-boundary fault and independent
invalidation of DS/SS views and aliased translations. Hosted CI was
skipped.

## Standalone 386 windowless WebKit probe diagnostics — DONE, 2026-12-16

Owner: Codex. Base: `0b38e3e`.
Scope: bound and identify standalone player probe failures, and qualify
the installed package on a windowless WebKit process.
Verification: the 120 second run reached exported ATA disk reopen before
the harness deadline. The full windowless 0.32.0 installed-player probe
passed with a 300 second budget, including disk reopen and Worker cleanup.
Controlled runs verified the last-check diagnostic for a stalled page,
the provisional navigation error and rejection of an invalid timeout.
Hosted CI was skipped.

## Portable 386 native read through masks and shifts — DONE, 2026-12-16

Owner: Codex. Base: `102defb`.
Scope: select guarded WASM read windows through register masks and shifts,
test the dispatcher and update the portable player.
Verification: 279 focused Node checks and eight offline installed-package
checks passed. The Bochs boot-order check was rerun with its ROM fixtures
present in the sparse checkout. Four new dispatcher cases reproduced
fragmented batches on the previous implementation. Hosted CI was skipped.

## Portable 386 native read through address arithmetic — DONE, 2026-12-16

Owner: Codex. Base: `073455c`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-lea-window.BrxFLK/board`.
Scope: admit 386 native loads after supported address arithmetic with
runtime address checks, focused tests, portable package and notes.
Verification: 276 focused Node checks and eight offline installed-package
checks passed. The installed player passed the windowless WebKit disk and
input workflows and executed the two-page LEA/ADD probe in one WASM batch.
Hosted CI was skipped.

## Portable 386 native read through MOV prefixes — DONE, 2026-12-16

Owner: Codex. Base: `a68b08c`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-mov-window.JUIGZQ/board`.
Scope: admit 386 native loads after preceding register MOVs while retaining
runtime address checks, focused tests, portable package and notes.
Verification: 272 focused Node checks and eight offline installed-package
checks passed. New controls cover a cold immediate address, register
copies, scaled indexes, alternating pages and interpreter parity. Hosted
CI was skipped.

## Portable 386 native block read recovery — DONE, 2026-12-16

Owner: Codex. Base: `e2e2d5f`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-block-tail.KNio8d/board`.
Scope: recover longer 386 WASM blocks after eligible trailing data reads
become available, register dependency tests, portable package and notes.
Verification: 267 focused Node checks and eight offline installed-package
checks passed. The new tests cover growing single and multiple instruction
prefixes, keeping unrelated entries at cache capacity and refusing
unresolved address-register dependencies. Hosted CI was skipped.

## Portable 386 native read admission retry — DONE, 2026-12-16

Owner: Codex. Base: `d0bffd5`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-data-window.a9JgTH/board`.
Scope: retry 386 native decode misses after a blocked data read becomes
admissible, side-effect and parity tests, portable package and notes.
Verification: 263 focused Node checks and eight offline installed-package
checks passed. New coverage checks cold data TLB fill, an operand moving
from conventional to extended RAM, and precise page-fault parity. Hosted
CI was skipped.

## Portable 386 native remap and initialization — DONE, 2026-12-16

Owner: Codex. Base: `9df4f71`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-remap.ud8WU3/board`.
Scope: functional 386 WASM cache behavior after mapping changes and
concurrent native initialization, related tests, package and operator notes.
Verification: 143 focused Node checks on the final implementation and
eight offline installed-package checks passed. The remap tests cover cold
and warm replacements and a new boot at the previous linear address.
Startup checks cover simultaneous requests and retries after a refused
configuration or repaired WASM binary. Hosted CI was skipped.

## Portable 386 native decode retry — DONE, 2026-12-16

Owner: Codex. Base: `9d84c08`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-word-fetch.AlMfPg/board`.
Scope: invalidate cached native decode misses for guest-written code pages,
self-modifying guest qualification, portable package and notes. The mapped
word-fetch experiment passed parity checks and was discarded after a
register-loop regression.
Verification: 238 focused Node checks and eight offline installed-package
checks passed. The new tests distinguish both forms of warmed decode miss
and cover interpreted and WASM RAM stores. Windowless WebKit passed the
installed player probe. Hosted CI was skipped.

## Portable 386 interpreter fetch — DONE, 2026-12-16

Owner: Codex. Base: `726187f`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-interpreter.DvnP7B/board`.
Scope: bounded code-fetch optimization in the functional 386 CPU and AT
machine, relevant bus qualification, package version and operator notes.
The rollback storage experiment regressed a 16-bit register loop and was
discarded. The direct mapped read change improved median throughput on the
three authored VGA-profile loops. Final registers, RAM and cycle counts
matched. Verification: 194 focused checks, including six Bochs BIOS boot
choices, eight installed-package checks, and windowless WebKit passed.
Hosted CI was skipped.

## Portable 386 execution counters — DONE, 2026-12-16

Owner: Codex. Base: `da4e005`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-execution.xenlWi/board`.
Scope: functional PC Worker execution counters, portable player display,
CLI report, package metadata and qualification.
Verification: 150 focused Node checks and eight offline installed-package
checks passed. The protected-mode fixture ran in both real Workers with
matching CPU registers. Windowless WebKit checked zero WASM work for a
16-bit guest, actual WASM work for a protected-mode guest and panel cleanup
after closing the guest. Hosted CI was skipped.

## Portable 386 WASM boot and ATA export — DONE, 2026-12-16

Owner: Codex. Base: `61dc7fd`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-ata-native.Yevuuv/board`.
Scope: synchronous native dispatcher ATA snapshot qualification, portable
browser and CLI opt-in, package version, operator notes and tests.
Verification: 148 focused Node checks and eight offline installed-package
checks passed. The native regression exported a detached sector between
verified WASM batches. Windowless WebKit checked the WASM selection,
pending ATA refusal, completed sector download and reboot protection.
Hosted CI was skipped.

## Portable 386 native execution and debugger — DONE, 2026-12-16

Owner: Codex. Base: `e971230`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-native.JnLuKo/board`.
Scope: native dispatch in the functional 386 debugger loop, Worker
verification, portable package version and operating notes.
Verification: 147 distinct focused Node checks and eight offline installed
package checks passed. The protected-mode regression reproduced the missed
breakpoint on the old loop, then verified identical interpreter and native
state and single-step behavior with the correction. Hosted CI was skipped.

## Standalone 386 player pacing and speed — DONE, 2026-12-16

Owner: Codex. Base: `6fbc025`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-pacing.r7rD7h/board`.
Scope: pace the standalone 386 player by elapsed frame time and offer
bounded speed multipliers. Own the player, Worker session frame budget,
package metadata, operator notes and tests.
Verification: 125 focused Node checks and eight offline installed-package
checks passed. The pacing tests compare 60 and 120 Hz, preserve slice
boundaries and stop a wide frame on Pause. Windowless WebKit checked all
four rates and the delayed-frame cap. The longer probe passed after its
overall test deadline was increased to 60 seconds. Hosted CI was skipped.

## Standalone 386 cancel boot — DONE, 2026-12-16

Owner: Codex. Base: `6c7d630`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-cancel-boot.IZTW0i/board`.
Scope: cancel a pending player boot during media loading or Worker startup,
preserving the current guest. Own the player controls, lifecycle, package
metadata, operator notes and windowless WebKit checks.
Verification: 123 focused Node checks and eight offline installed-package
checks passed. Windowless WebKit cancelled an active local file read and
stalled Workers during initialization and resume, verified restoration of
the current guest, and checked a later successful boot. Hosted CI was
skipped.

## Standalone 386 replacement boot rollback — DONE, 2026-12-16

Owner: Codex. Base: `7534ad0`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-boot-rollback.8dMMnA/board`.
Scope: keep the current standalone player session until its replacement
initializes and resumes, with safe rollback and Worker cleanup. Own the
player, operator notes, package metadata and WebKit verification.
Verification: 123 focused Node checks and eight offline installed-package
checks passed. Windowless WebKit checked invalid media, failed Worker
resume, mounted dirty disk preservation and cancellation while the new
Worker initializes. Hosted CI was skipped.

## Standalone 386 unsaved ATA writes — DONE, 2026-12-16

Owner: Codex. Base: `1c1fef6`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-ata-guard.E3eAOK/board`.
Scope: expose ATA master write revisions and protect pending or unsaved
hard-disk writes during guest replacement in the standalone player.
Own the related device accounting, Worker state, player controls and tests.
Verification: 123 focused Node checks and eight offline installed-package
checks passed. The ATA tests cover pending writes, commits across sectors,
master versus slave writes and reset. Windowless WebKit checked pending and
unsaved boot refusal, actual exported bytes, revocation of stale discard
permission and an explicitly authorized boot. Hosted CI was skipped.

## Standalone 386 unsaved floppy writes — DONE, 2026-12-16

Owner: Codex. Base: `9085874`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-dirty.l5pFyf/board`.
Scope: expose actual floppy write revisions and protect unsaved writes
during media changes in the standalone player. Own device accounting,
the related Worker state, player controls, tests and notes.
Verification: 110 focused Node checks and eight offline installed-package
checks passed. The floppy controller counts full writes, partial DMA
writes and valid formatting. Windowless WebKit checked refused eject,
replacement and boot, reset persistence, saving written bytes and
discard permission invalidation on a newer write. Hosted CI was skipped.

## Standalone 386 FAT12 file download — DONE, 2026-12-16

Owner: Codex. Base: `9344811`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-floppy-out.ldutKN/board`.
Scope: browse and download root files from a mounted FAT12 floppy in
the standalone player. Own the reader, browser controls, tests and notes.
Verification: 110 focused Node checks and eight offline installed-package
checks passed. The reader extracted bytes written by the guest and recovered
a file byte-for-byte from a disk formatted independently by macOS. Tests
covered fragmented and invalid chains. Windowless WebKit checked file
downloads and run-state restoration. Hosted CI was skipped.

## Standalone 386 FAT12 file import — DONE, 2026-12-16

Owner: Codex. Base: `4ecd5bb`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-filedisk.R6j5IM/board`.
Scope: add host files to a newly generated FAT12 floppy in the portable
386 player and CLI, with operator notes and guest/filesystem tests.
Verification: 107 focused Node checks and eight offline installed-package
checks passed. The guest read the imported DOS directory entry and file
bytes. macOS validated a populated image with a multi-cluster file and
an empty file. Windowless WebKit checked successful import and refusal
without replacing the mounted floppy. Hosted CI was skipped.

## Standalone 386 blank floppy creation — DONE, 2026-12-16

Owner: Codex. Base: `4d83342`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-blank.3jabA4/board`.
Scope: create empty FAT12 floppies for the portable 386 player and CLI,
reuse the existing floppy mount path, and verify filesystem and guest I/O.
Own the related package metadata, documentation and tests.
Verification: 104 focused Node checks, six Bochs BIOS boot cases, eight
offline installed-package checks and windowless WebKit passed. macOS
checked all three empty filesystems, the guest read the new disk's FAT
and Bochs BIOS booted the hard disk after trying a blank floppy.
Hosted CI was skipped.

## Standalone 386 floppy write protection — DONE, 2026-12-16

Owner: Codex. Base: `b40a384`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-protect.105vbD/board`.
Scope: per-mount guest floppy write protection in the standalone 386
Worker, browser player and CLI, with operator notes and tests.
Verification: 99 focused Node checks and eight offline installed-package
checks passed. The guest wrote a sector on a writable mount and received
the FDC's not-writable result on protected mounts before and after reset.
Removing the protection call reproduced the unwanted write. Windowless
WebKit verified the actual boot-time drive sensor and the live mount
controls. Hosted CI was skipped.

## Standalone 386 floppy eject and reset — DONE, 2026-12-16

Owner: Codex. Base: `49ccead`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-eject.Za6o5P/board`.
Scope: eject media from drive A: in the standalone 386 Worker and player,
and reset unfinished floppy controller I/O when resetting the 386 AT.
Own the related runtime, package metadata, operator notes and tests.
Verification: 97 focused Node checks and eight offline installed-package
checks passed. The guest detected the empty drive and recovered from an
interrupted read after reset. Removing the reset fix reproduced the busy
controller. The windowless WebKit probe passed the running and paused
eject flows. Hosted CI was skipped.

## Standalone 386 live floppy swap — DONE, 2026-12-16

Owner: Codex. Base: `f739d89`. Worktree: `/Volumes/PortableSSD/agent-work/bw-pc-swap.pF4219/board`.
Scope: idle floppy replacement in the 386 Worker and portable player, with
package metadata, operator notes and tests.
Verification: 46 focused Node checks and eight offline installed-package
checks passed across the run and targeted retries. Windowless WebKit checked
the installed player. A guest read the replacement sector and the disk-change
bit, and replacement was refused while it still owned the controller.
Hosted CI was skipped.

## Standalone 386 touch and pasted keyboard input — DONE, 2026-12-16

Owner: Codex. Base: `51176ae`. Scope: add optional typed text and
navigation keys to the standalone player's screen, through its existing
bounded PC keyboard input path. Own player assets, package metadata,
tests and operator notes. The Worker protocol, device emulation,
physical keyboard and machine presets stay in their existing lanes.
Verification: 45 focused Node 22 checks, eight offline package checks and
the windowless WebKit probe passed. The guest received the expected scan
codes for typed text, shifted punctuation, Enter and arrow input. The test
also covered unsupported text and paused controls. Hosted CI was skipped.

## Standalone 386 local launcher — DONE, 2026-12-16

Owner: Codex. Base: `cb7880e`. Scope: ship a dependency-free loopback
launcher in the standalone PC package. Serve the reviewed browser
assets with their media types, and verify packaged startup, Worker
execution and shutdown. Own package metadata/staging, launcher,
operator notes and tests. Brickwright assets, emulation and media
handling stay in their existing lanes.
Verification: 45 focused Node 22 checks, seven offline package checks and the
windowless WebKit probe passed. The installed launcher served the demo and
all prior media controls, returned the expected asset types and stopped
cleanly. Hosted CI was skipped.

## Standalone 386 boot priority — DONE, 2026-12-16

Owner: Codex. Base: `91e14dc`. Scope: choose floppy-first or
ATA-first boot in the standalone VGA profile, CLI and Worker
options, with Bochs BIOS and installed-player checks. Own the
boot-order option, UI, documentation and tests. The default order,
CGA, managed presets and BIOS binaries stay in their existing lanes.
Verification: 45 focused Node 22 checks, six offline package checks and the
windowless WebKit probe passed. Five real Bochs BIOS runs covered default and
explicit order, unbootable ATA fallback and absent floppy fallback.
Hosted CI was skipped.

## Standalone 386 built-in demo — DONE, 2026-12-16

Owner: Codex. Base: `2391dc3`. Scope: add an original, media-free
CGA demo boot for the standalone 386 player and CLI, with real guest
screen, keyboard and COM1 behavior. Own its ROM source, package
UI/CLI, documentation and tests. Existing local-media launches,
device emulation and managed machine presets stay in their lanes.
Verification: 44 focused Node 22 checks, six offline package checks and the
windowless WebKit probe passed. The installed demo booted with no selected
files, wrote CGA text and keyboard scan codes through the guest, echoed COM1
input and restarted on reset. Hosted CI was skipped.

## Standalone 386 raw ATA geometry — DONE, 2026-12-16

Owner: Codex. Base: `7ef13da`. Scope: admit explicit heads and sectors
when opening a raw image through the standalone player and CLI, infer
cylinders from the image, and keep the chosen geometry across export
and reopen. Own the geometry parser, explicit adapter path, package
UI/CLI/types and focused tests. Default geometry, managed workflows,
and the ATA device implementation stay in their existing lanes.
Verification: 43 focused Node 22 tests and five offline installation checks
passed. Bochs BIOS reported and read from explicit 8x32 and 16x63 layouts,
and booted the 8x32 export after reopening it. Windowless WebKit checked
layout refusal, labeled export and reopen in the installed player.
Hosted CI was skipped.

## Standalone 386 ATA disk export — DONE, 2026-12-16

Owner: Codex. Base: `d49ad60`. Scope: expose the existing stopped,
idle ATA-master snapshot over the 386 Worker, standalone player and CLI.
Own those callers, package types, tests and operator notes. The ATA
device, snapshot policy, managed-machine paths and firmware stay in
their existing lanes.
Verification: 42 focused Node 22 checks, five offline package checks and a
Deno types check passed. Windowless WebKit refused an active ATA write,
resumed the guest and downloaded the modified image after completion.
Hosted CI was skipped.

## Standalone 386 PS/2 pointer — DONE, 2026-12-16

Owner: Codex. Base: `eda40ad`. Scope: add mouse input for VGA/PS/2
guests in the standalone browser player. Own player assets and
metadata, the Worker session's direct pointer submission method,
related tests and operator notes. Managed PC input, CPU and device
emulation, and firmware remain outside this lane.
Verification: 17 focused Node 22 checks, four offline package checks and the
windowless WebKit player probe passed. The VGA guest received relative PS/2
motion, short clicks, and a release on blur. Keyboard input reached the guest
while mouse reporting was disabled. Hosted CI was skipped.

## Standalone 386 COM1 input — DONE, 2026-12-16

Owner: Codex. Base: `5eb4ee43`. Scope: add bounded, retryable COM1
line input to the independent browser player with pause, discard and
reset handling. Own its static files, package metadata, operator notes
and installed WebKit probe. Include the functional Worker's COM1 admission
check, the UART capacity query and a focused regression. Hardware overrun
behavior, CPU execution and the Worker message format stay unchanged.
Verification: 16 focused Node 22 checks, three offline package checks and the
windowless WebKit player probe passed. The guest held COM1 unread until a
keyboard event, then received the queued line intact. Pause, discard and reset
also passed. Hosted CI was skipped.

## Standalone functional 386 browser player — DONE, 2026-12-15

Owner: Codex. Base: `21717f13`. Scope: add a static browser player
to the existing independent 386 package, with local media, screen and
keyboard, serial output, floppy download and bounded Worker controls.
Own `packages/pc-emulator/`, its pack script, the shared Worker
session's keyboard queue and its regression test, the installed tests
and the portable PC operator note. App code and pins, worker protocol, firmware and CPU
semantics stay outside this lane.

Verification: 16 focused Worker/CLI checks and three isolated install
checks passed on Node 22. Windowless macOS WebKit, using a timer for
display refresh, passed invalid-media recovery, guest framebuffer,
base and extended keyboard delivery, blur release, pause, resume,
reset, expanded display, floppy copy and Worker cleanup.

## Independent functional 386 PC package — DONE, 2026-12-15

Owner: Codex. Base: `76bc444c`. Scope: package the existing functional
386 CLI and Worker with browser and Node entry points, TypeScript types,
a reviewed source and WASM allowlist, and clean installation checks.
Own `packages/pc-emulator/`, the package and installed test scripts,
`scripts/lib/i80386-worker-node.mjs`, and the installed fixture. Also own the
root package command and the portable PC operator note. The CPU,
worker protocol, firmware, app pin and publishing stay outside this lane.

Verification: 610 kB tarball, 94 files, no dependencies. The isolated
Node 22 install passed three checks, the 15 adjacent tests passed,
Deno resolved both type entry points, and windowless macOS WebKit ran
both interpreter and WASM initialization paths with the same UART,
CPU and RAM results. Hosted CI and registry publishing were skipped.

## Standalone functional 386 PC runner — DONE, 2026-12-15

Owner: Codex. Base: `e327fb1c`. Scope: a bounded Node CLI over the
existing 386 worker, local media, scheduled input, serial and display
output, floppy capture and focused executable checks. Own
`scripts/pc-run.mjs`, its test, the invocation and bin in package.json and lockfile, plus
the corresponding operator note. CPU, worker protocol, wired models,
and app integration stay in their existing lanes.
Verification: 15 Node 22 driver and Worker tests passed. The Bochs legacy BIOS
booted an authored 1440 KiB floppy in the VGA profile and emitted `BWRUN`;
PPM and byte-identical floppy capture succeeded. No hosted run or app build.

## Wired 386DX FreeDOS boot diagnostics — CANDIDATE, 2026-12-16

Owner: Codex. Branch: `feat/wired-386dx-freedos-from-reset`. Base: `a45d629a`.
The raw-image CLI reports progress at phase boundaries without changing
the final report. Setup and the installer use two additional register
forms covered on both solvers. A cold run reached kernel decompression.

## Wired 386DX FreeCOM writable floppy — CANDIDATE, 2026-12-16

Owner: Codex. Branch: `feat/wired-386dx-freedos-write`. Base: `df967b7d`.
The raw-image CLI can save guest writes to a new file. Six additional
decoder forms support allocation during FreeCOM COPY. Replays verify
the data sector, directory entry and mirrored FAT12 updates.
The full COPY and TYPE sequence returns to the FreeDOS prompt.

## Wired 386DX FreeCOM TYPE and COPY — CANDIDATE, 2026-12-16

Owner: Codex. Branch: `feat/wired-386dx-freedos-type`. Base: `c9823d6b`.
Ten additional instruction forms support the file-read path and COPY
dispatch. The wired TYPE replay prints all 392 bytes of the original
FreeDOS 1.4 `FDCONFIG.SYS` and returns to the prompt.
COPY to NUL reads the same bytes and leaves the disk image intact.

## Wired 386DX formatted FreeCOM DIR — CANDIDATE, 2026-12-16

Owner: Codex. Branch: `feat/wired-386dx-freedos-full-dir`. Base: `a839b41b`.
Ten additional instruction forms support the formatted listing. A wired
replay from the original FreeDOS 1.4 prompt verified sizes, timestamps
and free space against FAT12 metadata and returned to the prompt.

## Wired 386DX FreeCOM directory listing — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-repeat`. Base: `e722ab8c`.
Adds the instruction forms used by FreeCOM's bare directory listing,
with split memory transactions and carry propagation tested on both
wired solvers. A wired replay ran `VER` followed by `DIR /B`, listed
all five visible entries on the FreeDOS 1.4 boot floppy, and returned
to the prompt.

## Wired 386DX FreeCOM command input — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-prompt`. Base: `f35d0927`.
The raw-image CLI accepts sequenced prompt replies and can stop on
a serial marker. Six wired decoder forms cover DOS idle handling and
FreeCOM command entry. A staged replay accepts `ver` at the original
FreeDOS 1.4 prompt and prints the full version line over COM1.

## Wired 386DX FreeCOM table update and banner — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-sram-load`. Base: `1c156c59`.
The wired decoder supports the far table add, the redundant prefix on
the byte register test, and the XOR encoding used later in startup.
A replay from before the table add emits the original banner over COM1.
Both solvers exercise the instruction bytes in regression tests.

## Wired 386DX FreeDOS serial input replay — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-freecom-validation`. Base: `6cec4549`.
The raw floppy CLI can wait for a COM1 prompt and deliver scripted
input one byte at a time as the UART receive buffer has room.

## Wired 386DX FreeDOS console exchange — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-console-exchange`. Base: `98edaf56`.
Byte and word memory XCHG assert LOCK# until the final write
acknowledges. Tests cover the DOS console's CS-relative instruction,
a split exchange contending with DMA, and reset during the lock.

## Wired 386DX FreeDOS language menu and video query — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-kernel-services`. Base: `602744cd`.
The wired CPU handles additional forms from the language menu and
FreeCOM startup. The serial BIOS reports the current video mode,
column count, and active page through INT 10h AH=0Fh.

## Wired 386DX floppy waits through timer interrupts — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-drive-check`. Base: `81dcb682`.
The floppy BIOS now checks IRQ6 completion after each wakeup during
seek, transfer, reset and recalibration. A timer interrupt during
sector DMA no longer sends the BIOS to the result FIFO early.

## Wired 386DX FreeDOS welcome prompt — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-welcome-prompt`. Base: `c6ecaf70`.
The serial BIOS scrolls page zero and fills the exposed rows with the
requested text attribute. Staged replays cover the English welcome
scroll and the translated `VASK` prompt receiving serial input after
a wired timer interrupt.

## Wired 386DX FreeDOS welcome screen — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-installer-welcome`. Base: `1dddee9e`.
The serial BIOS writes repeated attributed cells to the page-zero
text aperture and renders the CP437 horizontal-rule glyph over COM1.
A staged replay of the installer’s `VECHO` command draws all 80 cells
of the English welcome rule and reaches DOS termination with status 0.

## Wired 386DX FreeDOS installer CPU detection — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-cpu-probe`. Base: `82838ffd`.
The wired CPU supports the dword stack transfers and flag test used
by `VINFO.COM /M`. Staged replays on both solvers reached its DOS exit
request with status 3, which selects the 386 in `SETUP.BAT`.

## Wired 386DX FreeDOS installer utilities — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-installer-menu`. Base: `739071e0`.
The wired CPU handles additional register, stack and memory forms used
by the stock `VINFO.COM` utility and FreeCOM's setup batch. Tests on both
solvers cover split far-pointer reads, chained arithmetic, and indexed
reads with segment overrides.

## Wired 386DX FreeDOS text memory and VFONT — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-text-memory`. Base: `612bc281`.
The serial floppy BIOS exposes one wired color text page. BIOS cell
reads follow writes, teletype, window clears, and scrolls. A staged
`VFONT.COM /D` run selects the default font and returns to FreeCOM.
This branch includes the current functional worker snapshot update.

## Wired 386DX FreeDOS color banner — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-installer-handoff`. Base: `35c6d2a0`.
Staged runs read the original `FDBANNER.COM` sector through wired DMA
and paint the opening cells over COM1. The serial BIOS tracks the
page-zero cursor and writes individual attributed cells. This branch
includes the functional 386 worker session update from current master.

## Wired 386DX FreeCOM startup batch execution — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-batch-execution`. Base: `01698561`.
Staged runs verified the first FreeCOM environment assignments and
the two remaining `FDAUTO.BAT` sectors through the wired controller and
DMA. The batch expansion and late file-lookup instruction forms have
regressions on both solvers. This branch includes the functional 386
worker input update and current master.

## Wired 386DX FreeCOM startup batch file — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-autoexec`. Base: `8a789ec6`.
The wired CPU now handles the first FreeCOM batch file offset updates
and the redundant segment prefix on its register test. A staged
replay reads the first `FDAUTO.BAT` sector through the floppy
controller and DMA. Both solvers cover split offsets and the
batch command table's indirect call.

## Wired 386DX FreeCOM version banner — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-resource-load`. Base: `2eb8f954`.
Staged replays cover resource-table traversal and the DOS console
handoff. The compiled board prints the FreeCOM version line over
wired COM1. This branch also integrates packed phase batches and
the functional PC worker.

## Wired 386DX FreeCOM console and resource startup — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-console-startup`. Base: `46f0ac40`.
The wired CPU now reaches beyond the first unsupported FreeCOM console
instruction. Both solvers cover BP+SI addressing, early heap updates,
and the far pointers used to locate shell resources.

## Wired 386DX FreeCOM startup — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-freecom`. Base: `3eefebf6`.
The original FreeDOS EXEC handoff now transfers control to FreeCOM in a
staged wired replay. Tests on both solvers cover executable relocation,
environment pointers, stack setup and saved startup state.

## Wired 386DX phase cost — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `3eefebf6`.
The compiled board schedules memory updates from resolved pin changes,
journals SRAM writes, and releases only peripheral drivers used in the
previous phase. Three paired local runs reduced median host CPU time
by 24% for 24,000 phases of original FreeDOS floppy startup. Board
snapshots, SRAM and serial output matched across each pair.

## Wired 386DX FreeDOS command interpreter loader — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-country-shell`. Base: `21efe99c`.
Adds the instruction forms traced during the original FreeDOS 1.4
request to launch `COMMAND.COM`. Tests on both solvers cover segment
overrides, split word transfers, FAT12 offset arithmetic and DOS arena
updates. A staged shell-file read transferred 13 sectors through wired
DMA and matched all 6,656 bytes in SRAM. This branch also integrates the
post-menu screen and file-processing updates.

## Wired 386DX FreeDOS post-menu file processing — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `db0d97f7`.
Both solvers cover post-menu arithmetic, split SRAM records and
ES-relative byte comparisons. The original FreeDOS checkpoint ran
50,000 phases on the compiled wired board and ended at `8F99:9962`
when the phase budget expired.

## Wired 386DX FreeDOS post-menu clear — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `21efe99c`.
Clip oversized BIOS clear windows to the serial text area and publish
its dimensions in the BIOS data area. The staged menu selection
advanced through a floppy DMA transfer and reached the 125,000-phase
limit without a circuit fault.

## Wired 386DX FreeDOS language-menu output — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-config-parse`. Base: `d54ee36b`.
The serial video BIOS translates cursor placement and window erasure
into terminal commands. Staged original FreeDOS checkpoints verify the
menu's clear and cursor calls and the title sent over wired COM1. The
menu input checkpoint also accepts the `1` key over COM1.

## Wired 386DX FreeDOS configuration parsing — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `d54ee36b`.
Replayed the original configuration-sector transfer through wired
DMA and exercised a later parser checkpoint. Register-only MOV and
the indexed handler and arithmetic forms have tests on both solvers.
The last bounded replay was still running at `8F99:56C9`.

## Wired 386DX FreeDOS configuration-file lookup — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-config-file`.
This branch integrates the handle-setup and low-memory DMA work.
Both solvers cover the arithmetic, split SRAM transfers and pointer
fields used in the configuration-file lookup. The staged kernel read the FAT12 root
directory and the sector containing `FDCONFIG.SYS` through wired DMA.

## Wired 386DX FreeDOS file-read counters — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `0d77c6cf`.
Integrated low-SRAM floppy DMA from `36de9427`. The staged replay
read the original boot sector through wired DMA and verified its
bytes in SRAM. Register compares and split file-read counters now
run on both solvers. The next stop is `8F99:0774` on an indexed MUL.

## Wired 386DX FreeDOS handle setup — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `1023f868`.
The wired adapter now covers additional system file table and handle
operations. The original FreeDOS checkpoint ran for 82,137 phases
on the compiled board before reaching `MOV [BP-2], ES` at
`8F99:30FA`. Both solvers cover the added forms. A full boot to
a DOS prompt remains open.

## Wired 386DX FreeDOS path lookup and disk reads — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-path-lookup`.
This branch integrates the parallel file-table and device-open work.
The BIOS accepts DOS DMA buffers below `8000h` and checks reserved BIOS
memory, the active stack, SRAM size and DMA page bounds. A staged
original FreeDOS request transferred the first floppy sector to
`182Ch`. All 512 bytes matched the image.

## Wired 386DX FreeDOS path normalization — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `d48f8459`.
Integrated device opens from `94774d6d` and advanced the staged FreeDOS
kernel through path normalization and a file-table lookup. Both
solvers cover the new memory operations. The compiled probe stopped
at `8F99:2ED8` on a byte store. A full boot remains open.

## Wired 386DX FreeDOS file-table allocation — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `232a5483`.
This branch also incorporates floppy drive discovery from `d5e642bd`.
Both solvers cover the added forms. After 69,805 phases, the staged
FreeDOS kernel reached the file-table loop's `CMP DI, -1` at
`8F99:C6D0`. A full boot remains open.

## Wired 386DX FreeDOS device opens — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-geometry`.
This branch integrates the drive-table and BIOS discovery candidates.
The wired adapter now executes the device-record forms used during
DOS device opens. A staged FreeDOS 1.4 run reaches the DOS path lookup
at `8F59:98C6`. A cold boot to a DOS prompt remains unverified.

## Wired 386DX FreeDOS drive tables — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `0e762c11`.
The original FreeDOS 1.4 checkpoint moved through drive-count arithmetic,
ES-relative stores and drive-table updates on the compiled board.
Both solvers cover the added forms. The next unsupported operation
was `CMP SI, CX` at `8F99:E0F7`.

## Wired 386DX FreeDOS drive discovery — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-file-setup`. Base: `0e762c11`.
FreeDOS can query the wired floppy type and check whether media-change
detection is available. The next group of wired instruction forms
handles drive-table addressing and arithmetic. A staged FreeDOS 1.4
checkpoint printed `no hard disks detected` through COM1 and reached
`8F59:E0F7`. A cold boot to a DOS prompt remains unverified.

## Wired 386DX FreeDOS device configuration — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-disk-startup`. Base: `3a161a30`.
This branch integrates the BIOS clock and device-driver branches and
adds the stack and memory forms used to initialize device records.
Both solvers cover the added forms. The original FreeDOS checkpoint
continued through 20,053 phases on the compiled board and reached
`DEC CL` at `8F99:D3F6`. A cold boot to a DOS prompt remains open.

## Wired 386DX FreeDOS BIOS ticks — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-bios-ticks`. Base: `5413448e`.
The floppy BIOS reads and sets its tick count through INT 1Ah. The
wired PIT and PIC drive the tick interrupt and midnight rollover.
The raw floppy CLI enables this path. Both net solvers exercise tick
get and set, counter carry, midnight rollover, and RTC absence.
A staged FreeDOS checkpoint advanced through the tick read and
RTC write. A cold boot to a DOS prompt remains unverified.

## Wired 386DX FreeDOS device-driver far calls — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-device-call`. Base: `447fe27a`.
The wired adapter reads far-call pointers and stages the return address
through ordered SRAM bus writes. Both solvers cover split transfers,
READY# waits, reset recovery, segment limits, and RETF argument
cleanup. The original FreeDOS driver strategy and interrupt routines
both returned to the kernel in a compiled-board checkpoint probe.
The candidate also separates the BIOS serial and keyboard ROM entries
and tests both interrupts in one boot. The DOS prompt and Brickwright
integration remain open.

## Wired 386DX FreeDOS device setup and clock discovery — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-console-device`. Base: `550d9b9d`.
The original FreeDOS 1.4 checkpoint now runs through device setup and
uses the BIOS RTC error path for time and date. It reached the legacy
BIOS tick-count request after 21,162 phases on the compiled board.
Both solvers cover the newly admitted device operations and the two
RTC queries. A DOS prompt remains unverified.

## Wired 386DX FreeDOS device-driver call — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-driver-call`. Base: `447fe27a`.
The wired CPU executes the indirect far call used by the FreeDOS
kernel to enter its device driver and tracks return writes through
READY#. The raw floppy CLI can report host and guest throughput with
`--timing`. A staged FreeDOS 1.4 checkpoint entered the original
driver and returned to the kernel. INT 14h and INT 16h occupy
separate ROM addresses, and INT 16h accepts extended keyboard
requests. A cold boot to a DOS prompt remains open.

## Wired 386DX FreeDOS equipment and serial initialization — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-bios-query`. Base: `48516f2e`.
The disk BIOS reports the wired equipment through INT 11h. INT 14h
initializes COM1 over its I/O pins, and the boot adapter dispatches DOS
software vectors from the wired IVT. FreeDOS reached the indirect far
CALL to an initial device driver from its equipment-probe checkpoint.
The DOS prompt and Brickwright integration remain open.

## Wired 386DX FreeDOS BIOS register thunk — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-drive-inventory`. Base: `22fd72ce`.
The wired adapter runs the formatter and BIOS register thunk used
after the kernel banner. Both solvers cover the INT 12h round trip,
indexed stack transfers, split writes, wait states, and segment limits.
A DOS prompt and Brickwright integration remain open.

## Wired 386DX FreeDOS vector setup and banner — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-drives`. Base: `d460cae3`.
The wired phase adapter handles the kernel's vector setup and startup
output. FreeDOS installs its own INT 29h handler and sends its startup
banner through a nested BIOS INT 10h and the wired COM1 UART. Both
solvers cover guest vector installation and dispatch, a zero vector,
and indexed and absolute operand forms used in startup. The original
kernel was tested from staging checkpoints. A DOS prompt and
Brickwright integration remain open.

## Wired 386DX FreeDOS high-memory startup — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-startup`. Base: `7d52eeab`.
The phase adapter admits the unpacked kernel's memory-size arithmetic,
backward relocation, and segment load at its high-memory entry. A
corrected probe used the original loader's stack and matched the
unpacked code against a headless QEMU boot from the original floppy.
The unpacked checkpoint printed all three startup markers through
wired COM1. The next checkpoint passed split LDS/LES loads and
drive-table stores. Both solvers exercise the relocation with 256
and 640 KiB and verify the FLAGS probe and its saved registers. A DOS
prompt and Brickwright integration remain open.

## Wired 386DX FreeDOS decompression handoff — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-kernel-relocation`. Base: `07f023b7`.
The phase adapter admits the compressed kernel's second relocation and
far return, stages its SI-relative bitstream reads, and handles the
saved BX and FLAGS used by the kernel's first teletype call. Both
solvers cover split and wrapped stack words, segment limits, backward
transfers, and a short bitstream fixture. The original FreeDOS 1.4
kernel crossed both relocation loops and reached its decompressor on
the compiled board. The 66 focused checks passed. Full FreeDOS startup
and Brickwright integration remain open.

## Wired 386DX conventional memory — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-conventional-memory`. Base: `8c7197e4`.
The wired board can populate five four-chip SRAM banks for 640 KiB, and
its disk BIOS reports the installed capacity through INT 12h. Both
solvers boot from disk and DMA a sector through the last conventional
address. The raw disk CLI accepts `--ram-kib` with its existing 256 KiB
default. The full FreeDOS kernel boot and Brickwright integration remain
open.

## Wired 386DX FreeDOS kernel entry — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-kernel-entry`.
Base: `0635325c`. The 386 phase adapter admits the register forms in
the FreeDOS 1.4 kernel's entry relocation stub. A sparse diagnostic
loads and verifies the original kernel's first and last sectors via
the wired FDC, then reaches `0060:B585`. The authored payload tests
complete the overlapping relocation and new-stack handoff for both
boot-drive values and both solvers. Full kernel execution is pending.

## Wired 386DX loader string operations and far assembly — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-loader-string-forms`. Base: `1aa378c7`.
The adapter adds repeated LODS and STOS and the SCAS forms to the wired
operand scheduler. The 8086 assembler encodes explicit FAR memory JMP
and CALL as indirect segment:offset branches. A reduced floppy using
the FreeDOS 1.4 boot sector loaded a synthetic file from clusters 2 and 5,
then ran the loaded payload, which emitted the byte from cluster 5.
The final focused suite passed 199 cases with seven external-corpus or
tool-dependent cases skipped. The full FreeDOS kernel and Brickwright
integration remain open.

## Wired 386DX FreeDOS FAT12 loader — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-fat`. Base:
`8b02d804` with the REPNE candidate `110e9840`.
The phase adapter admits the FAT12 loader's word string transfers,
BP-relative DS load, cluster arithmetic, and indirect far handoff.
Both solvers exercise a packed FAT chain, split stack and SRAM operands,
direction flags, and segment limits. The compact FreeDOS 1.4 probe
walks the complete 91-sector kernel chain and reaches the first kernel
INT 13h request before the phase budget ends.

## Wired 386DX FreeDOS directory scan — CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-directory`. Base:
`1ecab5fd` and the serial keyboard candidate `a218c51a`.
The phase adapter admits CMPSB and CMPSW, their REPE forms, and the
loader's ES-relative directory entry operands. It stages both physical
reads and leaves compare flags and repeat decisions to the core.
Both solvers cover mismatches, complete matches, backward unaligned
words, zero counts, operand limits and ES-relative entry reads.
The AT DMA tests check the fault code for unsupported MOV DS operands,
repairing the two failing assertions from hosted run 49462970345.

## Wired 386DX boot loader read-modify-write — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-rmw`. Base: wired BIOS
DMA pages. The loader's BP-relative ADD and ADC forms read and write
their operands over the wired SRAM bus. Both solvers verify split
transfers, carry propagation, and retirement after READY#.
The FreeDOS 1.4 probe has started the second root-directory sector
with DMA page 2 still selected when the 30,000-phase budget ends.

## Wired 386DX string comparison — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-string-compare`. Base: `a218c51a`.
CMPSB and CMPSW schedule one physical source read and one destination
read before executing each iteration. REPE and REPNE share the existing
386 repeat semantics. All 25 focused tests passed, including repeated
comparisons, aliased operands, split words, and segment limits. The
candidate also includes the published FreeDOS read-modify-write forms.

## Wired 386DX serial BIOS keyboard — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-bios-keyboard`. Base: `dfc5eb4e`.
The floppy BIOS routes INT 16h AH=00h and AH=01h through the wired COM1
receiver. A single buffered byte supports repeated peeks and a later read.
Both solvers exercise a relocated stack, status flags, and registers.
With the earlier page-zero disk BIOS, FreeDOS 1.4 waits for keyboard input after its disk
read error. Injecting Enter returns from INT 16h and reaches its unsupported
INT 19h reboot call at `1FE0:7D5B`. The Brickwright pin is unchanged.

## Wired 386DX disk BIOS DMA pages — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-bios-dma-pages`. Base: `c4a0a28b`.
The built-in BIOS sizes its DMA range from installed SRAM and programs
the page latch from the caller's physical ES:BX address. It rejects
cross-page and out-of-SRAM requests before the seek, keeps BIOS status
at physical 441h with nonzero guest SS, and restores caller DS.
FreeDOS 1.4 reads and copies its first directory sector via page 2.
The next unsupported instruction is a stack-local ADD at `1FE0:7DD7`.

## Wired 386DX boot teletype and floppy CHS conversion — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-console`. Base: `9351c273`.
The built-in floppy BIOS can deliver INT 10h AH=0Eh to the wired COM1
UART with the guest's registers and flags preserved. The loader's CHS
conversion now reaches the first directory read from the original
FreeDOS 1.4 image. The trace shows AH=09h at the INT 13h return for
buffer `1FE0:63A0`. The serial output is `.Error!`, followed by the
unsupported INT 16h keyboard wait. DMA buffers above page zero remain
the first disk BIOS blocker.

## Wired 386DX FreeDOS boot setup — DONE CANDIDATE, 2026-12-15

Owner: Codex. Branch: `feat/wired-386dx-freedos-setup`. Base: `43af73c6`.
The original FreeDOS 1.4 floppy image now runs through stack-local
initialization, FAT and root-directory arithmetic, and its first
nested subroutines. Both circuit solvers stop at the same first INT 10h
teletype call in the relocated sector at `1FE0:7D41`. The patch admits the
specific early boot instruction forms and leaves the existing shared
386 core in charge of execution. Video BIOS and subsequent disk reads
remain pending.

## Wired 386DX boot sector relocation — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-boot-relocation`. Base: `c736d74f`.
The CPU adapter admits the early FreeDOS setup forms and schedules MOVS as
physical source reads and destination writes, one repetition at a time.
The raw-floppy diagnostic reports the final guest address, controller
state and any circuit fault without changing the image file. The official
FreeDOS 1.4 1.44 MiB boot sector relocates to `1FE0:7C00` and now reaches
its `C7 /0` store at `1FE0:7C69`. All 512 relocated bytes match the source,
and 29 focused tests passed across boot, relocation and the raw-media CLI.
General DOS boot remains pending.

## Wired 386DX diskette geometry and transfer bounds — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-bios-media`. Base: geometry
candidate `d2c75176` and Board master `0d5c4eb6`. The built-in disk
BIOS and INT 13h CLI share the floppy controller's resolved geometry.
When the layout is known, the firmware rejects invalid CHS requests
before seeking or transferring data, preventing a partial write on
requests that run past the end of the track. Both circuit solvers test
the media bounds and valid writes at the end of the disk.

## Wired 386DX BIOS diskette geometry — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-bios-geometry`. Base: `9fd74ff8`.
AH=08h returns CHS geometry, the drive count and type, and the same diskette
parameter table referenced by INT 1Eh. The CLI supplies the configured
floppy geometry to both ROM and controller. The query requires no disk
transfer, and the reset service preserves the configured table. All 52
focused tests passed, including six geometry tests. The compiled PGA seek
and BIOS-write CLI checks passed. The GUI firmware pin and general DOS
boot remain pending.

## Wired 386DX BIOS disk reset — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-bios-reset`. Base: `8bd3a205`.
AH=00h resets the wired floppy controller, restores its DMA configuration,
and recalibrates drive A to track zero. The same saved status and carry
conventions apply to reset, read and write. The reference and compiled
circuit tests cover clearing a saved error, recovering an unread FDC
result, recalibration from cylinder 255, rejecting an unsupported drive,
and transferring sectors after reset. Geometry and app integration remain
pending.

## Wired 386DX BIOS disk status and write CLI — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-bios-status`. Base: `de55feca`.
AH=01h reports the last disk status through AH and carry using the BIOS
Data Area. Success clears the saved error. The `--floppy-bios-write`
CLI exercises AH=02h and AH=03h from a boot sector and verifies the
complete exported sector and readback buffer on both circuit solvers.
Five focused cases, five existing read regressions, and all eight
upstream BIOS write cases passed with the status handler in place.
The original direct-DMA write CLI also passed. Firmware reset, geometry
and app integration remain pending.

## Wired 386DX BIOS INT 13h disk writes — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-int13-write`. Base: caller-DS
candidate `ae219b39` and floppy write DMA candidate `6d14d756`.
Scope: combine the two candidates and admit BIOS AH=03h for the
existing DMA-backed sector writes. Preserve the shared seek,
buffer, track and carry rules and the diskette's default write
protection. Cover readback, write protection and invalid requests
on the wired board. Keep the two supplier branches and the app
pins fixed.

The service selects the DMA direction and FDC command while sharing
the seek, ES:BX, sector-count and status handling. Protected media
returns AH=03h and carry. Failed count, sector, page and seek requests
leave the image untouched. At a track boundary, already committed
sectors survive and the next head remains unchanged.

All 357 wired 386DX tests passed, including eight new BIOS write cases.
Both solvers wrote and read back 1,024 bytes from a different head
using nonzero DS and ES and verified the exported media. The ordinary
Board master CI was already green. No app pins were moved.

## Wired 386DX diskette sector write DMA — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-floppy-write`. Base: `5d36f1ff`
with Board master through `e3ff6529`.
Scope: optional writable diskette media. WRITE DATA samples the byte on
the FDC's wired lanes after a DMA memory read. Drive A starts protected
unless configured writable, and the caller can export a copy of the
modified media. The parallel INT 13h caller-DS lane remains independent.

All 526 focused tests passed. Six new cases cover write and readback,
image ownership, write
protection, a short write terminated by TC, reset of a pending write,
and a rerouted data lane. The ROM reads, patches, writes, and reads back
one sector. BIOS INT 13h writes and app integration remain pending.

## Preserve the caller data segment during wired INT 13h reads — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-int13-ds`. Base: `237fbff6`
plus current Board master `894fcc63`. Scope: wire SS overrides for
the admitted direct memory forms, move the disk service's scratch
accesses to SS, and prove that callers with nonzero DS retain their
data and receive the BIOS result. Verify both circuit solvers and the
existing INT 13h, DMA, COM1 and memory suites. Keep the existing
multi-sector candidate, shared 386 core, and Brickwright pins intact.

The current Board master and original cylinder-seek candidate
`5d36f1ff` are both in the ancestry. The original implementation
overwrote the caller's marker and faulted when DS was unmapped.
The new tests exercise both solvers, carry on refusal, and a
cylinder seek with separate nonzero DS and ES. All 343 tests in
the wired 386DX suite passed, including the seven new cases.
The compiled PGA CLI exercised the seek image through three IRQ6
deliveries, 1,536 DMA bytes, POST D2h and Stage 2 output on COM1.

## Wired 386DX BIOS cylinder seeks — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-int13-seek`. Base: `237fbff6`.
Scope: INT 13h uses CH and DH, issues SEEK and verifies SENSE INTERRUPT
STATUS on IRQ6 before programming DMA. The caller's ES:BX is translated
to a physical address and checked against the installed 64 KiB fixture.
The seek demo boots from cylinder 0 and loads its payload from cylinder 1,
head 1, sectors 2 and 3.

All 482 focused tests passed. Five new cases cover cylinder and head
selection, a nonzero ES, an
out-of-range seek, DMA page rejection and two calls that move the head
back to cylinder 0. No Brickwright pin changed.

## Wired 386DX multi-sector INT 13h reads — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-int13-track`. Base: `7292a8a7`.
Scope: INT 13h AH=02h programs one 8237 count for up to 63 contiguous
sectors on a single track, with head 0 or 1. The ROM rejects a buffer
whose last byte would exceed FFFFh. The controller reports an error
at the physical end of the addressed track, even after a partial read.

All 477 focused tests passed. Five new tests cover the boot payload,
head 1, the exact page edge,
a page crossing, and the track-end guard. The authored loader reads
sectors 2 and 3 together and proves the last sector by reading its
marker. No Brickwright pin changed.

## Wired 386DX BIOS INT 13h disk read — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-int13`. Base: `9914ae13`.
Scope: the authored ROM exposes AH=02h for one floppy sector on drive A
from the first head and cylinder into the fixture's upper 32 KiB.
The CPU reads the software interrupt vector from wired SRAM and pushes
the real-mode frame. The ROM programs DMA, accepts IRQ6, and returns
status via AH and the carry bit in the saved FLAGS word.

All 472 focused tests passed. Six new cases cover the IVT access,
physical IRQ6 and software frame,
caller-selected sector and buffer, a missing sector, unsupported
service, and a DMA page crossing. General BIOS and Brickwright integration
remain separate work.

## Wired 386DX diskette second-stage boot — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-floppy-stage2`. Base: `b9ca9814`.
Scope: the authored first-sector code at 0000:7C00 programs a second
DMA transfer to 0000:8000, waits for a new IRQ6, and checks the result,
terminal count, and signature before far jumping. The second stage
writes its media marker and sends a line through COM1.

All 466 focused tests passed across the regression and new suites.
Four new cases verify the two stages on both solvers and report errors
for a missing second sector or an invalid signature.
The ROM and the first stage use the same controller-programming and
handoff sequences. No Brickwright pin changed.

## Wired 386DX diskette boot sector handoff — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-floppy-boot`. Base: `07591515`.
Scope: an owned reset ROM uses wired floppy DMA to load CHS 0/0/1
into SRAM at 0000:7C00. It services IRQ6 through both INTA cycles,
validates the floppy result, DMA terminal count, and boot signature,
then far jumps to the loaded sector. General PC BIOS services stay
outside this fixture.

All 462 focused tests passed. Seven new cases exercise the real
handoff, a marker supplied by the disk, missing media, an invalid
signature, premature TC, and grounded IRQ6. Both PGA CLI solvers
reported vector 0Eh, POST B7h, and the marker 335742B7h read by the
running payload. No Brickwright pin changed.

## Wired 386DX diskette sector DMA — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-floppy-dma`. Base: `286d5f8d`.
Scope: connect a read-only uPD765 diskette controller to the 386DX
I/O bus, primary DMA channel 2 and optional PIC IRQ6. The controller
drives the byte lanes under DACK2# and advances its sector only on
acknowledged DMA beats. The Harris 286 and 386DX use the same
pin-transfer core.

All 487 focused tests passed, including 13 new fixture cases.
Both PGA CLI solvers verified every byte of the 512-byte sector,
the seven FDC results, PIC poll result 86h, and POST 5Ah.
No Brickwright pin changed. BIOS/DOS boot and disk writes remain separate.

## Wired 386DX DMA external EOP and auto-initialize — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-at-dma-eop`. Base: `9e032de4`.
Scope: separate wired EOP inputs for both AT DMA controllers. Sample a
pulse on an active cycle, complete the unit at READY#, then terminate
the service. Auto-initialize restores the base address and count on
external EOP or natural TC, and leaves the channel unmasked.

All 392 focused tests passed. The 20 new cases cover late READY#, EOP isolation and rewiring, reset,
simultaneous TC and EOP, and a fresh buffer after reload. Both PGA CLI
solvers stopped the first service after one word and wrote the complete
second buffer without reprogramming the controller. No app pin changed.

## Wired 386DX DMA demand and block transfers — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-at-dma-modes`. Base: `cd287c9d`.
Scope: demand and block transfers on the primary channel 2 and AT word
channels 5–7. Retain the physical grant between beats. Demand resumes
at the saved counter after DREQ returns. Block keeps the grant through
terminal count. The current unit commits only after READY#.

All 372 focused tests passed. Twenty-two new cases cover DREQ drops,
READY# stalls, resume, grant priority, buffer exhaustion and reset
across both solvers. Twelve PGA CLI combinations of route, mode, and
solver returned EAX 89ABCDEFh and POST EFh. No Brickwright pin changed.

## Wired 386DX expanded SRAM and AT DMA page wrap — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-at-dma-128k`. Base: `3efc97b3`.
Scope: optional 128 and 256 KiB circuit SRAM layouts, physical A16
and bank selection, 64 KiB primary DMA pages, and 128 KiB AT word
DMA pages. The default 64 KiB topology keeps its original wiring.

All 350 focused tests passed. Sixteen cases cover physical address
wiring, byte and word counter wrapping, readback, range refusal, and
the boot MOV DS operand guard. Both PGA CLI solvers transferred to
3FFFEh and 20000h and reported POST EFh then ABh. No Brickwright pin changed.

## Wired 386DX AT 8237 channels 6 and 7 — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-at-dma-channels`. Base: `398d613`.
Scope: wire individual requests, acknowledgements, terminal count and
data terminals for word channels 6 and 7. Preserve channel 5 and the
primary cascade. The secondary provides fixed-priority service, with
one acknowledged word per grant and isolated AT page latches.

All 334 focused tests passed, with 16 new cases across both solvers.
The PGA CLI ROM reported POST 0xEF on each word channel with both
solvers. The fixture still has 64 KiB of SRAM and single transfer mode.
No Brickwright pin changed.

## Wired 386DX AT 8237 channel 5 — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-at-dma16`. Base: `964435b`.
Scope: an independently wired 16-bit channel 5 moves data to and from
SRAM page zero. DREQ5, DACK5# and terminal count connect its peripheral.
The existing channel 4 cascade retains priority at grant boundaries.

All 318 focused tests passed. Fourteen new cases cover word reads and
writes, arbitration, cut DACK5#, grounded DREQ5, READY# holds, reset and
the out-of-range guard across both solvers. Both PGA CLI DMA ROMs passed
with both solvers. The word ROM transferred two words and returned
EAX 0x89ABCDEF and POST 0xEF. No Brickwright pin changed.

## Wired 386DX AT 8237 cascade — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-dma-cascade`. Base: `9f32ee3`.
Scope: a secondary 8237 channel 4 forwards primary HRQ into HOLD and
returns HLDA through wired DACK4#. Program the cascade through AT ports
D6h and D4h. Channels 5–7 and app adoption remain independent.

All 304 focused tests passed. Both solvers covered masked channel 4,
grounded DREQ4, cut DACK4#, primary address changes before a grant, and
reset after the first acknowledged byte. The compiled PGA CLI moved all
four bytes through the cascade and reported POST 0xEF.

## Wired 386DX 8237 peripheral DACK2# and TC — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-8237-handshake`. Base:
`a35c965` with Board master through `fd54331`.
Scope: wire DACK2#, TC and peripheral data lanes. The peripheral
drives or samples the data nets under DACK2#, and sees external TC
independently from the 8237 status register. Preserve the native app
supplier branch and the merged Pico 2 GPIO corrections.

All 292 focused tests passed. Both solvers exercised DACK2# across
each transfer, TC on the final READY# acknowledgement, cut DACK2#
and TC, data-lane rewiring, and the original channel 2 scenarios.

## Wired 386DX primary 8237 channel 2 — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-8237`. Base: `e5bf7c8`.
Scope: attach the existing I8237 model to the CPU port bus, accept
single-mode channel 2 requests from a wired byte peripheral, and commit
DMA counts only on completed SRAM transactions. Keep the existing
programmatic DMA route, native release pins, and app source cut intact.

All 284 focused tests passed. Both solvers exercised single-byte grants,
both directions, terminal count, READY# holds, grounded DREQ, SRAM page
wrap, and refused modes. The compiled PGA CLI transferred four bytes,
saw terminal count once, released HLDA, and reported POST 0xEF.

## Wired 386DX DMA transfers through shared SRAM — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-dma`. Base: `b3908b1`.
Scope: an optional bus master requests HOLD, waits for wired HLDA and reads
or writes SRAM through the existing byte decoder and READY# handshake.
The headless ROM verifies the CPU sees the DMA write. An ISA 8237 and the
app supplier pin changes remain independent.

All 232 focused tests passed. Both solvers exercised an unaligned write,
a read while CPU HLT persists, wait and reset after an acknowledged byte,
and disconnected grant, data and select wires. Rewiring A2/A3 changed the
physical SRAM destination. The compiled PGA CLI returned POST 0xEF,
read back 0x89ABCDEF and released HLDA.

## Wired 386DX HOLD and HLDA — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-hold`. Base: `39d53ac`.
Scope: optional logical-phase HOLD arbitration, released CPU nets
during HLDA, and a board switch and probe. Keep DMA-controller transfers
and app adoption separate from this signal and bus-ownership milestone.

All 220 focused tests passed. Both solvers exercised a second bus driver,
READY# waits, BS16# split reads, LOCK# across INTA, reset, NMI during hold,
and grounded and cut wires. The compiled PGA headless lesson released
the bus and reached the original POST 0x5A.

## Wired 386DX NMI switch — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-nmi`. Base: `dc6f02e`.
Scope: route NMI from an explicit switch into the board, latch one pending
rising edge, and use the real-mode vector 2 frame over the wired SRAM bus.
The headless `--nmi` ROM waits after CLI and returns to HLT. Keep app
release pins and the native integration source cut stable.

Local qualification: 206 tests passed. Both solvers covered IF clear,
NMI priority, pending-edge coalescing while in service, a held-high
switch, reset, and disconnected and grounded input controls. The
compiled PGA CLI delivered vector 2 and restored SP to 0x8000.

## Wired 386DX COM1 receive interrupts — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-com1-irq`. Base: `7107cd7`.
Scope: route a solved UART interrupt on PIC IR4, add the COM1 IRQ echo
ROM and headless lesson, and keep the UART IRQ line current on FIFO
threshold changes. No app pins or native source-cut changes.

All 194 focused tests passed. Both solvers covered FIFO bursts, OUT2,
masked UART sources and loopback, READY# during RBR reads, and a cut
IR4 wire. Both COM1 CLI routes streamed input before EOF.

## Real-mode unaligned stack transfers for the wired 386DX — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-unaligned-stack`. Base: `c50e6bf`.
Scope: split real-mode interrupt stack words across physical bus boundaries
and schedule IRET reads at wrapped 16-bit offsets. Keep native integration
pins stable while its current source cut is being qualified.

The previous adapter failed six new cases on odd SP and wrapped IRET across
the two solvers. After the change, 180 focused tests passed. Negative coverage
includes a return word outside SS and reset after one acknowledged byte of a
split push. The staged Board and Circuit UI pair also passed 23 editor checks
before this separate stack extension.

## Combined wired 386DX and Pico 2 supplier candidate — 2026-12-14

Owner: Codex. Branch: `integrate/wired-386dx-irq-pico2`.
Inputs: current Board master `35b3c313`, the complete wired interrupt
candidate `a0197c443`, and the app's Pico 2 GPIO producer `86cb7bee`.
Preserve the Pico 2 producer's four source files byte for byte and
retain the native integration ancestry. Adoption and hosted qualification
remain coordinated with the Brickwright native integration lane.

Local qualification: 210 focused 386DX, 8254/8259 and LabWired tests
passed with zero skips. The compiled PGA timer lesson gave POST 0x86,
vector 8 and SP 0x8000 at phase 433. The same build echoed COM1 input.
No new independent hosted workflow run was queued.

## Wired 386DX real-mode interrupt delivery — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-irq`. Base: `dadb699` with the
current Board master ledger through `9dc0c0b`.
Scope: wire PIC INT/INTA to the 386DX, accept INTR at instruction
boundaries, perform IVT and aligned 16-bit SRAM stack cycles, and return
with IRET. The original CLI lesson exercises HLT wake, IRQ0, EOI and a
RAM marker sampled after return. App integration has its own lane.

Local qualification: 172 tests passed. The CLI ran under both net
solvers and both CPU terminal profiles. Every combination reported POST
0x86, vector 8 and restored SP 0x8000. Negative controls cover cut INTA#,
grounded INTR, reset between beats, and READY# holding the stack write.

## Wired 386DX interrupt-acknowledge bus cycles — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-inta`. Base: `cfc9bc7`.
Scope: implement the paired INTA phases, four-state idle gap, LOCK# and
second-beat vector sampling. Decode the cycle start from solved bus pins.
CPU interrupt recognition, stack and IVT transfers, and application
integration are outside this bus milestone.

Local qualification: 160 wired 386DX, 8254 and 8259 tests passed. The two
solvers produced identical interrupt vectors in the connected 8259 fixture.
Controls include waits on each beat, reset in the locked gap, open A2 and
vector wires, and a spurious IRQ7. The PGA CLI COM1 echo and poll lesson
also passed after the bus change.

## Wired 386DX timer interrupt polling — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-pic`. Base: `761e75f`.
Scope: add a single edge-triggered 8259 poll path over the existing wired
byte bus and a runnable headless ROM. Wire PIT OUT0 to PIC IR0 and expose
the solved INT probe. Use fixed priorities and explicit EOI. Keep CPU
INTR/INTA and app integration outside this polling milestone.

Local qualification: 148 tests passed across both wired 386DX solvers and
the functional 8254/8259 suites. Running the CLI on the compiled PGA model
returned POST 0x80 and a cleared ISR. Negative controls cover rewired,
grounded and floating inputs, masking, unsupported initialisation and
reset during a READY# wait.

## Wired 386DX timer — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-pit`. Base: `b224976`.
Scope: wire optional 8254 counter 0 into the standalone 386DX memory board.
The solved CLK0, GATE0, OUT0 and byte bus lines govern the peripheral.
Preserve the functional 8254 callback behavior, and use an explicit held
mode 2 output pulse in the wired profile. GUI, PIC/INTA and supplier-pin
changes are outside this candidate.

Local qualification: 105 tests passed across the wired 386DX and existing
8254 suites. Both solvers ran the ROMs, with separate controls for disconnected
clock and data, grounding clock or gate, rewiring the probe, unsupported ports,
READY# waits, count latching and reset.

## Pico 2 GPIO timing follow-through — CLAIMED, 2026-12-14

Owner: Codex Brickwright native application integration, agent cpc_census.
Branch: `integrate/pico2-gpio-followthrough-20261214`.
Narrow base: `a643280a8ba34fa4de97b4fec6cdaa80433281be`; current master
`35b3c313ad8406a719d147b4b07a53b22dc2c029` already contains that base.
The previous reconciliation landed through PR #880 after all five CI
jobs and Harris qualification passed.

Scope: merge the original unchanged descendants
`5a484bf669734f84215cc0ddf43b173363aa7142` and
`86cb7bee1eca44b2f67d2e6fc57d9b48735eff75` from
`feat/pico2-wired-circuit` onto the narrow base, preserving their ancestry.
Only `src/debug-target-factory.js` and `src/labwired-adapter.js` change
at runtime: Pico 2 I2C output-latch readback and keypad/SPI GPIO feedback.
Own the focused regression coverage, bounded raw evidence under
`docs/receipts/2026-12-14-pico2-gpio-followthrough/`, and this entry.
No CPU, solver, wired interrupt, COM1, workflow-policy or app changes.
The separate `integrate/wired-386dx-irq-pico2` branch is acknowledged;
its unrelated interrupt work remains with its existing owner.

Qualification: retain the existing 78 actual Pico 2 peripheral scenarios;
execute the 20 new GPIO/motor routes and 75 scenarios from Brickwright
`835933d83a931ed125563bf729475b1c89c7cde0` with their original assertions,
plus meaningful rollback controls and adjacent contracts. Preserve the
narrow downstream identity separately from the master merge. Current
mandatory full CI and Harris must pass before landing.

## Combined wired 386DX and Pico 2 supplier candidate — 2026-12-14

Owner: Codex. Branch: `integrate/wired-386dx-irq-pico2`.
Inputs: current Board master `35b3c313`, the complete wired interrupt
candidate `a0197c443`, and the app's Pico 2 GPIO producer `86cb7bee`.
Preserve the Pico 2 producer's four source files byte for byte and
retain the native integration ancestry. Adoption and hosted qualification
remain coordinated with the Brickwright native integration lane.

Local qualification: 210 focused 386DX, 8254/8259 and LabWired tests
passed with zero skips. The compiled PGA timer lesson gave POST 0x86,
vector 8 and SP 0x8000 at phase 433. The same build echoed COM1 input.
No new independent hosted workflow run was queued.

## Wired 386DX real-mode interrupt delivery — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-irq`. Base: `dadb699` with the
current Board master ledger through `9dc0c0b`.
Scope: wire PIC INT/INTA to the 386DX, accept INTR at instruction
boundaries, perform IVT and aligned 16-bit SRAM stack cycles, and return
with IRET. The original CLI lesson exercises HLT wake, IRQ0, EOI and a
RAM marker sampled after return. App integration has its own lane.

Local qualification: 172 tests passed. The CLI ran under both net
solvers and both CPU terminal profiles. Every combination reported POST
0x86, vector 8 and restored SP 0x8000. Negative controls cover cut INTA#,
grounded INTR, reset between beats, and READY# holding the stack write.

## Wired 386DX interrupt-acknowledge bus cycles — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-inta`. Base: `cfc9bc7`.
Scope: implement the paired INTA phases, four-state idle gap, LOCK# and
second-beat vector sampling. Decode the cycle start from solved bus pins.
CPU interrupt recognition, stack and IVT transfers, and application
integration are outside this bus milestone.

Local qualification: 160 wired 386DX, 8254 and 8259 tests passed. The two
solvers produced identical interrupt vectors in the connected 8259 fixture.
Controls include waits on each beat, reset in the locked gap, open A2 and
vector wires, and a spurious IRQ7. The PGA CLI COM1 echo and poll lesson
also passed after the bus change.

## Wired 386DX timer interrupt polling — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-pic`. Base: `761e75f`.
Scope: add a single edge-triggered 8259 poll path over the existing wired
byte bus and a runnable headless ROM. Wire PIT OUT0 to PIC IR0 and expose
the solved INT probe. Use fixed priorities and explicit EOI. Keep CPU
INTR/INTA and app integration outside this polling milestone.

Local qualification: 148 tests passed across both wired 386DX solvers and
the functional 8254/8259 suites. Running the CLI on the compiled PGA model
returned POST 0x80 and a cleared ISR. Negative controls cover rewired,
grounded and floating inputs, masking, unsupported initialisation and
reset during a READY# wait.

## Wired 386DX timer — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/wired-386dx-pit`. Base: `b224976`.
Scope: wire optional 8254 counter 0 into the standalone 386DX memory board.
The solved CLK0, GATE0, OUT0 and byte bus lines govern the peripheral.
Preserve the functional 8254 callback behavior, and use an explicit held
mode 2 output pulse in the wired profile. GUI, PIC/INTA and supplier-pin
changes are outside this candidate.

Local qualification: 105 tests passed across the wired 386DX and existing
8254 suites. Both solvers ran the ROMs, with separate controls for disconnected
clock and data, grounding clock or gate, rewiring the probe, unsupported ports,
READY# waits, count latching and reset.

## Pico 2 GPIO and native application supplier reconciliation — DONE CANDIDATE, 2026-12-14

Owner: Codex Brickwright native application integration, agent cpc_census.
Worktree: `/home/agent/bw-board-native-pico2-17864`.
Implementation branch: `integrate/pico2-native-20261214`.
Base: `083b98fc1085773b1c8ae6793ff0d3d4a35d35e8` on canonical master.
Scope: merge the existing unchanged Pico 2 GPIO producer
`88aa7696e7a6d160e709b6a8c3de02927f73274b` from
`feat/pico2-wired-circuit` into current master, retaining the native/full-CI
ancestor `c584734bbe72fc962e8a089b7de97614262afad9` and all later wired
386DX/COM1 work. The original Pico 2 branch has no associated open PR and
the four source paths have no intervening master changes since its base.

Owned source envelope: only the existing delta in
`src/debug-target-factory.js`, `src/labwired-adapter.js`,
`src/labwired-bridge.js`, and `src/labwired-chips.js`; focused Pico 2 and
GPIO-routing regression coverage, bounded integration evidence under
`docs/receipts/2026-12-14-pico2-native-integration/`, and this ledger entry.
Prefer an unchanged ancestry-preserving merge. No CPU, solver, COM1,
workflow-policy, supplier-pin or downstream application source change.

Qualification: inspect the physical Pico 2 header map and no-edge GPIO
direction feedback; execute real Pico 2/peripheral scenarios and meaningful
negative controls, adjacent labwired/bridge/target contracts, and retained
wired COM1/POST controls. Run the existing mandatory exact-head upstream
qualification before landing, retaining named unavailable inputs and failed
results. Never replace actual execution with a source-shape assertion or
weaken the current CI gates. Circuit UI integration is owned separately by
the native-app carrier/Pico 2 continuation.

The downstream producer is deliberately based on the native c584734 plus
the unchanged Pico 2 child 88aa769, with the current master ledger retained
for coordination. Its runtime adds only the original four GPIO files; the
upstream landing retains COM1 separately through normal merge ancestry.
Six new Pico 2 contracts and the adjacent suite pass 164/164 without skips.
All 15 packaged CrispBASIC/Logo/Cowgol peripheral routes pass 78 actual WASM
scenarios, including missing devices/signals, bad identity, data NACK and
held bus lines. The old producer refuses the Pico 2 route. Replacing only
the routing adapter with its previous bytes fails both no-edge feedback
contracts and makes the actual BMP280 program report SENSOR ERROR.
Evidence: docs/receipts/2026-12-14-pico2-native-integration/. Complete
exact-head upstream CI/Harris qualification remains required before landing.

## Wired 386DX COM1 echo lesson — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/i80386dx-wired-com1` (PR #878).
Base: `cb8a6db29e248146af718444c59219a9db36a289`, plus `f1e2c86fa02d5beccdca961e4346064f8133b7bf`.
Scope: admit the AL status test and short branches in the boot CPU,
add an original COM1 echo ROM, and run it with stdin/stdout through
`scripts/run-i80386dx-memory-board.mjs --com1`. Cover the ROM and CLI
through the wired solver and preserve the original POST command. No
supplier pins, native builds, GUI or hosted workflow changes.

Verification: 56 focused wired 386DX tests pass. Before the CLI change,
the binary streaming test received the stock POST JSON. The new ROM
polls with no input, echoes separate bursts before EOF, and preserves
binary input longer than the FIFO. The documented CLI command also
passed against the compiled solver and PGA-132 model. Consolidate the
byte-I/O and COM1 candidates in PR #878.

## Wired 386DX COM1 UART — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/i80386dx-wired-com1`. Isolated checkout.
Base: `4a30304c75e3eb558826754b31938adc2afa5420`, stacked on the byte I/O candidate in PR #877.
Scope: optional COM1 topology in `src/experimental/i80386dx-memory-board.js`,
its focused integration test, and a separate COM1 section in
`docs/I80386DX-BOOT-CPU.md`. Reuse NS16C550. Qualify port decode, byte lanes,
receive and transmit, waits, reset and disconnected wires in both net solvers.
Keep the stock memory/POST topology, functional PC, UART model and app pins
independent. PIC wiring and bit-timed serial are separate work.

Verification: 52 focused wired 386DX tests pass. Both solvers originally
failed the COM1 ROM test because there was no UART topology. The final ROM
checks divisor banking, FIFO receive, line status and transmit. Holding
READY# delays both reads and writes, RESET cancels a held write, swapping
two physical data nets changes the transmitted byte, and a floating data
pin faults before transmission. The original PGA SRAM/POST tests pass.

## Byte I/O for the wired 386DX boot CPU — DONE CANDIDATE, 2026-12-14

Owner: Codex. Branch: `feat/i80386dx-wired-byte-io`. Isolated checkout.
Base: `feea22da0dc3da467647defa62ba48b929f57d0b`.
Scope: `src/experimental/i80386dx-boot-cpu.js`, a focused wired byte I/O
test, and `docs/I80386DX-BOOT-CPU.md`. Admit byte IN/OUT at immediate and
DX addresses and MOV DX, imm16 so the wired CPU can address PC peripherals.
Prove read sampling, output data lanes, READY# waits and cancellation
through the digital solver. Keep the memory-board lesson and its port map
fixed. UART hardware and interrupt delivery are separate work.

Verification: 41 focused tests passed. Before the implementation, both
solvers rejected the new IN programs at their first unsupported opcode.
The final tests also check delayed sampling, physical output byte lanes,
RESET cancellation and a floating data pin. The original PGA ROM, SRAM
and POST tests still pass. Hosted branch qualification pending.

## Complete source qualification in explicitly requested full PR CI — DONE CANDIDATE, 2026-12-13

Owner: Codex Brickwright native application supplier integration.
Branch: `fix/complete-full-ci-pr`; isolated checkout.
Base: `1a47fb94fd923c3383061f9f42361705cad0c10a`.
Scope: the `test` job condition and corresponding explanation in
`.github/workflows/ci.yml`, a focused event-matrix test in
`test/ci-full-qualification.test.mjs`, and this claim. An explicitly requested
`ci:full` pull request must run ordinary source tests in the same workflow
as the vector and program-corpus jobs. Preserve the existing branch-push,
fork-PR, nightly and dispatch behavior, and avoid restarting qualification
when an unrelated label is added. All test commands, required steps, runtime
sources, thresholds and Brickwright's exact-supplier evidence gate stay fixed.
Qualification: evaluate the real workflow conditions across relevant events,
prove the old source-test condition fails the full-PR case, and obtain one
successful exact-head upstream run with `test`, `vectors`, `corpus` and
`vectors186` before the separately claimed Brickwright pin adoption.

All 17 event-matrix cases pass. Before the condition changed, five full-PR
cases failed specifically because the source-test job was absent. The other
12 cases already passed. Hosted [run 49161913388](https://github.com/CrispStrobe/bw-board/actions/runs/49161913388)
passed every vector/corpus job but its ordinary suite found one existing workflow source guard requiring
the bare `if:` expression spelling. Removing only the optional expression
wrapper preserves that guard. The original toolchain suite and all event
cases now pass together, 25/25 without skips; the guard failed before the fix.
A fresh complete exact-head run remains required before landing and adoption;
the failed verdict and consumer's evidence verifier are unchanged.

## Expose the exact wired 386DX topology — DONE CANDIDATE, 2026-12-13

Owner: Codex. Worktree: isolated sparse checkout. Base: `2bf75312e9b9d4c6982728af3ad74cb5c2fa9519`.
Scope: Continue wired 386DX candidate `8c43aa5f9` on its branch. Expose a
defensive description of the PGA board's parts and actual edited wires,
and allow a caller to validate wiring against the part manifest while
constructing the board. Scope is the memory-board factory, its PGA tests,
and boot documentation. No CPU, package-pin, or device model behavior change.

The factory provides the exact installed wires and a defensive terminal
manifest. All 134 focused tests passed, including a cut ROM data pin and
mutation of caller-owned topology copies.

## Intel386 DX PGA-132 package for the wired 386 — DONE CANDIDATE, 2026-12-13

Owner: Codex. Worktree: isolated sparse checkout. Base: `16b42efc1cacf5826ace0faac098822f51acf885`.
Scope: Continue wired 386DX candidate `ea83d84d3` on its branch. Add
`src/experimental/i80386dx-pga.js` and its test. Update the reusable wired
memory board, its headless runner and its boot documentation for optional
physical PGA terminals. Verify Intel's assignments and prove the same
ROM through actual package pin nets. No package-pin or editor adoption,
general clock timing, external interrupts, DMA, or CPU implementation changes.

All 132 pin assignments match extracted Intel Table 1-1. The memory
lesson runs through the actual package nets with the same phase receipts
and POST byte as the signal-level board in both solvers. A disconnected
ROM data net faults on the first fetch. Separate checks refuse missing
rails, CLK2, wrong power, active HOLD and wires on NC pins.
All 133 focused tests passed. Swapping D0 and D1 failed the independent
pin assertion. Clock timing and the Circuit Editor component remain open.

## Reusable wired 386DX memory board — DONE CANDIDATE, 2026-12-13

Owner: Codex. Worktree: isolated sparse checkout. Base: `1b56b2e17e1a12b6a2bbe9c8aeadf623ab16cad7`.
Scope: Continue the wired 386DX candidate `fa53375f9` on its branch.
Add `src/experimental/i80386dx-memory-board.js` and
`scripts/run-i80386dx-memory-board.mjs`. Drive the existing
`test/i80386dx-boot-cpu.test.mjs` through the reusable board and document
it in `docs/I80386DX-BOOT-CPU.md`. Reuse the SRAM/EEPROM device models and
both ideal-net solvers. No changes to the CPU core, device models, package
pins, firmware binaries or Circuit Editor.

The reusable board runs the owned ROM over four wired EEPROM and four
SRAM banks plus a POST latch. Both the reference and compiled ideal-net
solvers execute the same 135 modeled phases, retire seven instructions,
restore EAX to `0x1796c35a` and emit one `0x5a` POST byte. The peer
solver comparison includes the ordered transfers and per-bank write counts.
All 127 focused tests passed with no skips. A removed byte-enable guard
failed the unaligned SRAM round-trip regression. The headless script
verifies the lesson on either backend. The PGA component and Circuit
Editor integration remain open.

## 386DX reset ROM accesses wired SRAM — DONE CANDIDATE, 2026-12-13

Owner: Codex. Worktree: isolated sparse checkout. Base: `5adaedba164291007d8dd6c9f98ac1c2c0424a3f`.
Scope: Continue the wired 386DX candidate `3a90cbbc2` on its branch.
Update `src/experimental/i80386dx-boot-cpu.js`, its test and its documentation.
Admit direct real-mode MOV operands for wired SRAM reads and writes, including
cross-word dwords. Prove the existing SRAM models on four independently wired
data lanes. No general decoder, changes to `i80386.js`, device model,
production pin, firmware binary, or UI changes.

The owned ROM round-trips an unaligned dword across four wired 62256
banks, clears the accumulator before reading and emits the reloaded
byte on the wired POST port. Byte and word paths, DS bounds, disconnected
SRAM reads and writes, and RESET between two writes are covered. All
124 focused tests passed with no skips. A mutation publishing a store
after its first bus word failed the stalled-second-write test. The prior
reset-ROM head passed [hosted CI](https://github.com/CrispStrobe/bw-board/actions/runs/49151374871).
The byte-wide memory models and the 386 CPU core were reused unchanged.
The SRAM controller/test circuit is a fixture. Board packaging
and editor adoption remain open.

## 386DX executes the wired reset ROM — DONE CANDIDATE, 2026-12-13

Owner: Codex. Worktree: isolated sparse checkout. Base: `00106fc18867509ccbb03241e0b7775dce660d57`.
Scope: Continue the wired 386DX candidate `65bb97273` on its branch.
Add `src/experimental/i80386dx-boot-cpu.js`, its test and its documentation,
plus an idle submission query on `src/experimental/i80386dx-bus.js`.
Prove an original reset ROM executes on the existing 386 core, with resolved
fetches, far jump and a single wired POST write despite READY# waits.
Leave `i80386.js`, the separate SingleStepTests PR, AT and Harris behavior,
package pins, and the UI outside the lane.

The candidate now executes five admitted reset-ROM instructions on the
existing 386 CPU. All code fetches and the POST write pass through
resolved nets. The proof checks the high reset fetch, low far-jump alias,
two distinct ROM-selected POST bytes, missing wires, unsupported opcodes,
READY# waits and reset cancellation. Publishing a pending OUT as retired
reproduced the wait regression in a mutation. All 83 focused checks passed
with zero skips. The preceding bus-sizing candidate
[passed hosted CI](https://github.com/CrispStrobe/bw-board/actions/runs/49148764808).
Wired memory operands, the full PGA component and Brickwright adoption
remain open.

## 386DX dynamic bus sizing — DONE CANDIDATE, 2026-12-13

Owner: Codex. Worktree: isolated sparse checkout. Base: `8c978b438a1854172458d298ce341d39f8a8e3d2`.
Scope: Continue the first wired 386DX candidate `1e8e54638` on its existing
remote branch. Update `src/experimental/i80386dx-bus.js`,
`test/i80386dx-bus.test.mjs`, `docs/I80386DX-BUS.md` and this entry for
BS16# read remapping, write duplication and two-beat transfers. Preserve
existing fixed-width results and unrelated CPU, AT, and Harris behavior.
No UI, firmware, supplier pin or packaging changes.

The candidate now samples BS16# at READY# acknowledgement. Upper-only
writes duplicate their data, and split transfers retain the original
address while changing enables for the second physical beat. The decoded
16-bit ROM test failed on the fixed-width baseline and now covers every
contiguous byte selection. A split-write regression detected corruption
when old low-word bits were ORed into the duplicated data. The corrected
implementation passes 64 focused tests with no skips, including existing
Harris bus and digital circuit coverage. CPU integration and PGA packaging
remain open.

## 386DX non-pipelined bus phases — DONE CANDIDATE, 2026-12-13

Owner: Codex. Worktree: isolated sparse checkout. Base: `40cf6beb985b9b21677c7521092f3d3255333a49`.
Scope: new `src/experimental/i80386dx-bus.js`,
`test/i80386dx-bus.test.mjs`, `docs/I80386DX-BUS.md` and this entry.
Deliver the fixed 32-bit physical transfer subset of W386-02 using the existing
digital net solver, including T1/T2, READY# waits, byte enables and a reset
vector ROM read with a disconnected-net control. Existing CPU, AT, and
Harris semantics, UI, pins, and upstream media are outside the claim.

The initial fixed-width implementation qualified nine new tests and fifty
adjacent digital-circuit and Harris bus tests. A mutation that accepts
transfers without READY# failed the wait regression. The reference circuit
read the reset-vector address from connected ROM and rejected independently
disconnected data and READY# nets. The i80386 adapter, power-on timing,
BS16# remapping and the full PGA component remain open.


## Standard-speed Spectrum TZX tape insertion — DONE CANDIDATE, 2026-12-06

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-spectrum-tzx.nU0BOC/board.
Base: d61c6549632984cedc088a6305f1d69081eee4df. Implementation: fix/spectrum-standard-tzx-dec6.
Scope: select the existing TZX parser at the Z80 tape insertion boundary,
validate the fast-loader subset, and exercise the standard-speed tape deck
and checkpoints. Media Lab and Brickwright adoption remain separate.

The new media-slot tests failed on the original TAP-only path. After the fix,
57 adjacent Z80, Spectrum, and checkpoint checks passed. Nine optional
external ROM or engine checks were skipped. The Media Lab OpenSE BASIC 3.2.1
probe booted the verified GPL ROM, loaded the same original BASIC lesson
independently from TAP and TZX, edited it with the keyboard, and confirmed the
output in the 288×224 ULA frame. Malformed tapes, bad checksums, and blocks
requiring playback control produce media errors while preserving the previous
tape.

## XT BIOS Alt-letter keyboard translation — DONE CANDIDATE, 2026-12-05

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-xt-alt-bios.Xsmbfr/board.
Base: f2c77df. Implementation: fix/xt-alt-bios-dec5.
Scope: port Brickwright’s shipped Alt-letter translation to rom/bios.asm
and add a BIOS-level key regression. Exercise the same uHex guest with the
rebuilt ROM. Leave downstream ROM generation and dependency pins separate.

The keyboard regression reproduced Alt+S returning plain s with the old BIOS.
After the fix, 101 focused tests passed. The rebuilt ROM matches the shipped
Brickwright XT ROM byte for byte. The Media Lab uHex proof edited, saved, and
reopened a floppy under FreeDOS 1.4 on both the PC/XT and AT profiles. The
Harris probe now pins these same ROM bytes and still checks that its alternate
PIC mode differs only at ICW4. The BIOS and Harris suites passed 47 tests.

## 6502 shared-RAM framebuffer VSYNC interrupt — DONE CANDIDATE, 2026-12-05

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-framebuffer-nmi.dAOwY9/board.
Base: 9e91d52074393db87eac6ba77524ab0fa058c615. Implementation: feat/framebuffer-vsync-dec5.
Scope: opt-in 60 Hz VSYNC on the framebuffer's NMI wire in M6502Machine.
Qualify normal advancement, WAI, and playback of the two published SD streams.
Preserve existing VGA timing and leave app and Media Lab adoption separate.

Local focused qualification passed 46 tests. Three optional external
fixtures were absent. On the adapted Media Lab #149 proof, built-in VSYNC
reproduced all six original and Extra BW framebuffer snapshots byte for byte.
With the NMI wire disabled, the guest stopped updating after the first clear.

## ACE KIM serial interrupt — DONE CANDIDATE, 2026-12-05

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-ace-kim-proof.qyg3Uh/board-repo.
Base: cd3097f6b879d92550c39878749b47a97a9598ae. Implementation: fix/ace-kim-serial-irq-dec5.
Scope: ACE KIM CPU interrupt delivery and its focused unit regression.
The actual KC Monitor reaches the prompt with an ACIA byte queued but never
sees its interrupt. Preserve the existing keypad IRQ path. Media Lab and
consumer changes remain separate.

The focused regression failed on a serial-only receive before the fix and
passes for both serial-only and simultaneous keypad and serial input.
All 22 focused CPU and KIM-1 tests passed. The published ACE KIM ROMs also
passed serial deposit, keypad execution and serial readback in Media Lab.

## CP/M drive A image handoff — DONE CANDIDATE, 2026-12-05

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-cpm-drive.C3aDNa/board. Base: d36b771665b017472bdbb240e86e4f9ead5fdd41.
Scope: validate and mount saved CP/M RAM disks through the current installer, expose an owned snapshot on the Z80 adapter, and qualify guest save/reopen with the existing CP/M ROMs.

The Z80 target now mounts a saved 256,256-byte CP/M image with matching
CCP/BDOS bytes and exports a copy of the active drive. Thirteen focused tests
passed, including a real guest `SAVE`, cold reopen, invalid size, invalid
system tracks and ownership checks. The BBC BASIC Media Lab TMS9918A proof
replayed through the adapter, including a second process that reopened the
saved file and ran the edited BASIC program. The Controller controls and
Brickwright pin are downstream work.

## PC text-mode hardware scrolling — DONE CANDIDATE, 2026-12-04

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-at-text-scroll.qODIH1. Base: f3778019fc593d3f56402975c4b8904720e5e9f3.
Scope: apply CRTC registers 12/13 to PC text-mode scanout in the CGA-compatible and experimental 386 VGA renderer. Add focused live-register tests. Keep graphics modes and the downstream pin outside this lane.

Both 386 profiles latched an 80-cell display start without moving the
raster. The regression writes the ports and checks the initial row, scroll,
memory wrap and return to origin. Both new cases failed before the change.
After the fix, 101 focused PC display and debugger tests passed. One
optional external Doom receipt test was skipped.

## Circuit Check: remaining false findings and solver stalls — DONE CANDIDATE, 2026-12-03

Owner: Circuit Check review requested by CrispStrobe. Branch:
`fix/circuit-check-remaining`. Base: `76669a25`.
Own: the backward-LED check and `_backwardLedExempt` in `src/board.js`; the
stall-triggered refinement in `src/mna.js` (`solveAssembledRefined`,
`NR_STALL_V`); `polarized_cap.update` in `src/devices/misc-parts.js`; the
unseen-pole seeding in `restore()`. Tests: `test/warnings-teaching.test.js`,
`test/power-on-stall-refinement.test.mjs`, `test/passives-instruments-motor.test.mjs`,
`test/restore-seeds-lm386-pole.test.mjs` and two netlist fixtures.
1. "LED wired backward" fired on LEDs that are reverse biased by design: light
   sensors (`photoSensitivity`), anti-parallel pairs and diode-steered
   oscillators, and any reverse bias below the LED's own forward voltage.
   11 lab benches; 0 after.
2. A Newton run that stalls just above NR_TOL (rounding on a node held only by
   junction leakage and GMIN) now solves with one iterative-refinement step.
   54-motor-driver on STC12/STC15 failed its cold power-on through every
   ladder; it converges now. A run that never stalls is bit-identical.
3. An electrolytic is flagged only when HELD reversed (reverseHoldSec, 0.5 s):
   coupling caps charging through the wrong polarity at power-up were flagged
   (lab-555-mic-fm, lab-charge-pump).
4. restore() seeds LM386 poles as setNetlist and reset() do: a designer load
   left them at 0 V while every run (which resets) started at the bias point.
   Benches whose state after reset differs from a fresh load: 134 -> 17
   (bistables, optics benches whose light the reset clears, microvolt noise).

## Powered reset solves like a power-on — DONE CANDIDATE, 2026-12-03

Owner: Circuit Check review requested by CrispStrobe. Branch:
`fix/reset-solves-like-power-on`. Base: `66ca0fd8`.
Scope: the end of `reset()` in `src/board.js`, a new test and its fixture
(the engine netlist of Brickwright's 54-motor-driver STC15 bench).
reset() solved once from a cold Newton seed. On that bench (NPN motor switch,
flyback diode, base fed from an MCU pin) the solve did not converge after a
run had advanced, and the next advance threw "measurement unavailable".
The designer resets on every green flag. A powered reset now solves the board at
rest and then powers it on, as a fresh board is solved. Measured over all
2,902 Brickwright bench files: unconverged after reset 4 -> 0 (all
54-motor-driver variants), and no bench changed its post-reset voltages except
those 4. Not fixed here: a cold first power-on of the raw netlist still fails
all three continuation ladders. The Circuit path happens to converge, but the
operating point is fragile.
## Idle quasi pins are not "driving" — DONE CANDIDATE, 2026-12-03

Owner: Circuit Check review requested by CrispStrobe. Worktree:
`~/code/local/bw-board-circuit-check`. Base: `66ca0fd8`.
Scope: `getWarnings()`' unconnected-output check in `src/board.js`, the
`_activelyDriven` record it reads, and `test/warnings-teaching.test.js`.
A seated STC12 blink listed 37 Circuit Check warnings, 36 of them "output pin
is driving but nothing is connected" for unused leads. Every 8051 port pin
idles quasi-high from reset and the designer arms each GPIO to that level, so
"has a non-input state" matched every unused pin. Only a pin actively driven
since the last reset (push-pull, or quasi/open-drain pulled low) now counts;
the record is sticky so a blinking pin does not flicker, cleared by reset(),
carried by snapshot()/restore(). Message text is unchanged (the German
pattern in bw-circuit-ui still matches).

## Live 386 planar VGA scanout — DONE CANDIDATE, 2026-12-03

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-board-opengem-vga.5kmxoC. Base: 17e4db8b3bfe3171a1571e184f84c8033642ce71.
Scope: the existing 386 640×480 planar VGA renderer and its focused tests.
OpenGEM reached its desktop, enabled PS/2 input, and switched the Sequencer map
mask from 0Fh to 08h during normal VGA writes. This stalled display updates
because the map mask is treated as part of the accepted scanout mode. Verify
rendering and cursor updates under the original boot through Brickwright.
The downstream dependency pin has its own integration check. The original guest
accepted movement in both directions and repainted 115 pixels per motion
with the scanout correction.

## XT firmware POST wiring — DONE CANDIDATE, 2026-12-01

Owner: Codex Media Lab continuation requested by CrispStrobe. Base:
`85a8a1a0`. Implementation branch: `fix/xt-firmware-post`.

Own the functional XT motherboard's keyboard reset, equipment switch inputs
and PIT-to-DMA refresh wiring for an explicit firmware profile, plus focused
8086 integration controls. Verify clean cold POST and original BIOS floppy,
CGA and keyboard behavior with the pinned GLaBIOS 0.4.2 XT release. Preserve
existing machine presets and media routes. Brickwright adoption and exact
media qualification are separate changes.

Claim #825 landed before source edits. The opt-in XT profile supplies both
switch banks, drives PIT channel 1 into DMA channel 0, and returns keyboard
BAT through the enabled PPI latch after a long clock hold. The original XT
profile continues to use its existing wiring. One-byte PIT programming now
clears the old other byte, which otherwise left the GLaBIOS refresh
divisor near 30,000 instead of 18.

126 focused controls passed. The pinned upstream GLaBIOS 0.4.2 8X ROM booted
the Media Lab fixture directly with neither its Key nor DMA POST warning
and no host key to advance POST. INT 13h read the second sector and the guest
echoed three host keys using INT 16h and INT 10h. Hosted qualification and
downstream adoption remain pending.

## xv6 CLI filesystem export — DONE candidate, 2026-12-01

Owner: Codex Media Lab continuation requested by CrispStrobe. Base:
`7ae919fdd9c88901617d0379bb537152154868de`. Implementation branch:
`feat/xv6-filesystem-export`.

Own the optional filesystem image output of `scripts/probe-xv6-stock.mjs`,
its focused controls, and an extension to the existing xv6 hosted workflow.
Verify a guest file write, a raw slave-disk export and a fresh guest readback
with the same Bochs profile. Preserve existing behavior without export and
reject output if the expected guest transcript never appears. Keep CPU, ATA
emulation and media catalog pins outside this change.

Claim #819 landed before script edits. A local Bochs boot saved a guest-written
file to a 512,000-byte image. A separate boot mounted those exact exported
bytes and read the marker without writing it again. The probe refused missing
transcript controls and an existing destination, and left no image after an
unreached marker. No browser was started. Hosted qualification is pending.
The first hosted run stopped in historical CPU tests after ubuntu-latest
moved to Ubuntu 26.04 and GNU binutils 2.46 changed two fixture hashes.
The workflow now selects Ubuntu 24.04 and retains both expected hashes and
all historical tests.


## SvarDOS 386 ATA multi-sector writes — IMPLEMENTED, 2026-11-30

Owner: Codex Media Lab continuation requested by CrispStrobe. Base:
`a287b03fde35dc3677a86f8114b8fdba731a05a4`. Isolated branch:
`fix/freedos-vga-ata-write`.

Own the ATA inter-sector write policy in `src/experimental/ata16.js`, its
selection by the named 386 FreeDOS VGA adapter and AT machine, and focused
ATA/profile regressions. Keep the existing read delay and the generic
read/write timing. The pinned Bochs BIOS checks write DRQ immediately
after a sector, which returns BIOS status 0Ch after the first sector of
a SvarDOS 20250427 115-sector write. Qualify the fix with the publisher
installer and a fresh boot, and record Media Lab results separately.

Claim #815 landed before source edits. The regression observes BSY (80h)
on the old pin and DRQ (58h) on the corrected named profile. Both initial
and late ATA mounts pass, along with delayed read, generic multi-sector
write, and HDD export tests. Focused local run: 59 passed.

## CP/M page-zero BIOS vector — DONE CANDIDATE, 2026-11-30

Owner: ChatGPT Cowgol continuation requested by CrispStrobe; session
`9524347e1126`. Base: `15cabf4d54bc55e0aaa4fa58eaf7e4d15d0063dc`.
Claim branch: `work/cpm-bios-vector-claim-20261130`. Isolated implementation
worktree: `/tmp/bw-board-cpm-vector-9524347e1126`; one implementation worker.

Own only `roms/cpm/bios.asm`, its rebuilt `bios.bin` and `bios-vdp.bin`,
`test/cpm-bios-vectors.test.mjs`, a scoped `roms/cpm/PROVENANCE` note, and this
ownership entry. The previous boot code wrote the WBOOT implementation
address into page zero. CP/M specifies the WBOOT jump-table entry; programs
derive subsequent console entries from that vector. A new authored COM
witness reproduces the wrong indirect calls on the unchanged pinned BIOS.

Qualify cold and warm boot, derived console calls through the real CP/M
loader, both console BIOS variants, and a negative control restoring the
original vector. Preserve the existing CP/M and VDP execution suites.
Rebuild with Pasmo 0.5.3 and retain source/binary correspondence. The original
CP/M 2.2 Operating System Manual, sections 6.6 and 6.9, is the contract:
https://www.cpm.z80.de/manuals/archive/cpm22htm/ch6.htm .

Claim [PR #813](https://github.com/CrispStrobe/bw-board/pull/813) merged at
`7984c6a42fc804de356027f5a4caa2cbb11b993f` before implementation. The BIOS now
publishes its existing WBOOT jump-table slot. Both variants were rebuilt with
Pasmo 0.5.3; each binary changes exactly one immediate-operand byte without
moving code or data. Four authored regressions pass for the serial and VDP
variants, including actual derived CONIN/CONOUT calls, seven-bit input, and
cold/warm vector preservation. Restoring the original operand in each rebuilt
variant makes all four fail at the intended vector/echo assertions. The four
existing CP/M and VDP execution checks also pass: eight tests, zero skips.
Hosted qualification and upstream landing remain pending; no consumer adoption
is claimed by this local result.

No CPU implementation, unrelated device, guest application fixture, workflow
or consumer-pin changes are owned. Publish the claim before implementation;
qualify and land this upstream repair before any downstream adoption.

## ACK DOS standard-handle lifetime repair — DONE CANDIDATE, 2026-11-29

Owner: ChatGPT ACK continuation, requested by CrispStrobe. Base:
`7edad380200f800fd42b4fee6c859d1cf908db33`; isolated implementation checkout
`bw-board`, branch `codex/ack-language-plan-20261129`. This claim-only branch
`codex/ack-dos-handle-claim-20261129` records the focused follow-up to
[PR #792](https://github.com/CrispStrobe/bw-board/pull/792).

Own standard-handle initialization, close, read/write, IOCTL and duplicate /
force-duplicate lifetime behavior in `src/i8086-dos.js`; focused hand-encoded
regressions in `test/i8086-dos.test.mjs`; an attributed original ACK Pascal
fixture under `test/fixtures/ack-pascal-dos/` and its
`test/i8086-ack-pascal.test.mjs` regression; `THIRD-PARTY.md`; the result section
of `docs/ACK-LANGUAGE-PLAN.md`; and this ownership entry. The retained Pascal
artifact must remain byte-identical to SHA-256
`3e695ac41792bc0d34f32312e537788a4161667dff6696ff85efb9ff8412c4b4`.

An initially open standard-output handle must close successfully; repeated
close and operations on a closed or unopened handle must still fail. Duplicate
handles retain their shared open description after another handle closes;
force-duplicate restores or redirects an exact destination. Fresh COM/EXE
loads initialize their own handle table. Preserve the existing ordinary-file
and unopened-handle regressions and require the exact Pascal guest to emit its
specified output, terminate with exit zero, and stay within its fixed budget.
Retain the original failed trace and notices. No CPU, unrelated device,
package-pin, consumer route, release, workflow or performance change is owned.
Claim [PR #793](https://github.com/CrispStrobe/bw-board/pull/793) merged at
`af56b14a1f02ae7ff88e9245891aa2ee27b6a3d0` before source edits. Implemented
explicit standard-handle lifetime, shared duplicate descriptions, redirected
handle I/O and fresh-program initialization. All 40 focused DOS/real-Pascal
checks pass locally without skips; all eight new regressions failed against
unchanged old source first. The exact Pascal artifact now emits only its
expected line and exits zero after 2,979 steps, against the retained exit-103
failure at 5,457 steps. Independent source review and the same 40 checks pass.
See `docs/ACK-LANGUAGE-PLAN.md` for the bounded scope and source hash. Hosted
qualification and implementation review remain pending; no consumer adoption.

## ACK language execution plan — PROPOSED CLAIM, 2026-11-29

Owner: coordinated ACK integration requested by CrispStrobe. Base:
`7edad380200f800fd42b4fee6c859d1cf908db33`; branch
`codex/ack-language-plan-20261129`. Scope is
`docs/ACK-LANGUAGE-PLAN.md` and its README/PLAN discovery links, plus this
ownership entry. Reproducible compiler/qualification helpers start in the ACK
fork and media lab; Brickwright service generalization remains pending its
claim-first review process. This is a reviewable plan/claim proposal, not a
remotely merged ownership lock. No engine code, fixture bytes, package pins,
performance claims or unrelated ownership is changed here.

The first engine follow-up is actual DOS86/CP/M guest qualification from pinned
compiler outputs. Record platform ABI, numeric restrictions and observed
termination/output; compilation alone is insufficient. Any later engine repair
must identify its own minimal failure, focused regression and reviewed adoption.

## CARDIAC Lab — REVIEW CANDIDATE, 2026-11-26

Default-branch claim publication is pending review. Automatic approval review refused direct default-branch pushes; implementation remains isolated on the feature branch until approval.

Owner: Brickwright CARDIAC implementation lane, requested by CrispStrobe.
Isolated branch: `feat/cardiac-lab-20261126`.
Base: `de8083c5a894a49c9fa4c6f0fb6f8866e2d758c0`.
Scope: Original CARDIAC decimal machine, bounded execution and snapshots, debugger target, modern sampled-input/latched-output circuit adapter device, additive exports/registration, focused semantic and electrical tests and compatibility documentation.

Companion package boundaries: Brickwright, bw-board, bw-circuit-ui and
sb3-creator. Preserve all unrelated CP1, Microtronic, KIM and other work.
One authoritative machine and simulation clock; original CARDIAC opcode order.
Modern circuit I/O is explicitly identified as a Brickwright extension.
Independent code, lesson text and artwork; comparison implementations are
references, with license and semantic differences recorded. No historical
manual assets or incompatible emulator code are imported.

Qualify decimal overflow/shift/branch/input boundaries, source-to-memory
correspondence, actual circuit I/O, execution ownership, incomplete-source
persistence, and desktop/narrow browser operation. Upstream changes are
qualified before exact downstream adoption; local checks are not hosted CI.

## CrispBASIC additional electrical profiles — CLAIMED, 2026-11-28

Owner: ChatGPT continuation requested by CrispStrobe. Base:
`8be0fbc8e91f1ed2cebb26883210efceef9234cc`; feature-only checkpoints on
`feature/crispbasic-machine-profiles-20261128`. Own `src/portable-gpio.js`,
its focused tests and documentation, plus the narrow independently verified
PyBadge RX/TX mapping correction in `src/labwired-chips.js` and its regression.
Qualify PyBadge and STC15 GPIO using actual solved circuit voltages. Preserve
the host adapter's existing `{pin, terminal}` contract and reject aliases
whose electrical topology cannot be represented by one digital latch.
No Board clock/shaft APIs, CPU implementation, default branch or published
release changes are part of this lane. Consumer adoption pins the producer SHA.

## Busch Microtronic Circuits behavioral model — CLAIMED, 2026-11-25

Owner: Brickwright Microtronic implementation lane, requested by CrispStrobe.
Base: `9ff1fff362db4366e11ab47abd62e1f04edc6af6` (the current Brickwright pin).
Isolated branch: `feat/busch-microtronic-circuits`.
Own new `src/microtronic-machine.js`, `src/devices/microtronic.js`, focused tests
and documentation, and additive `register-all.js` registration. Preserve CP1 and
all unrelated work. This phase implements documented learner-ISA behavior in
Circuits; native TMS1600 execution and replacement firmware remain deferred.
No historical ROM, emulator implementation, disassembly or manual artwork is
used or shipped. The device shares Board time and solved input/output nets.
Qualify authored programs, explicit clock wiring, reset/program retention and
malformed-program refusal. Preserve candidates on a feature branch; neither
production adoption nor firmware compatibility follows from local tests.

Continuation: the Microtronic end-to-end circuit check exposed that Board's
scheduled-device substeps solve the new LED current but record its brightness
history only at the final advance endpoint. Own the narrow per-substep LED
sampling correction in `src/board.js` and a coarse/fine advance regression.
Preserve scheduler deadlines, solver decisions and existing scope behavior.

## Kosmos CP1 and reusable MCS-48/8155 — CLAIMED, 2026-11-24

Owner: Brickwright CP1 implementation lane, requested by CrispStrobe.
Base: `eb3ec0a7b4e8557e6e3c181a70a3fad5e8d09f08`.
Feature branch: `feat/kosmos-cp1-20261124`; isolated checkout.
Own new src/mcs48*, src/i8155*, src/cp1*, focused tests and documentation,
additive target/debug/media/export/device registrations, and scoped package
exports. One CPU/machine/circuit state and simulated clock. Preserve existing
targets and unrelated claimed hunks. Companion Brickwright plan:
https://github.com/CrispStrobe/brickwright/blob/main/docs/KOSMOS-CP1-PLAN.md

GPL emulators are research/oracle only: independent implementation subagents
receive hardware specs and observable facts, no GPL code or translated
implementation structure. Record provenance and oracle versions; no historical
ROMs/manual assets in shipped code. Commit/push coherent candidates incrementally.
Qualify ISA/flags/timing/interrupt/port/8155 behavior, CP1 firmware boot/keypad/
display/I/O/CP3, checkpoint integrity, and advertised debugger/circuit behavior.
All existing required landing gates apply. No implementation merge or Lite
production adoption is claimed by checkpoint preservation.

2026-11-25 semantic-debug continuation: exact 2716 observations now qualify a
data-only command/monitor/register profile. The independent observer adds
bounded command steps, full accumulator pairs, CP1 cell breakpoints and frozen
command/halt/error events on the shared machine. Unknown and mask-B ROMs remain
raw-only. Authored synthetic tests and eleven original external-ROM scenarios
cover the behavior; source hashes and limits are retained in
`docs/CP1-SEMANTIC-DEBUG.md` and `docs/CP1-SEMANTIC-OBSERVATION.json`.
No GPL source, annotated firmware or historical ROM is included.

## Seal-compatible ordinary x86 toolchain repair — CANDIDATE, 2026-11-16

Same existing x86 owner, explicitly requested by CrispStrobe, continues PR736.
Own the ordinary `test` job runner/provenance hunks, new
`scripts/check-x86-fixture-toolchain.mjs` and focused
`test/x86-fixture-toolchain.test.mjs`, and this diagnostic guide update.
Actual retained CI artifact14268933723 at head `6b9eefcf` proves GNU as2.46
changed implicit alignment padding: five Win16 bytes and nine VM-task bytes,
already different in relocatable .text before linking. Local GNU2.42 emits
both original sealed images. Select Ubuntu24.04 for the ordinary test job and
require/provenance-record GNU2.42 as/ld/objcopy before its original tests.
Keep all original sources, recipes, seals, assertions and execution limits.
New-head configuration/retention controls do not replace actual hosted fixture
success or required exact-head qualification. No merge or Lite pin advance on
the known failed diagnostic head; no new thorough-tier request or dispatch.

## Two owned x86 fixture mismatch diagnostics — CLAIMED, 2026-11-16

Owner: existing x86 outcome lane, explicitly requested by CrispStrobe. Claim
and diagnostic change together on `lane/x86-fixture-failure-retention-20261116`
from `67d7af9d`. Own only the image-check retention/argv hunks in
`test/i80386-code16-owned-io-trace.test.mjs` and
`scripts/compare-bochs-cpu3-owned-integer-state.mjs`, new shared
`scripts/retain-x86-fixture-failure.mjs` and its focused host controls,
ordinary test diagnostic directory/upload in `.github/workflows/ci.yml`,
this section and the diagnostic README.

Failed owned CI discarded both generated images and supplied no GNU tool
identities. On image-hash failure, retain the existing small build outputs,
source, argv, tool versions/executable hashes and disassembly before cleanup;
rethrow the original hard failure even if diagnostics fail. Success retains
nothing. Original assembly sources, link options, oracle hashes and historical
receipts are unchanged. This enables diagnosis, not a causal toolchain repair
or new guest/performance qualification. No Lite pin advance before the actual
repaired Board head satisfies its required qualification. No full-tier request.

## Actual xv6 performance outcome — MEASURED CANDIDATE, 2026-11-14

Fresh outcome owner continues the same isolated performance branch, requested
by CrispStrobe. Existing Kaggle comparison collected once; no duplicate job.
Combined source `1cf0952ab61799e490d5f3f39236fde8548c45d1` versus frozen
master `d19b5e4d2b8aa0f025fd7a3512db3252e470433d`: opt-in CPU ratio
0.935521664 and wall ratio 0.923193852 (6.45% / 7.68% lower), both 7/7
favorable. All 36 actual xv6 forktest outcomes match at 24,338,279 instructions
each. Independent raw archive, numeric, inventory and original Git/runtime-hash
audits pass; final focused checks 81/81 pass. Ordinary interpreter ratios are
0.985586525 / 0.985644453 (6/7 favorable each). This combined result supersedes
the pending-throughput notes in the individual candidate sections below;
it does not isolate individual contributions. See the
[measured results](docs/benchmarks/x86-dispatch-2026-11-14/xv6/README.md).
Runtime bytes remain exactly the tested candidate. No default adoption,
physical timing, full-suite dispatch or merge claim. Existing full-CI policy
blocker remains for owner resolution under the no-full-CI instruction.

## Native byte memory TEST — CANDIDATE, 2026-11-14

Owner: same x86 performance lane, requested by CrispStrobe after actual
admission-context evidence. Own F6/0 memory TEST decoding in
`src/experimental/i80386-native-byte-block.js`, IR execution and ABI checking
in `src/experimental/i80386-block-spike.{c,js}`, the rebuilt
`wasm/i80386-block-spike.wasm` and its provenance, focused native/WASM tests,
and this section. Same documented Clang 18.1.3 and build flags; no dependency
pin or window policy change.

Actual context counted 488,938 protected32 F6/0 memory TEST instructions;
488,612 combined near-JZ/JNZ fallback observations immediately followed
such a completed fallback. New IR 22 reads one byte through existing validated
DS/SS RAM windows and computes TEST flags with its immediate mask. It leaves
registers and RAM unchanged. Register forms, other F6 extensions and prefixes
remain unsupported. ABI 13 adds this operation without widening the existing
instruction, CS, mapping, privilege, device or event boundaries.

Ninety focused tests pass, including interpreter flag/address parity,
TEST/near-JNZ loop fusion, event bounds, code/data page faults, actual MMIO
read preservation, segment/privilege refusal, stale code/mapping and invalid
IR controls. Actual guest throughput is pending; no measured win is claimed.

## Retry missing native code translations — CANDIDATE, 2026-11-14

Owner: same x86 performance lane, requested by CrispStrobe. Own negative
code-window retry in `src/experimental/i80386-native-dispatch.js`, its
focused controls in `test/i80386-native-dispatch.test.mjs`, and this section.
An ordinary instruction can fill a missing code TLB entry without changing
translation generation. A cached failed decode previously ignored that fill.
Only decoder-null negatives with refused code-window admission now record
translation identity, generation and CS-cache identity; a change retries the
unchanged decoder. Admitted-window unsupported/single-instruction negatives
retain their existing caching. All execution and event guards remain intact.

The near-branch actual candidate retained guest equality but only 1.14% CPU
and 1.56% wall reduction, with 9,136 additional native retirements. Actual
admission-context counts and this candidate's guest throughput are pending;
no performance improvement is claimed from the retry source controls.

## Native near conditional branches — CANDIDATE, 2026-11-14

Owner: same x86 performance lane, requested by CrispStrobe after the actual
cache candidate remained below the 5% target (CPU ratio 0.971733, wall
0.965052 against its paired baseline). Own near JZ/JNZ decoding in
`src/experimental/i80386-native-byte-block.js`, its focused tests in
`test/i80386-native-byte-block.test.mjs`, and this section.

The actual fallback census observed 493,931 unprefixed protected32 near JNZ
instructions and 1,857 near JZ instructions. These encodings were absent
from the native decoder. Decode `0F 84/85 rel32` into the existing branch IR,
retaining signed displacement, six-byte length, target wrapping, existing
code/window admission and all event limits. No WASM or ABI change. Source
tests compare interpreter results for both directions, wrap, fallthrough,
linked loops, caller/chip/interrupt bounds, prefixes and page/fetch faults.
Both short and near branches conservatively refuse out-of-limit targets;
cached blocks revalidate their required target limit after CS cache changes.
Fresh actual xv6 measurement remains pending; no speedup is claimed here.

## Native dispatcher direct lookup cache — CANDIDATE, 2026-11-14

Owner: same x86 performance lane, requested by CrispStrobe after actual xv6
retained only a 1.90% CPU and 2.30% wall reduction for the ordinary-transaction
candidate with opt-in dispatch. Own the direct lookup cache in
`src/experimental/i80386-native-dispatch.js`, its focused tests in
`test/i80386-native-dispatch.test.mjs`, and this section.

A 256-slot cache checks full EIP before reusing a Map-owned entry. Map
replacement, eviction and fallback deletion keep it coherent; the Map still
owns capacity and eviction order. All existing mode, mapping, byte, window
and event guards remain. Actual forktest profiling attributed approximately
5.9% of sample position ticks to the Map lookup; this is motivation, not a
claimed speedup. Fresh actual xv6 candidate comparison remains pending.

## Ordinary 386 instruction transaction — CANDIDATE, 2026-11-14

Owner: same x86 performance lane, requested by CrispStrobe after the batch
candidate missed the actual xv6 improvement target. Own a guarded ordinary
transaction in `src/experimental/i80386.js`, new
`test/i80386-unobserved-step.test.mjs`, and this section. Existing diagnostic
step orchestration remains intact. The ordinary branch retains snapshots,
rollback, trace/shadow/RF handling, task-commit and repeat-fault behavior,
delivery evaluation order and execution-depth admission guards.

The actual xv6 dispatcher CPU profile attributed 9.66% of sampled leaves to
CPU `step`; this motivates separating its ordinary transaction from the
larger observer orchestration. Sampling is diagnostic, not a speed claim.
Actual xv6 candidate throughput remains to be measured. The batch-only
candidate measured CPU ratio 0.99326 and wall ratio 0.99273 on actual xv6,
below the requested 5% target; its larger authored-loop gains do not meet
that actual-workload target.

## Opt-in 386 dispatcher batch amortization — CANDIDATE, 2026-11-14

Owner: x86 performance lane, requested by CrispStrobe. Branch
`lane/x86-perf-current-20261114` from master `d19b5e4d`.
Claim and implementation together under the current delivery instruction.
Own only the default `blockInstructions` option and explanatory comment in
`src/experimental/i80386-native-dispatch.js`, focused additions in
`test/i80386-native-dispatch.test.mjs`, the portable harness in
`scripts/bench-i80386-dispatch/`, retained representative measurements in
`docs/benchmarks/x86-dispatch-2026-11-14/`, and this section.

The existing opt-in dispatcher now amortizes validation and JS/WASM state
transfers over at most 64 instructions instead of 16. Its existing caller,
chip, LAPIC, interrupt, debug, mapping and code guards remain intact; an
explicit smaller batch remains supported. The ordinary machine path and
dispatcher opt-in status are unchanged. Public correctness controls compare
full batches, caller/device bounds, repeated chip flushes, pending interrupts,
debug traps, code edits and newly faulting mappings with ordinary execution.

Current-main comparison uses an authored paged protected32 register loop,
not historical xv6 forktest. Seven retained comparisons measured mean whole
process CPU 1.282532 to 0.900839 seconds (29.76% lower) and wall 1.163170 to
0.760233 seconds (34.64% lower), all seven favorable in each metric. A second
indexed RAM loop measured 31.02% lower CPU and 38.45% lower wall time, with
all seven favorable. Raw samples, metadata and source binding are retained
with the [results](docs/benchmarks/x86-dispatch-2026-11-14/README.md). These are
host throughput observations, not calibrated 386 timing or general-workload
claims. Clean xv6 qualification and independent review remain pending; no
production adoption or merge follows from the loop measurement alone.

## Source-bound selected-motion diagnostic — IMPLEMENTED CANDIDATE, 2026-11-12

Owner: delivery follow-up lane, requested by CrispStrobe. Branch
`lane/motion-source-diagnostic-20261112`, base `0f78a4a8`.
Own only new `.github/workflows/labwired-motion-source-profile.yml`,
`scripts/prepare-labwired-motion-diagnostic.mjs`, its focused test,
`docs/LABWIRED-MOTION-SOURCE-DIAGNOSTIC.md` and this section.

Scope amendment requested 2026-11-12: also own the bounded diagnostic-only
exception in `.github/workflows/ci-tier-gate.yml`, its scope-classifier helper
`scripts/check-motion-diagnostic-scope.mjs` and executable controls
`test/motion-diagnostic-scope.test.mjs`. Admit only a nonempty exact diagnostic
path set after real focused controls pass in the gate. Mixed production, pin,
unknown workflow or invalid/API-error inputs refuse. Preserve docs-only and
existing full-label behavior for all unrelated paths; every other enabled fast
check remains required. No thorough-tier selection, label or dispatch is owned.

Prepare a manually selected, diagnostic-only profile of one existing immutable
NODEJS artifact. Admit an exact successful producer build, Core commit,
module/glue hashes and source checkout; pin Node 22.23.4, preserve the unchanged
motion guest, and collect separate unsampled compiler trace and whole-process
CPU profile. Retain raw failures. No dispatch or original acquisition is selected
by registration or implementation. Existing qualification floors, engine pins,
artifact event contracts and production workflows remain unchanged. Actual
execution requires a separately recorded diagnostic run and retained-input provenance;
profile timing never replaces ordinary qualification. Test refusal before engine
execution and actual source wiring; document limitations and next steps.

Registration landed `d9dd4ad3`; gate scope amendment landed `2aa43dd1`. Candidate tooling uses a separately admitted
retained-byte transfer; the workflow has no original-artifact download route.
Eighty-six focused scope/admission/profile/parser/ELF controls pass, no skips; actionlint
passes. Distinct retained release-consumer bytes have normalized provenance, not
a false qualification-archive ownership claim. Published reference release asset
IDs and notice digests are independently admitted before transfer acquisition.
Two source/toolchain-bound compiles have identical independently read load images;
non-loadable temporary symbol names change full ELF hashes. Runtime admission holds
the load-image digest and preserves each full hash, rather than forcing equality
with unavailable original ELF bytes. A private Kaggle diagnostic controller is separately prepared with retained bytes;
service capacity/input refusals produce no application result. No transfer,
diagnostic run, qualification or performance improvement is claimed.
See `docs/LABWIRED-MOTION-SOURCE-DIAGNOSTIC.md` for custody prerequisites and
source-bound execution/readback steps.

## S040 producer checker rerun against labwired-wasm-fa992f35 — CLAIMED, 2026-11-11

Owner: Lite browser-gate lane (Claude), requested by CrispStrobe. Branch
`docs/s040-checker-rerun-fa992f35-20261111` from master `33d3ee39`. Claim and
change together (one PR). Owns the top-level `producerQualification` block of
`test/fixtures/labwired/esp32s040/manifest.json`, its sentence in
`docs/ESP32-4848S040.md`, and this section. The unchanged Core checker
`tests/fixtures/esp32-4848s040/check_wasm.cjs` at `fa992f35` ran once on Node
22.23.4 against the release's Node assets (hashes as in the manifest): exit 0,
`passed: true`. No engine, fixture, test, gate or threshold changes.

## LabWired engine catalog and S040/S3 fixtures follow labwired-wasm-fa992f35 — CLAIMED, 2026-11-10

Owner: Lite browser-gate lane (Claude), requested by CrispStrobe for Lite tasks
I1/I2. Branch `lane/labwired-engine-fa99-20261110` from master `c840653f`.
Claim and change together (one PR). Owns the `PIN` line of
`scripts/build-labwired-wasm.mjs`, regenerated `src/labwired-catalog.js`, the
engine/source/release blocks of `test/fixtures/labwired/esp32s040/manifest.json`
and `test/fixtures/labwired/esp32s3-flash/manifest.json`, the matching identity
prose in `docs/ESP32-4848S040.md` and the S040 fixture README, and this section.

Lite already ships the immutable, two-build `labwired-wasm-fa992f35` release
(Core `fa992f35`), but these supplier fixtures still name `9c420649`, so Lite's
S3 and S040 browser gates refuse the mismatch. Core `fa992f35` is not a
descendant of `9c420649`; the S040 system/chip YAML, probe, build script and
checker are byte-identical between them. Retained firmware/ROM identities
(`3b655aef`) are unchanged. No gate, count or assertion is relaxed.

## i8086/i80386 debug target: leave a code breakpoint on Run/Step — CLAIMED, 2026-11-09

Owner: x86 lane (Claude), requested by CrispStrobe. Branch
`lane/debug-bp-leave-on-resume-20261109` from master `04374a83`. Claim and
change together (one PR). Owns the `run()`/`step()`/`runFor` breakpoint hunk of
`src/i8086-debug.js`, new `test/i8086-debug-leave-breakpoint.test.mjs` and this
section.

A code breakpoint is tested before its instruction executes, so Run or Step
issued while stopped on that address re-hit it at once and retired nothing.
run()/step() now exempt exactly the halt address, once, for the first
instruction only; a later arrival (the next pass of a loop) halts as before, and
a breakpoint on the start PC of a first run still halts. Tests cover step and
continue from a breakpoint and the loop re-hit on both the 8086 and 386
targets, with four executed mutants. No timing or replay semantics changed.

## i80386 forward debug disassembly listing — CLAIMED, 2026-11-08

Owner: x86 lane (Claude), requested by CrispStrobe. Branch
`lane/386-debug-disasm-20261108` from master `a4762210`. Claim and change land
together (one PR). Owns new `src/i80386-disasm.js`, new
`test/i80386-disasm.test.mjs`, the `disasm`/`nextCodeAddress` hunk of
`src/i80386-debug.js`, the one-line removal of those two names from the
unsupported list in `test/i80386-debug-capture.test.mjs`, the added inventory
entry (and its fixed count 78 -> 79) in
`scripts/i80386-debug-guest/reader.py` and this section.

The 386 debug target gains a forward linear listing in the current code
segment: linear addresses (CS cache base + EIP), 16-bit and 32-bit (D bit)
code, 66h/67h prefixes, FS/GS, SIB and the 386 0x0F map. Plain 16-bit code
without 386-only bytes is delegated to the existing ground 8086/186 decoder.
Unknown encodings are explicit one-byte `db` rows. Paging-enabled listing is
refused rather than guessed. Tests use hand-checked vectors (no independent
disassembler is installed locally), a length cross-check against the 186
decoder and seeded mutants. Symbols, writes, checkpoints and replay remain
unsupported. No CPU, timing, guest or physical-accuracy claim.

## i80386 paired-v3 harness, exact device goldens and low-RAM read candidate — CLAIMED, 2026-11-02

Owner: x86 performance follow-up lane (Claude), requested by CrispStrobe.
Branch `claim/paired-v3-20261102` from master `cda9d13b3e5b4a3e40854f45e04d110ab2a57ef3`.
Owns new `scripts/i80386-paired-v3/**`, `test/i80386-paired-v3.test.mjs`,
`.github/workflows/i80386-paired-v3.yml` and this section. The paired-v2
files stay byte-identical. Claim and harness land together (one PR).

Follow-up C: reader v3 derives exact PIT fraction, RTC phases/register C,
8042 queue, debt and deadline independently and admits both retained v2
originals; perturbed copies are refused. Follow-up B: profile of master's
authored loop put `_read386` at 8.5% self time (every opcode byte fetch goes
through the full decode below 1 MiB). Candidate arm B `fcbd8c68…` adds one
guarded line. Predeclared in `request.json` before any run: same gate, one
capfit then one paired dispatch, originals acquired once, failures retained.
Adoption, if the gate passes, is a separate PR with `ci:full` and the
x86-xv6 guest job; otherwise the candidate stays unadopted.

## ESP32-4848S040 trusted board profile — DONE candidate, 2026-11-01

Owner: ChatGPT ESP32 board integration lane, requested by CrispStrobe. Base default branch: `90c70755981adb56774f245c1b6ba2ecf2cfbadc`. Companion firmware-boot implementation: PR722. Own this section and additive S040 behavior only.

Release packaging continuation, approved by the owner on 2026-11-01: also own
the exact source-license copies in `scripts/build-labwired-wasm.mjs` and the
notice verification, two-build comparison and publication hunks of
`.github/workflows/labwired-wasm.yml`. The current immutable production release
contains both Core and producer notices; future immutable builds must retain
them before publication. Compare fresh builder output with the exact built
Core commit and this producer checkout. Retained-build mode adds only those
source notices without rewriting its original artifacts or receipts. Preserve
every existing build, determinism, engine, SAMD and selected-motion gate, all
production pins, and the pending S040 release boundary.

Ordinary-CI diagnostics, 2026-11-01: Test now retains stdout/stderr under
explicit pipefail and uploads the log after an executed Test, using its actual
run/head/attempt identity. A skipped Test adds no missing-file failure. Test
inputs, selection, triggers and failure status remain unchanged. This does not
qualify S040 or classify failed run `41354797778`, whose complete diagnostics
remain unavailable and whose ordinary-test failure is unclassified.

Add the exact `labwiredBoardId: 'esp32-4848s040'` selector for addressed Xtensa ELF and explicit merged-flash ROM boot. The initial UF2 intent is narrowed after source inspection: the existing converter emits Cortex-M ELF and reads an ARM reset vector, so S040 explicitly refuses UF2 rather than guessing another architecture. Resolve the canonical internal ST7701/GT911 assembly from the supplier catalog; optional H1 circuit bindings derive from the actual board and selected MCU. Reject custom YAML, competing chip/pin/clock/profile overrides and unsupported electrical functions. Physical kind is `esp32_4848s040`; only H1 GPIO1/2/40/43/44, two grounds and 5V supply are exposed. GPIO uses 3.3 V logic. Do not manufacture generic DevKit pins, firmware output, native USB access, radio or analog support.

Own `src/labwired-board-profile.js` (new); narrowly necessary S040 hunks in `src/labwired-{firmware-boot,adapter,debug,bridge,chips,catalog}.js`, `src/debug-target-factory.js`, `src/devices/board-kinds.js`; exact catalog/build-PIN adoption and generated source bindings; focused board/profile/display/input/circuit tests, fixture manifest, workflow and documentation. Preserve the M1 factory/ROM validation, existing SAMD route and every other board. The core companion owns bank-1 public pad access. Pad direction, pulls and open-drain require actual qualified register/driver evidence; unsupported bindings are refused explicitly.

Qualify the real source-owned S040 guest through the public target, display state/generation/RGB565, typed touch down/move/up and redraw, reset/input ownership, exact H1 output/input/direction handling and meaningful negative controls. Local candidate-artifact results are provisional. No consumer production adoption before owning source and its immutable two-build-qualified release land. Keep all existing CI/provenance/performance gates; report silicon drift as pending without inventing a capture or human acknowledgement.

Implementation is isolated on `lane/esp32-4848s040-profile-20261101`. It began
from PR722 head `2dd15ec3b5669a2ed5a21144697947499f29501e` after claim merge
`691ff39a8a3c96ae47f747324d1c51dee1f6fd44`, then rebased onto M1 census successor
`cf42ddbd5a98acac64973e972024376dd72cb80b`. The original M1 ledger and census
registration remain intact. The production catalog and engine PIN are unchanged;
the final supplier assembly/release is still a prerequisite for production use.

Source controls pass 28/28 with a separately retained test-only import hook for
the exact candidate catalog entry. They establish selector/ELF admission,
complete frames and cache state, typed atomic input, actual H1 net ownership,
register/mux refusals, singleton isolation and failure cleanup. They use a
configuration double and are distinguished from real execution. Unchanged
bridge (20), display (11), chips (9), board-kind (16), device source stamping (2)
and M1 structural controls (20) also pass. After failure-cleanup changes, the
existing target surface passes 45/45 and input boundary 11/11, including four
actual v2 backend cases. Census tree coverage passes 3/3 and
census contracts 18/18; no debt, detector, existing gate or exemption changed.

Real final v2 qualification passes all three permanent cases with zero skips:
exact fixture admission; the source-owned S040 guest through the public factory
with 19 grouped panel/touch/reset/H1 controls; and the retained M1 Arduino image
boot/reset through the same trusted selector plus merged flash. The latter
prints real UART0 SMOKE_OK before and after caller buffers are overwritten and
the target resets; the panel remains pending because this smoke image never
initializes RGB. The original missing exact-sketch/toolchain provenance is
preserved. This proves the loading route, not a new compiler or SDK profile.

The five actual H1 pads pass high/low input and output, direction changes with
no edge, GPIO bank separation, pull-down, open-drain release and detach/remux
release. A tiny authored Xtensa guest selects GPIO function 1 before bank-1
coupling starts. S040 creates no synthetic board_io Button bindings because
they inject a default level during machine construction. Coupling uses the
separately reviewed `set_gpio_external(peripheral, pin, true/false/null)` seam;
unsupported mux/matrix/input-buffer configurations stay explicit. A one-pad
net, duplicate self-reference or nonexistent terminal is not an external wire.

The candidate fixture manifest binds producer base
`b6a8b2548ee01262001a04117c2d265f66350400` plus complete review patch SHA-256
`96049ec5b16082c6596fc568f368af85c4b0996a434887bc79590830a4093446`, and the exact
29,022,073-byte WASM SHA-256
`ecd690208c5e96f2756a3ffc44d84c39cc6c896f4e6ad6080e11b6bf1a467d0a`.
The producer's unchanged full-session snapshot regression passes on v2. Its
original v1 replay failure and passing v1 functional/browser observations remain
retained separately; they are not relabeled as release evidence.
Release-adoption audit found that the manifest's historical v1 WASM reference
had accidentally copied the current v2 hash and length. The continuation
corrects only that reference to the unchanged original v1 receipt:
29,021,982 bytes, SHA-256
`433a2611afa7939273887de5ddfe850345fab8bfdb72779671f3b4678c580d42`.
The focused admission control reproduces the wrong-reference failure, then
passes with the correction. The original commits, scratch receipts, v1 replay
failure and current v2 executable assets remain unchanged.
The final standalone CUI browser also passes 41/41 with these frozen M2
modules and exact v2 web/WASM bytes: full frame, actual GT911 down/move/up and
guest redraw, unbound-part isolation, owner replacement and removal release.
Its report SHA-256 is
`01780ffbed4a72c472ff2f563da1888e5d5f76eb31e8d49b61180d2080e19a7a`.
This is standalone CUI plus the public factory, not a completed Lite S040 route.

The fixture reader hashes all glue/WASM/guest/ROM inputs before executable
import and preserves M1 artifact identities. A new truthful census row names
the external input. The dedicated workflow requires a qualified release and
31 actual cases with zero skips; candidate fetching and required execution
refuse before any provisional artifact can satisfy it. The current manifest
is deliberately not release-qualified. Required source/silicon review,
independently repeated immutable build, catalog adoption and exact-head hosted
qualification remain pending. Existing M1 CI jobs split across separate runs
are not combined into a passing prerequisite. The interface, reproduction and
limits are documented in [ESP32-4848S040.md](docs/ESP32-4848S040.md).

## ESP32-S3 merged-flash public debugger route — DONE candidate, 2026-11-01

Owner: ChatGPT ESP32 support lane, requested by CrispStrobe. Base: `dfdd1d0ee4a8109ca1212fb14dadde09dfe84ed0`. Isolated implementation branch; companion Lite claim `lanes/2026-11-01-esp32s3-firmware-boot.md` is merged. SAMD PR721 is confirmed merged; preserve its software-profile behavior.

Own the new `src/labwired-firmware-boot.js` validator/profile/ROM identity seam, narrow explicit S3 flash boot additions in `src/labwired-adapter.js` and `src/debug-target-factory.js`, `test/labwired-esp32s3-flash.test.mjs`, `test/fixtures/labwired/esp32s3-flash/manifest.json`, `scripts/fetch-esp32s3-firmware-fixtures.mjs`, a focused `.github/workflows/esp32s3-firmware-boot.yml`, necessary source documentation and this section. Carry explicit merged-flash and admitted ROM bytes through the public factory and reset; select the declared UART/USB console. Retain ordinary addressed-ELF/UF2 guards and the classic ESP32 behavior. Caller ROM admission uses exported immutable source/hash identities. Reject competing configurations, malformed or wrong-chip firmware, absent ROMs, unaddressed app-only input and invalid segment/partition bounds.

Qualify existing S3 ELF breakpoint/resume plus retained real Rust tier-1 and Arduino flash fixtures through this factory, reset input-copy stability, console selection and meaningful malformed-input controls. The Rust esp-hal application uses an ESP-IDF bootloader; it is not an ESP-IDF C application. Hosted focused proof must require the real pinned engine/fixtures rather than silently skip; use the existing engine release without rebuilding it. Preserve all existing integrity/CI gates and source pins. No claim of S040 display/touch or physical-board behavior from this milestone. Shared behavior lands here before Lite adopts its exact qualified source.

Implemented on `lane/esp32s3-firmware-boot-20261101` after claim merge
`90c70755981adb56774f245c1b6ba2ecf2cfbadc`. The explicit profile supplies
copied merged flash and admitted ROM bytes as named engine inputs on every
reset. Structural admission derives app offsets from the partition table,
requires S3 boot/app headers and complete segments/checksums, and bounds the
layout to 16 MiB. Ordinary ELF/UF2 and the merged SAMD software-profile route
remain unchanged. Exact ROM identities and the host's hash-admission duty are
publicly documented in [ESP32S3-FIRMWARE-BOOT.md](docs/ESP32S3-FIRMWARE-BOOT.md).

Local qualification: 23/23 focused cases, including both retained compiler
outputs booting through the factory again after reset, and a real wrong-console
negative; 1/1 original S3 ELF breakpoint/resume case with the retained engine;
21 existing firmware-only source controls, 11 display and 45 target-surface
cases. All six downloaded engine/ROM/firmware artifacts passed the recorded
length and SHA-256 admission. The focused workflow's executed-case reader was
also checked against these TAP receipts. The retained Arduino `SMOKE_OK` bytes
are observed on UART0; selecting USB leaves them in the unheard UART stream
and reports a mismatch. Supplier CDC build prose is not substituted for this
artifact observation.

Provenance correction after the first candidate: the fixture id is now
`rust-tier1`, matching its retained Rust source and build recipe. The Arduino
smoke image's exact sketch source and compiler/core lock are not retained in
the supplier snapshot; the separate source-debug sketch belongs to another
binary. No image, hash, executable path or assertion was changed by this
correction. The manifest and documentation distinguish retained-artifact
execution from rebuilding a compiler toolchain.

Hosted qualification is pending on the final candidate head. Require the new
focused workflow and the selected existing checks before a normal matched-head
merge; do not publish an unmerged source as Lite's dependency pin. This
milestone makes no S040 display/touch, circuit, flashing, block-code-generation
or arbitrary-firmware compatibility claim.

Required census registration follow-up: the dedicated firmware workflow passed
at PR722 head `2dd15ec3b5669a2ed5a21144697947499f29501e`, but ordinary CI remained
failed. Its source-derived census guard was reproduced locally: the new
fixture-gated test had no census row. The continuation adds the truthful
`LABWIRED_ESP32S3_INPUTS` fixture row and a source control distinguishing the
ordinary CI absence from the dedicated workflow's mandatory hash admission
and executed-case checks. The census detector, frozen debt, existing gates
and emulator behavior are unchanged. Full qualification remains pending on
the new exact candidate head; this registration does not turn the prior failed
run into a passing result. Local follow-up checks: the unchanged tree-census
guard changes from one failure (the new unnamed file) to 3/3 passing, and all
17 census source/CLI contracts pass, including the new workflow distinction.

## Explicit software-profile debugger factory — DONE candidate, 2026-10-29

Owner: Codex SAMD continuation, isolated checkout `lego-work/spike-delivery-20261028/bw-board`;
base `9c2fb685`. Own this section, the LabWired branch in
`src/debug-target-factory.js`, and focused factory controls in
`test/labwired-firmware-only.test.mjs`. Add an explicit no-circuit software
profile option carrying caller-admitted system/chip YAML, input blobs, clock
and display ids to the existing adapter and debug target. Refuse combinations
with a circuit, catalog board, or competing configuration; never silently
replace a circuit. The caller owns trusted profile admission. Keep existing
board/catalog behavior and require addressed ELF/UF2 firmware. Qualify reset,
input and display forwarding and refusal controls before normal landing; no
`ci:full`. GUI selection and consumer pin adoption remain separate.

Focused factory, display and input-boundary tests pass; the retained real
engine accepts the exact admitted profile through the factory and discovers
its eight buttons without executing the guest. Input blobs are copied before
reset. Existing qualified guest originals remain unchanged.

Handoff: [PR721](https://github.com/CrispStrobe/bw-board/pull/721) folds this
factory and the RGB888 decoder below. Before landing, review the final PR head,
require the selected hosted checks and a normal matched-head merge, and verify
the actual parent/tree. At the last status check the runnable checks were
queued; the unlabelled `full CI requested` administrative check is not a
passing result. The operator directed no `ci:full` label. After the real
supplier commit lands, the Lite owner advances its bw-board pin through the
vendor regime; do not publish an unmerged branch as a pin. The consumer's
complete pending work is in Lite `lanes/2026-10-29-samd-explicit-debugger-route.md`
on draft PR1565. Preserve all other owners' lanes and worktrees.

## SAMD controller-memory RGB888 display — DONE candidate, 2026-10-29

Owner: Codex SAMD continuation, isolated checkout `lego-work/spike-delivery-20261028/bw-board`;
base `916bfe9ed3c861a5d3d260edcdb9287e2ef7cd25`. Own this section,
`src/display-decode.js`, and focused controls in `test/labwired-display.test.mjs`.
Add only the engine's RGB888 controller-memory format, preserving its three
reported channels and refusing incomplete or unknown-pixel frames. Keep all
existing formats and their behavior. Source and exact-head tests precede a
normal landing; no `ci:full` label. This is software controller memory, not a
claim about a physical panel. GUI routing and package adoption are separate.

Focused display and input-boundary controls pass, including the original real
WASM input tests. An independent byte comparison decoded all 102 retained
browser and installed RGB frames with every channel preserved; no guest replay.
The target withholds frames while the engine reports unknown pixels.

## i80386 read16 contiguous-page two-byte read adoption — DONE, 2026-10-28 (PR718 merged 8785e468; Lite pin PR1503)

Owner: Claude x86 lane. Claim and change in this one PR (branch
`lane/read16-adoption-20261027`, base master `2d5e892251290b02585973db7b95413f3ea0c303`).
Own only this section and the measured five-line `size === 2` arm of
`_readLinear` in `src/experimental/i80386.js`, byte-identical to unadopted
`55917c48dffe0c7c743388024481ef0a47a7c76c` (runtime arm B of paired-v2).
No other CPU, test, fixture, pin or workflow change.

Evidence: paired-v2 run 40531608266 (claim PR712, harness PR714/716) admitted
by its standalone reader: CPU A/B median 1.0685, minimum 1.0509, wall B/A
median 0.9365 on one Xeon 8370C hosted runner; gate unchanged. Before merge:
every enabled exact-head check including the `ci:full` tier, whose
path-triggered x86-xv6 protected guest and vectors jobs run on this exact
source. Authored-loop timing only: no physical RTx, general-workload or
whole-OS claim. The old .999455 failure stays retained.

## i80386 read16 paired-v2 ten-million-retirement plan — DONE, 2026-10-28 (gate PASS, run 40531608266; see docs/I80386-READ16-PAIRED-V2-PLAN.md)

Owner: Claude x86 lane (task 2). Claim branch
`claim/read16-paired-v2-20261027` from master
`e5bf38a5f2936a461be15bed3c568e9090bd4d77`. This docs-only claim merges
before any code, as [the plan](docs/I80386-READ16-PAIRED-V2-PLAN.md) requires.

Own only new
`scripts/i80386-read16-paired-v2/{fixture.mjs,run.py,reader.py,controls.py,source-rows.json,README.md}`,
`test/i80386-read16-paired-v2.test.mjs`,
`.github/workflows/i80386-read16-paired-v2.yml`, this registry section and
matching paired-v2 task prose. Every new execution guard starts false.
No CPU, producer, existing reader/fixture/workflow, pin or source-policy edit;
spent event identities and the old one-million failure/refusals stay intact.

Fixed gate, never weakened: ten million actual retired instructions of the
media-free five-operation loop, 25,000-instruction throwaway warmup per fresh
child, eighteen children (ABAB warm, then AB BA AB BA BA AB BA), whole-child
CPU A/B median >= 1.03 AND every pair ratio > 1, wall B/A median <= 1.02.
One CPU, 1 GiB no swap, 64 tasks, 60 s child deadline. Independent
architecture/device goldens and cap-fit proof precede activation; the full
tuple saturates at 16 loops (AX alone 15) and is insufficient on its own.
The old minimum .999455 stays FAILED/unadopted. No physical RTx, whole-OS
or general-workload claim from any result.
## i80386 VM86 common-context / TSS RAM / current native profile — claim, 2026-10-27

CLAIMED — x86 lane, branch `lane/386-vm86-common-context-20261027`, initial master
`e5bf38a5f2936a461be15bed3c568e9090bd4d77`. Claim and change travel in one PR.
Own exactly: `scripts/i80386-vm86-common-context/**`,
`test/i80386-vm86-common-context.test.mjs`,
`.github/workflows/i80386-vm86-common-context.yml`, this section and a status
paragraph in `docs/X86-NEXT-LANES.md`. No edit to `src/experimental/i80386.js`,
existing VM86/task tests, comparison adapters, ring-3 INT/IRETD source, V3 cleanup,
native builders/providers/ABI, pins or other workflows.

One authored strict-386 boot sector with explicit GDT, IDT, two TSSs and stacks:
VM86 entry by IRETD, INT through a DPL3 interrupt gate to CPL0, IRETD back, then
INT through a task gate into a nested task. Expectations for the whole GDT, both
TSS images, handler/task stacks and VM86 RAM words are derived without a CPU model.
The reference profile is pinned upstream Bochs `REL_2_7_FINAL` built unmodified at
CPU level 3 in the job; it writes CS descriptor accessed bits, which QEMU 8.2 TCG
omits on gate/task CS loads. No accessed-bit mask, CPU semantic change or reuse
of the refused ring-3 V2 QEMU authority. Controls: CPU-source mutations
(accessed-bit write, nested NT) and reader adversaries must fail. The actual job
runs only for one admitting label event on the exact head and retains originals
for an independent reader. Finite fixture only: no full-OS, enhanced-mode,
application, physical-386 or performance claim.

## Explicit Shockley junction DC reachability — DONE candidate, 2026-10-26

Owner: Codex circuit/instrument campaign owner. Isolated branch
`claim/junction-dc-anchors-20261026`, exact initial master
`131beeacf09d24415af953a3b62618f1cb08b6a5`. Claim PR709 merged at
`69c728b36295219ee7ddf04653655d40f37674d4` before implementation. The
implementation branch is `lane/junction-dc-anchors-20261026`; its commit
containing this section identifies the candidate without a self-hash. This is the supplier repair for two retained, pre-solve
DC-floating refusals in a separately admitted teaching-circuit study; it
neither changes those originals nor turns them into successful measurements.

Own exactly five paths: this registry section; `src/board.js` only the
`dcFloatingNets` reachability helper; `test/diode-operating-point.test.mjs`;
`test/npn-operating-point.test.mjs`; and the shared test-only helper
`test/helpers/junction-dc-source-mutation.mjs`. Recognize only the structural
conductances already present in admitted explicit Shockley stamps: diode/LED
anode–cathode and NPN base–emitter/base–collector. These are real parallel
junction conductances in the current model, including cutoff. Model validation
must precede their admission. The NPN base is a conducting junction terminal;
MOS gates and ideal control pins retain their existing insulating semantics.

Preserve implicit/PWL semiconductor refusals, disconnected terminals, floating
capacitor/current-source/control networks, MOS gate/bulk boundaries, observational
state, convergence/KCL requirements and every numerical/work bound. No generic
semiconductor or region-dependent collector–emitter edge. Do not add resistors
to the authored circuits to bypass a model boundary. No `src/mna.js`, transient,
meter, CPU/firmware, workflow, oracle census, package/pin or unrelated-doc edits.
Existing MNA/transient and meter owners retain their sections and files.

Qualification: self-authored bridge (positive/zero/negative excitation) and
constant-current-tail differential pair, plus a distinct base–collector
reachability witness; original source must refuse each corresponding topology
before the repair. Afterward require finite converged operating points,
observational-state preservation, signed currents, KCL and independently
executed SPICE under explicit matched model/junction-conductance conditions.
Freeze expectations before numerical observations. Each junction-edge omission
must load a buildable actual Board module, preserve a grounded positive
control, and restore its own named refusal; retain current-source/capacitor/ideal-control
and MOS-gate negatives. Correct the existing explicit-diode refusal assertion
into a load-bearing model-law positive, preserving invalid-model negatives.
Use the existing hosted required-ngspice tests and all enabled exact-head CI;
no local solver/oracle experiment or unchanged failed rerun. Normal matched-head
integration only after qualification. Any CUI/Lite package adoption is a later
explicitly scoped return leg with a genuinely new study intent and identity.
No physical-device, full-domain, deployment or release claim follows.

Candidate checkpoint: only the three admitted junction edges were added to
reachability; no MNA stamp changed. Tests cover D/LED bridge polarity and zero,
all five tail-pair bias points, a distinct base–collector witness, actual-source
edge omissions with grounded positive controls, signed KCL and copied-state
preservation. The old explicit-diode false-negative assertion is now a positive
model-law witness; disconnected/invalid-model and existing ideal-control/MOS
negatives remain. The shared helper loads actual buildable Board modules in
owned temporary mirrors without changing the canonical source. NPN state
checks now compare copied values as well as identities. Syntax and whitespace
checks passed. Hosted fast qualification then reported 9554 tests: 9248 pass,
one failure and 305 declared skips. The new tail-pair reference comparison
failed at the first 0.68 V input's output-voltage assertion (unchanged 1e-8 V
bound); other new bridge/collector controls passed. A forward diagnostic exposed
a 46.874 nV collector discrepancy while both raw native collector currents agreed
within 3e-16 A. Primary ngspice-42 source review explains the red: its parser
grounds an omitted fourth BJT substrate node, the default vertical NPN connects
that branch to collector-prime, and its load contributes gmin through the hidden
grounded-substrate branch. The retained raw reference obeys both the predicted
load-line residual `gmin * Vcollector` and terminal-current sum
`-gmin * Vcollector`; it does not establish a Board model-law defect. Whether
ngspice used a fallback source-Newton path, or retained fallback diagonal
padding, was not established by that original.

The forward test-only reference declares each new fixture's fourth substrate
node at its collector (their explicit Board cards have no substrate law and
rb=rc=0), retains the physical B-E/B-C `JUNCTION_GMIN`, and requires a direct
operating point with gshunt, gmin stepping and source stepping disabled. A
same-input causal control compares the legacy grounded-substrate deck with that
matched topology and requires the source-predicted residuals to disappear; it
does not normalize reference output. The original five tail-pair bias points,
three base–collector points, three buildable edge mutants, raw native/reference
diagnostics and every 1e-8 V, 1e-10 A and KCL bound remain. Production board/MNA bytes and the diode/mutation-helper tests are unchanged. Hosted qualification and
supplier adoption remain pending; this is not a qualified repair or an unchanged
rerun.

## SAMD active-game engine/config producer — claim, 2026-10-26

DONE — qualified producer/exact-byte publication; Codex SAMD continuation, owned isolated checkout on branch
`lane/samd-engine-producer-20261026`, exact base
`490bd162ef94a570966824c4d804164c00d1746a`.

Own this section; the exact qualified Core PIN in `scripts/build-labwired-wasm.mjs`;
a pure `scripts/lib/labwired-samd-profile.mjs` config-asset writer and focused
metadata controls; `.github/workflows/labwired-wasm.yml` config determinism,
required active-game qualification and immutable asset publication; a separately
source-bound `test/fixtures/labwired/samd-native-game/` input packet and its
`scripts/qualify-samd-native-game.mjs` driver. Source/model work lands in the
owned Core/Codal forks first; the same owner carries the qualified package to
Lite's existing adoption claim. No board/compiler/NPM pins or chip-catalog edits.

Require two independent matching engine/config builds, the unchanged complete
legacy suite and numerical bounds, actual source-built native game on the built
WASM, all enabled exact-head producer checks, and independent original admission
before release. The opt-in software profile includes exact Core config sources
and explicitly authored calibration inputs; no inferred physical module, glass,
reference firmware or silicon ACK change. Preserve prior failures, immutable
releases and other owners' lanes. New actual guest inputs must retain source,
compiler, notices and file identities; no private logs or operator data are
published. Engine/config publication does not by itself qualify browser or
installed Lite adoption; those remain mandatory consumer checks.

Producer closeout2026-10-28: matched PR711 merge
`1f92a1aa85e808827a4c28b219bf11a572f07882`,12 enabled checks successful.
Campaign40699886470 passed both builds, determinism,125 suite tests and three
source-built game instances. Independent original audit preceded publication;
release `labwired-wasm-3b655aef-locked` has nine verified asset hashes and API
`immutable: true`. Motion remains explicitly deferred. Continue consumer
acceptance under its existing Lite claim; see the producer handoff for limits.


2026-10-24 literal-PULSE oracle census registration — DONE (source candidate), Codex circuit owner.

## Meter terminal-current authority — claim, 2026-10-25

DONE (source candidate; qualification pending) — Codex circuit/instrument owner. Exact initial base
`0063dc8ee395dd1ff8cad45966bfe536c58d0475`; branch
`claim/meter-current-authority-20261025`. A finite authored LM741 CLI assessment
at the existing consumer pins demonstrates that a connected, unmodelled supply
terminal returns a measured zero. Current master retains the same meter fallback.
Absence of represented current must not be promoted to a qualified zero.

Own only this claim, `src/board.js` current-value validation in `_meterValue`
and existing refusal propagation in `_recordMeterSamples` and
`_acceptedMeterQuadrature` (plus the corresponding meter API comment), new
`test/meter-current-authority.test.mjs`, and new
`spec-updates/meter-current-authority.md`. Refuse missing or nonfinite terminal
current with an explicit error; retain a present finite zero, signed OUT current,
power-off behavior, solve/determinacy checks, and the original observation
window. If a previously valid watch loses authority, latch its failure instead
of averaging an invented zero or aborting unrelated simulation work.

Prove an actual signal-model LM741 unsupported supply port refuses, while real
resistor zero/nonzero readings and input/output currents that are represented
retain their values. Exercise accepted-solve and quadrature missing/nonfinite
snapshots with causal controls; these fault injections are not hardware claims.
Restore the old fallback in an isolated mutation and require the named assertion
to fail. Run affected meter, scope and LM741 suites plus every enabled exact-head
hosted check and affected actual engine qualification before normal matched merge.
Preserve all original failed observations and unchanged numerical bounds.

No solver/device/current stamping, quiescent or bias-current model, scope
acquisition, scheduler, profile, tolerance, budget, CPU, workflow, unrelated test,
package/pin or deployment changes. Do not manufacture chip consumption from a
published typical value. The public source note distinguishes signal-model
behavior from physical LM741 supply/bias fidelity and records the bounded
assessment. Consumer adoption follows the qualified supplier landing, coordinated
with the later CUI instrument work in one purposeful package wave. Merge this
claim before implementation; preserve every other owner's existing section.
Qualification is prepared on a labelled documentation checkpoint before the
source candidate is published, so the final source head has one thorough event.

Implementation base `09c09ee277aefc0b1d98a5ff8c33ee76b9a0d9d0`, branch
`lane/meter-current-authority-20261025`. The bounded implementation refuses
missing/nonfinite represented currents and
latches those causes only in the existing accepted-sample/quadrature observers.
All 68 focused meter, scope and LM741 controls pass without skips. Real
resistor zero/sign and unsupported LM741 rail controls pass; restoring the
old fallback and rejecting genuine zero each fail a named assertion. Hosted
source and affected actual qualification remain pending; this is not a landed
consumer adoption or a physical chip-current model.

Base a2b4ff73; bounded qualification repair for the same owner's PR665.
Its original CI passes the admitted47 pulse comparisons but fails the unchanged
census coverage assertion because spice-pulse-source.test.mjs now consumes the
explicit NGSPICE_LITERAL_ORACLE input without a corresponding census row.
Own only the relevant rows in scripts/oracle-census.mjs, focused row/presence/
identity controls in test/oracle-census.test.mjs, and this claim. Register both
the default ngspice positive-width comparison and the separate source-admitted47
literal-zero comparison honestly. Presence is only presence; the existing
installer/test admission remains responsible for source/version/binary identity.
Require unset/missing/present-path coverage and keep the absent-input census
assertion, frozen debt count and all numerical comparisons unchanged. No gate
exemption, debt addition, general resolver change, binary execution by census,
engine, scheduler, oracle substitution, workflow or unrelated path change.
Merge claim before registration implementation. Preserve all other owners and
normally compose current master into PR665. Require the original census failure
to pass, installer/pulse/scope regressions and every enabled exact-head check.

Claim680 merged normally as ea45d621 before registration implementation.
The system and explicit admitted47 inputs now have separate census identities;
the original positive-width file is also listed under the system oracle.
Unset/missing/present-path controls retain binary-content identity and prove
that selecting the literal input leaves default resolution unchanged. File
presence remains distinct from executable/source/version admission.
The original coverage failure reproduces locally and now passes unchanged.
All 19 census controls and 115 installer/pulse/scope/profile/current/inductor
controls pass without skips. Omitting the new literal row fails by assertion.
Normally composed current master changes no qualified runtime bytes; all eight
original captures retain their actual source identity and match that runtime.
Every enabled repaired-head hosted check remains required before landing.

2026-10-23 voltage scope aperture capture — DONE (source candidate), Codex circuit owner.
Base a2d49e41; additive producer for the same owner's actual sampled-audio work.
A real 90ms saved miniorgan capture at 100kHz has 18 post-startup envelope
pulses but only 5 point-sampled pulses. The qualified solver reports no failure;
uniform point acquisition aliases narrow pulses. Preserve that negative evidence
and the existing point/envelope meanings rather than infer or synthesize notes.

Own only scope registration/reset/update/readout sections in src/board.js,
a pure src/scope-aperture.js helper if needed, corresponding scope option/data
JSDoc in src/types.js, focused scope aperture/current/envelope/reset/refusal
controls, docs/SCOPE-SAMPLING.md and this claim. Add an explicitly requested
voltage capture mode which averages the actual piecewise-linear accepted-solve
waveform across each authored sample aperture, including partial intervals and
multiple crossed buckets. Publish two equal sample slots plus explicit capture/
aperture metadata; preserve actual cadence/epochs/ring ordering and voltage units.
No measurement from rejected solves, failed history or unfilled apertures.

Preserve default envelope and instantaneous point captures byte-for-behavior,
current channels, references/probe loads, scope rate/depth bounds, accuracy
qualification and all model/integration formulas, breakpoints, tolerances, work
budgets, scheduler, CPU, source-family semantics, pins and workflows. Do not
claim a boxcar aperture is an ideal brick-wall anti-alias filter or infer a tone.
CUI audio consumption and canonical adoption need their own claim/qualified pin.
Require independent ramp/constant/impulse-area controls at varied substep/sample
phases, repeated partial buckets/ring wrap/reset, refusal/rejected-step exclusion,
unchanged point/envelope/current controls and actual organ captures. Retain
source qualification and enabled exact-head checks. Merge before implementation.

Claim667 merged normally as baa9da14 before implementation, with matched head,
parents and exact tree verified through the GitHub API when git fetch stalled.
The new average mode integrates accepted piecewise-linear observations, labels
complete apertures by their end and exposes apertureNs. Partial/unobserved area,
nonfinite values and failed histories cannot become plausible samples. Reset
re-seeds from the reset solution, and readout stays acquisition-free.
All 47 focused aperture/point/envelope/current/fractional/reset controls pass
without skips. Endpoint substitution, unobserved-prefix publication and bypassed
failed-solve exclusion each fail by assertion. The initial reset regression
failed until the initial observation was restored. A pre-final actual organ C4
candidate retained 18 aperture pulses versus 18 envelope pulses and only five
point pulses, with a qualified unchanged solver. The completed exact-source eight-key
producer capture preserves every pulse, matches all envelope counts, retains
qualified solver status and verifies release. Its original source identity is
retained; normal main composition and census repair change no runtime bytes. No consumer/audio-hardware or
ideal anti-aliasing claim follows; CUI adoption has its own scope.

2026-10-23 versioned literal-PULSE oracle environment — DONE (source candidate), same circuit owner.
Base b9d12289; follow-up to normally merged literal-PULSE claim #664 and source
candidate #665. Actual CI installs ngspice42 and interprets PW=0 as a default
high hold, while independently measured ngspice47 preserves the literal zero.
Official release47 source VSRC/ISRC loaders admit coefficient PW >= 0; its NEWS
records changed PULSE parameterization in release46. Keep the original failure:
matching one executable is not proof of version-independent SPICE semantics.

Own only a versioned oracle installer/identity record and its focused controls,
the narrow additional ngspice47 install/admission steps in .github/workflows/ci.yml,
the same owner's test/spice-pulse-source.test.mjs oracle selection/identity, and
this claim. Pin official release47 archive by URL plus SHA256
894e649651f1838a14095e5a5439e7d3aa63e87ede14d283173fda4fcdef675f.
Build/install a separate headless binary; preserve the existing ngspice42 binary,
other source-family oracles, workflow triggers/tiers/required checks and budgets.
Use the qualified47 binary only for tests whose explicit contract is the modern
literal-zero PULSE behavior. Positive-width controls must retain their original
42 comparison and independently establish agreement with the admitted47 oracle.
Record actual version, immutable source identity, invocation and compatibility
mode; reject missing/wrong version, altered archive, failed build or bad output.
No engine/parser/MNA changes, no PULSE-to-PWL fixture substitution, numerical
bound change, gate skip, default oracle replacement or unrelated source change.

Merge before implementation. Require installer admission/refusal controls,
actual source-verified headless build, the original pulse cases unchanged in
sample times and error bounds, both swing directions/periods/current signs/KCL,
existing42 positive-width comparisons and full enabled exact-head qualification.
Do not merge #665 or adopt its source while oracle qualification remains red.

Claim #666 merged normally as a2d49e41 before implementation. The installer
verifies the pinned official archive, builds a separate headless single-thread
binary and records source/configuration/platform/binary hashes and version.
Existing prefixes must pass admission; altered bytes, wrong/duplicate versions,
changed identity, failed processes and unknown flags refuse. The CI system
ngspice and PATH stay unchanged. Only literal-PULSE comparisons select the
admitted47; positive-width RC bounds run against both binaries. No authored
measurement time, waveform fixture or error bound changed.
The real admitted47 build and idempotent reuse pass, as does an actual Node
HTTPS download/hash check. The initial Mac build rejected missing OpenMP headers;
the explicit single-thread configuration resolves that build failure. All 50
focused installer/pulse/profile/current/inductor controls pass without skips.
Local positive-width controls compare Homebrew47 and the independent source47
build; CI retains the distribution42 comparison and adds admitted47. The
canonical npm package contains the installer and identity contract. Enabled
exact-head hosted qualification remains required before merge/adoption.

2026-10-23 literal-zero SPICE PULSE correction — DONE (source candidate), Codex circuit owner.
Base236ba67f; isolated follow-up to the downstream independent-oracle audit.
Own only src/source-waveforms.js, focused pulse-source tests and this claim.
The exact seven-authored-value contract admits PW=0, but currently substitutes
a high plateau until the next period and omits the finite falling edge. Actual
ngspice47 with and without personal initialization instead follows the authored
zero plateau and finite fall; the documented seven-value interpolation also
places that fall immediately after TR. Preserve the old source and failed
comparison as evidence, rather than reinterpret the oracle to match the engine.

Remove the literal-zero/default-width confusion only after independent source,
RC and corner controls establish the intended authored waveform. Omitted PW and
zero rise/fall remain refused; every positive-width case must stay unchanged.
Retain exact sample times, current signs, KCL, transient qualification and all
existing work budgets and numerical tolerances. Prove voltage/current-source
consequences, repeated periods and independent ngspice agreement. Mutants that
restore the held plateau or omit the falling corner must red by assertion.
No parser, generic integration, MNA/device model, scheduler, CPU, dependency pin,
CUI/Lite, workflow, corpus or unrelated source edits. A separately claimed CUI
follow-up owns full-precision oracle reads and qualified immutable adoption.
Merge the claim before implementation; require affected and exact-head checks.

Claim #664 merged normally as b9d12289 before implementation. Remove only the
zero-PW high-hold exception and use the same authored corner list for all widths;
duplicate zero-width corners still collapse. Literal zero retains its finite
fall and repeats from V1. Omitted PW and zero rise/fall remain refused.
Four prior-source pulse assertions fail, including the unchanged ngspice current
RC comparison. All 39 focused pulse/transient/KCL/current-contract/inductor
controls pass without skips. Independent ngspice 47 -n voltage samples match
explicit triangle interpolation for both swing directions and two periods;
existing positive-width RC oracle bounds are unchanged. Both restoring the old
hold and omitting the falling corner independently fail by assertion. The
broader six-file run is 44/45: the separate EXP waveform oracle assertion also
fails against the pre-repair source. Retain that inherited failure and its
unchanged bound; do not generalise this qualification to all source families.
Exact-head hosted checks and downstream immutable adoption remain required.

2026-10-21 passive open-terminal current readback — SOURCE CANDIDATE, Codex circuit projects.
Own passive open-terminal stamps and branch-current extraction in src/mna.js,
focused regressions
in test/dangling-terminal.test.mjs and the school fixture current checks.
Base 3f00a6562706cf5454d3442839c240e784d1f6a6.
The resistor readback repair exposed the same missing-net-as-ground error
in diode/LED/buzzer/button/controlled-resistance readers and each leg of a
potentiometer. Also correct diode/LED/zener open-terminal stamps and inactive Newton
participation: unlike the guarded resistor helper, these junction stamps
still treat an absent lead as ground. Readers must match the corrected
physical connectivity. Preserve connected-path signs, partial potentiometer
conduction and genuine ground. Do not hide any separate reactive-state defect discovered by negative
controls; capacitor/inductor history remains outside this envelope. No generic zeroing of
arbitrary multi-terminal devices, no solver/threshold/budget changes and no
workflow/dependency updates. This composes with the same owner's transistor
transient lane, with fresh focused and hosted qualification before landing.
Claims f3f09594/cfc6ae8b/125a6c3e landed before corresponding implementation.
Twenty additional open-terminal controls pass; hosted qualification pending.

2026-10-21 matched SPICE transistor transient audit and repair — SOURCE CANDIDATE, Codex circuit projects.
Base 00fe324f3f03cfb9c92f9ea94a99cbf6ee43bb7d. Own src/mna.js
and the corresponding transient state/step bookkeeping in src/board.js only
for explicit NPN/PNP junction charge and resistance parameter authority,
focused test/bjt-transient-*.test.mjs controls, an isolated school-circuit
SPICE comparison script/fixtures, and this lane record. Compare identical
netlists, models, parameter sets, initial conditions and sample times against
ngspice. Separate default piecewise models from explicit exponential models;
do not tune expected values or solver thresholds to force an oracle pass.
Confirmed silent model omissions must be implemented with current/KCL/charge
and time-step convergence proof, or explicitly refused until supported.
Preserve existing DC/AC and omitted-parameter behavior, integration budgets,
model identity, all CPU/device work and package pins. No broad solver rewrite,
workflow change, lowered gate or invented oscillator is authorized by this claim.
Qualify organ key/no-key startup and amplifier gain/phase/waveform on a stated
matched model; real kit fidelity remains a separate physical measurement.
Claim 3f00a656 landed before implementation. CJE/CJC/TF now contribute
transient charge and terminal current, PNP honors RB/RC, and non-UIC startup
seeds intrinsic state. Zero-time reads defer explicitly until an accepted
step without poisoning scope history. Six primitive plus five matched school
SPICE comparisons pass; organ 255.700 versus 255.663 Hz and amplifier maximum
waveform error 40.9 microvolt. 194 regression checks and eleven healthy matched oracle comparisons pass.
Live Board/ScopePanel audio replay, stop and WAV export pass in Chromium.
Rejected Newton trials refine without poisoning accepted history; genuine
minimum-step failures still refuse measurements. Hosted qualification pending.

2026-10-21 open resistor current readback — SOURCE CANDIDATE, Codex circuit projects.
Owns the resistor branch-current extraction in src/mna.js and focused
regressions in test/dangling-terminal.test.mjs. Base 5cc84a8413bd5a89878c6bb90fc441b860cc34ee.
A resistor with one terminal on no net is correctly omitted from the matrix
but its current readback substitutes ground for the absent terminal and
reports phantom current. Preserve real-ground conductance, signed terminal
currents, and connected circuit solutions. Prove both open orientations,
both-open and actual grounded current, including BoardImpl measurement.
No other device model, solver stamps, CPU, workflow or dependency changes.
Downstream Lite circuit-project adoption owns an exact reviewed supplier pin;
no private engine patch in Lite. Claim f7a38bba landed before implementation. Focused 39/39 checks pass;
four new baseline cases fail before the fix. Hosted qualification pending.

2026-10-19 light_sensor photoresistor module model — CLAIM+CHANGE, VPS Claude (opus).
Branch lane/light-sensor-module-20261019 (circuit-editor lane; owner approved
claim and change in one PR). Owns this row, a new `light_sensor` registry device
in src/devices/sensors.js, its kind listing in src/board.js (getControls,
getPartKinds), src/types.js and the labwired-bridge ANALOG_SOURCE set, and new
test/light-sensor-module.test.mjs. Circuit: LDR vcc→out (the built-in `ldr`
law via controlledResistance, same 0..1 light control) plus fixed rLoad
(default 10 kOhm) out→gnd, so out rises with light. No comparator/DO pin,
spectral or time-constant model; no physical-accuracy claim beyond that divider.

2026-10-11 bounded compiler tool boundary receipts — CLAIM, Codex.
Branch lane/386-tool-boundary-receipts-20261011, exact base
`e1f44e70bd21e4f3b146d0c0e00da141eb045182`. Owns this row and only new
`scripts/i80386-cwsdpmi-0501-boundary-receipts/{tool-boundary.py,tool-boundary-control.py,README.md}`.
Prepare a separate CPU-free receipt unit for the nine held canonical extracted
tool/header roles: bounded ordinary-file identity and hash observations before
probes, after link and on failure. Hold all inherited source, compiler commands,
profiles and defaults unchanged. Remote claim precedes source edits. Pure
manufactured filesystem/metadata controls only; unconnected to compiler,
runtime or guest execution. Boundary observations do not prove continuous
identity, process identity or source-to-binary correspondence. No workflow,
actual label, integration, default adoption or merge is included in this claim.

2026-10-16 A10 interrupt-chain engine follow-up — DONE (producer), Codex.
Branch lane/a10-uarte-irq-engine-20261015. Core
[PR247](https://github.com/CrispStrobe/labwired-core/pull/247) is merged,
retaining qualified engine source `de14721e4ae1d34a428f91d232e4520d50f1ceba`.
It snapshots the STARTTX buffer and separates ENDTX from an unsolicited
TXSTOPPED event, with bounded local PPI/DPPI stop routing. Preserve the first
published engine, its 123-test qualification and the original consumer failures.

Producer [PR629](https://github.com/CrispStrobe/bw-board/pull/629) is merged
at `a72acc06ac07fcbeb0c4760d0c3a41a7aa6ee8dd`, with reviewed parent
`2506dd468772ffec6b0ce55314fc8b3c4270b862`. Its 13 enabled final-head checks
passed, including all five fresh engine jobs; four conditional checks had
declared skips. Both landed parents and the tree matched the reviewed merge.

Distinct engine run
[38855838615](https://github.com/CrispStrobe/bw-board/actions/runs/38855838615)
passed two independent matching builds, determinism and all 125 release tests
with zero failures or skips. The exact 19-byte stack-reuse and 17-byte IRQ-chain
streams passed, including zero unsolicited stops and one final explicit stop.
All four executable files match between builds, and the five published
`labwired-wasm-de14721e` assets match the original qualified build bytes.
No existing successful campaign was rerun or relabelled for changed source.

The canonical catalog matches all 18 source chip descriptors and eight boards.
Seventeen chip payloads and all board manifests are unchanged; the inherited
STM32F103 descriptor uses its qualified C8 64 KiB flash and clock gates.
Preserve the separate F0 profile work. The IRQ fixture remains independently
bound to its reviewed source/linker bytes. No engine or guest ran locally;
no adapter API, package dependency, workflow, benchmark or threshold changed.

Lite [PR988](https://github.com/CrispStrobe/brickwright/pull/988) merged
as `3753d3b4`, adopting the new release after all 12 enabled final-head checks
passed (two declared conditional skips). Real compiled V2 JSON/text CLI proofs
passed greeting/counter and matrix/fault/time bounds; a fresh browser V2 ELF
reached Running and printed its complete unique Debug-console greeting.
A10 is complete across core, rebuilt engine and consumer. The original failures
remain retained; no hardware or broader physical accuracy claim is added.

2026-10-15 labwired F030 clock tree (RCC/FLASH on the heavy tier) — CLAIM, VPS Claude (opus).
Branch lane/labwired-f030-clock-20261015, base 3e9429f2. Root cause: the labwired-tier F030
chip description maps RCC as a zero-reading `pythonperipheral` stub and has no FLASH controller,
so generated `bw_clock_init` (FLASH_ACR = 0x11, PLL ×12 from HSI/2, wait PLLRDY, SW = PLL, wait
SWS) faults on the unmapped FLASH_ACR store and could never see PLLRDY. Owns this row plus the
`rcc` entry and a new `flash_ctrl` entry in STM32F0_CHIP_YAML (src/labwired-chips.js) and its
byte-equal copy test/fixtures/labwired/stm32f0-chip.yaml, and a new focused real-engine test
test/labwired-f0-clock.test.mjs (PLL bring-up then a PA0 toggle, assembled guest). FLASH uses
the engine's `flash` model, `stm32f1` profile (RM0360 §3.5 FLASH map = RM0008: ACR LATENCY,
PRFTBE → PRFTBS). RCC uses the engine's `rcc` model: `stm32f0` profile (labwired-core PR) once
the engine PIN carries it; until then `stm32f1`, whose CR/CFGR/CIR/RSTR/BDCR/CSR map and
ready/SWS gating are RM0360-identical but whose ENR masks drop F0 IOPxEN read-back and which has
no CR2/CFGR3 — stated in the yaml, not hidden. No adapter, GPIO, UART, timer, PIN or workflow
change; existing labwired suites unchanged; G0 has no labwired path here.

2026-10-15 A10 retained-engine qualification and STM32 guest setup — DONE, Codex.
Branch lane/a10-uarte-engine-adoption-20261015. Original engine campaign
38761081841 produced identical independent builds and passed the new UARTE
stack-reuse guest, but its full suite failed two STM32 round-trip cases.
Those guests enter main without clearing BSS and omit UART pin, baud and
transmitter setup required by the current light-tier model. Preserve the
failed campaign and every assertion; that failed campaign published no release.
Envelope: this row; test/labwired-roundtrip.test.mjs firmware/startup/linker
setup only; .github/workflows/labwired-wasm.yml an explicit retained-build
qualification mode; scripts/admit-labwired-retained-build.mjs and focused
admission controls; test/fixtures/labwired/uarte-stack/retained-build.json
public source, run, artifact and hash identities. Reuse the original pair
without rebuilding or changing its executable bytes. Admit exact original
metadata and hashes before hosted qualification; require the unchanged full
suite and enabled final-head checks before canonical publication/integration.
Keep the STM32 fidelity lane's fixed-clock option, CPU/peripheral behavior,
RAM reset policy and unrelated owners intact. No threshold relaxation,
source-pin substitution, repeat original dispatch or local engine/guest run.
Prepared correction: all four freestanding guests now enter a BSS-clearing
reset routine; serial guests configure PA9 AF1, BRR, UE/TE and wait for TXE.
All board drivers and runtime assertions remain byte-identical. Ten admission
controls, original metadata/file controls, guest compilation/vector checks and
workflow lint pass. Fresh hosted qualification `38777730874` passed all
123 tests without skips, including the stack-reuse guest and both corrected
STM32 cases. Independent readers checked original-byte lineage, deterministic
payload equality and published asset digests. The original 121-pass/two-failure
campaign is retained and is never relabelled successful.

2026-10-15 A10 nRF52 UARTE engine adoption — DONE (producer), Codex.
Branch lane/a10-uarte-engine-adoption-20261015, base 54efdfc4.
Successor to the published labwired-wasm-d523df44 engine: after the owning
LabWired source fix qualifies and lands, build that exact source once through
the existing two-build deterministic release workflow and explicitly advance
the producer PIN. Preserve the previous release and all prior radio evidence.
Envelope: this ledger; scripts/build-labwired-wasm.mjs PIN only;
new test/labwired-uarte-stack.test.mjs and original MIT guest fixtures under
test/fixtures/labwired/uarte-stack/; the real-engine suite list and count floor
in .github/workflows/labwired-wasm.yml; catalog regeneration only if the exact
qualified source changes its inputs. No adapter, CPU, GPIO, circuit or solver
implementation, dependency shortcut, optional motion dispatch or repeated
successful original. Require exact serial bytes from the compiled stack-reuse
guest against the actual release engine, unchanged existing engine tests,
independent BUILD-INFO/source/hash admission and enabled final-head checks.
The core source and compiled native guest remain separately qualified; engine
publication alone does not qualify the Lite consumer or physical timing.
Qualified source: core [PR244](https://github.com/CrispStrobe/labwired-core/pull/244)
landed as `6a769a59694ec8920de559f9e3fffa2f5375ac6b` after all 27 enabled
checks passed, including feature-off and scheduler stack-reuse guests. The
producer PIN and canonical catalog identity select that source; offered
chip/board descriptor payloads are unchanged. The separately compiled release
fixture passed its exact 19-byte UART and terminal/counter assertions.

[PR621](https://github.com/CrispStrobe/bw-board/pull/621) merged as
`f00f8ff51e705e3524bee38d3c6d8f077a870be1` after all 12 enabled final-head
checks passed; eight event/optional checks were explicitly skipped. The actual
tree and parents matched the reviewed merge prediction. Published
release [`labwired-wasm-6a769a59`](https://github.com/CrispStrobe/bw-board/releases/tag/labwired-wasm-6a769a59)
uses the original two independent build payloads, with the 123-pass retained
qualification above. Original build/test failures, release lineage and prior
radio evidence remain preserved. No threshold, capture or ACK date changed.

[Lite PR988](https://github.com/CrispStrobe/brickwright/pull/988) adopts
only the engine pin and serial consumer behavior; its actual CLI/browser
qualification remains pending. Producer completion does not qualify that
consumer or physical timing.

External licensed-guest notes and historical context are retained in the [private documentation archive](https://github.com/CrispStrobe/brickwright-firmware-private/tree/master/public-documentation-archive/2026-10-04). Public examples and instructions use freely licensed or freeware software.

2026-10-15 stm32 F0/G0 silicon fidelity — CLAIM, VPS Claude (opus).
Branch lane/stm32-fidelity-20261015, base 0f6f6b1f; worktree [local path omitted].
Owns this row plus: src/stm32f0-board.js, src/stm32-adapter.js, src/cortex-m0-machine.js,
a minimal G0 temperature-sensor hook in src/chip-temperature.js, the per-instruction cycle cost
in src/rp2040js-debug.js (read the adapter clock each step, since SYSCLK can change), the STM32
branches of src/debug-target-factory.js, the test firmwares/assertions that drive the STM32 light
tier (test/stm32*.test.mjs, cortex-m0-machine, adapter-contract, chip-temperature, and the
labwired parity suites' explicit fixed-clock option) and new focused fidelity tests. G0 gets its own memory map (IOPORT GPIO
at 0x50000000, RM0444 2.2), an RCC clock tree (HSI reset clock, PLL config/switch, ready bits)
that drives the instruction rate and UART/timer time base, G0 TIM14EN only in APBENR2, G0 ADC
ADVREGEN delay and channel-12 sensor, USART TX only with AF pin + baud set and timed by BRR, PWM
only on an AF pin, and non-zero deterministic RAM at reset. F0 map unchanged. Existing tests that
encode the lenient model (fast clock without PLL setup, F0 offsets on G0) are migrated to correct
register programming, never weakened.

2026-10-15 stm32g0 RCC_APBENR2 (offset 0x40) — CLAIM, VPS Claude (opus).
Branch fix/g0-rcc-apbenr2-20261015, exact base 4023f77f; worktree [local path omitted].
Owns this row plus: the Stm32Rcc class in src/stm32f0-board.js (APBENR2 read/write at 0x40;
usart1Enabled/adcEnabled/tim14Enabled also accept the RM0444 G0 bits 14/20/15) and a new
focused test test/stm32g0-rcc-apbenr2.test.mjs (direct register pokes, no compiler).
F0 gating behaviour and the noteGated ledger unchanged; no other peripheral change.

2026-10-14 stm32g0 target kind, adapter and board contract — DONE (merged PR #584, 1a88622a8).

2026-10-15 stm32 comprehensive unit and live tests — CLAIM, VPS Claude.
Branch lane/arm-stm32-tests-20261015, exact base 450f2f9b3; worktree [local path omitted].
Owns this row plus: test/stm32g0-board.test.mjs and test/stm32-adapter.test.mjs.
Expands unit and live firmware tests for STM32G030 (Cortex-M0+ 64 MHz, Boundary-A adapter,
honesty ledgers, RCC clock gating, GPIOv2 mechanics, TIM3 PWM and prescalers, ADC conversion,
recursive stack depth in SRAM, and USART1 bidirectional communication).

2026-10-14 esp8266 factory kind + debug target — CLAIM, VPS Claude (opus).
Branch lane/esp8266-factory-20261014, exact base c847c0470cfaf4ad3c781ce7a83a35b939497533; worktree [local path omitted].
Owns this row plus: the `esp8266` entry in src/target-kinds.js and
src/devices/board-kinds.js (GPIO 0-5 and 12-15 as the existing adapter exposes
them, plus serial), its branch in src/debug-target-factory.js that lazily loads
the pinned esp8266js fork through the existing loadEsp8266js and boots a flash
image (base64 or bytes, 0xE9 header) with the existing createEsp8266jsAdapter,
and tests: a factory test booting the existing blink/button fixtures (blink
toggles GPIO2 as time advances; button reacts to input), plus added entries in
the board-kinds and factory/dependency census tests. Census tests are updated
only by adding entries, never by weakening. No change to the adapter's
behaviour beyond what the factory needs, no new dependency or pin bump, no
other engine, CPU core, labwired or x86 change.

2026-10-14 CI tiers (fast / thorough / docs-only) — CLAIM, VPS Claude (opus), by owner decision of 2026-10-14 ("make the normal CI faster, reserve more thorough CI").
Branch lane/ci-tiers-20261014, stacked on feat/ci-once-per-commit-20261014 (PR #567, must land first); claim base f5d8473c2e037bfd4f18ff7ed1b3a99a6f39c4b1.
Owns this row; the `on:`, `concurrency:` and job-level `if:` lines of .github/workflows/ci.yml,
harris-native.yml and x86-xv6.yml; a new .github/workflows/ci-tier-gate.yml (one PR job
"full CI requested"); the repository label `ci:full`; the trigger assertion in
test/harris-native-ci-workflow.test.mjs; and the `ciCadence` values in
scripts/oracle-census.mjs for inputs whose ci.yml job moves to the thorough tier (that
value is derived from the job's event gate by test/oracle-census.test.mjs).
FAST: ci.yml `test` on every push of every branch. THOROUGH: ci.yml vectors, corpus,
vectors186, harris-native qualify and x86-xv6 — on push to master, schedule,
workflow_dispatch and on a pull request labelled ci:full; vectors-full keeps its
nightly/on-demand cadence plus ci:full PRs (not master pushes). The census `ci:` texts
of the moved inputs are corrected to that cadence. DOCS-ONLY (LANES.md, docs/,
spec-updates/, *.md): those workflows are path-ignored; only the gate runs. The gate passes
a docs-only PR or one labelled ci:full and fails otherwise, so a code PR cannot show all
checks green without the thorough tier on its head. Concurrency per workflow, event and
ref; superseded runs cancelled except on master. No job step, version, pinned action,
threshold or receipt changes; lane-branch and path-scoped workflows untouched.

2026-10-14 current paged-PF static source inventory — DONE (finite hosted qualification), Codex x86.
Branch lane/386-historical-materializer-20261013; refreshed main base
`d71c4f19119c7f054a49ed5df8b355b1106f1628`.
Own a narrow correction to `scripts/bochs-cpu3-native-paged-pagefault/build-controls.mjs`, `test/i80386-paged-pagefault-build-source.test.mjs`, and an explicit versioned `scripts/bochs-cpu3-native-paged-pagefault/current-source-inventory.json` declaration if required, plus this registry entry and the historical-context task guide. No native builder, production admission/loader, CPU, guest, binary, raw receipt or original pin changes are included.

The current static source closure now reaches `scripts/i80386-historical-source-contexts/bridge.mjs` through current source-test imports. Authenticate the original 243-path census using the unchanged public driver-build binding and its exact compiled source commit, then require a separately versioned current 244-path set equal to those paths plus only that named bridge. Every current row must join current Git and live bytes. This is current metadata-control coverage, not substitution of old test execution or qualification of the current CPU by an old oracle.

Acceptance: independently authenticate the original compiled path/hash map and public Git objects; preserve original 243 native proof/pins unchanged; prove the current path-set equality and the bridge's exact admitted digest; reject missing, duplicate, extra, foreign and wrong-bridge rows with authored controls; retain all six nested PF controls and current harness assertions. Require affected exact-head hosted CI and the existing xv6 build/guest acceptance steps to pass. No blind numeric count update, hidden path exclusion, skipped test or new performance/native result is authorized. The matched claim merged before implementation. Run 38524496473 passed the exact current inventory controls and affected xv6 scenarios; merge 85182a296c6056ee6dba301767103c9818274ec5 followed all 12 enabled checks and two declared optional skips. Original failed runs 38517413953 and 38517414012 remain preserved.

2026-10-14 precision accepted-step meter quadrature — DONE qualified, Codex bwcx.
Branch lane/adp7118-meter-quadrature-20261014, exact basec1f6adba33be83a8a98aa80c2826e274d1b2d378.
Seven paths only: this ledger, src/board.js (precision meter accepted-step
descriptors/read integration only), src/meter-quadrature.js,
test/meter-quadrature.test.mjs, scripts/qualify-adp7118-instruments.mjs,
test/adp7118-native-instruments.test.mjs, spec-updates/adp7118-native-instruments.md.
Continues the held28bb88ef diagnostic: all6 waveforms complete and pass, but
linear/ideal-supply voltage mean errs1.438662 uV against fixed1 uV gate.
Existing accepted midpoint/end solves are accurate; linear meter quadrature
introduces an independent integration error. Precision-only quadratic
segments use those actual accepted points, support clipped windows and retain
left/right discontinuity values. No rejected/trial/future acquisition credit,
extra solves, changed numerical accuracy/work gates or hidden warm-up.
Legacy profiles and analytic-source integral path remain unchanged. Same6
case denominator/reference/bounds/whole budget; no unchanged failure rerun.
Pure polynomial/clipping/refusal controls locally; actual six-case mean/current
and existing meter/model regressions hosted. Completed wrong-capacitance and
quadrature-omission mutations required. No power/MNA kernel/device/default,
scope sampling, other workflow, package pin, GUI or deployment edits.
Canonical claim0dffd596 preceded implementation. Precision accepted-pair
quadratic descriptors and clipped integration implemented without new solves
or state updates; seven pure controls pass, including actual recorder method
with mocked maps, legacy/failed-history refusals and midpoint-omission mutant.
Source stays unqualified until all6 actual captures, completed capacitance/
quadrature-omission mutants and affected meter/model regressions pass hosted.
Exact36fa345b actual6-case/2-mutant raw audit passes, but CI38515595322 is
red (8600 pass/4 RLC mean-refusal regressions/302 skips). Harris green does
not rescue. Forward guard preserves the actual earlier start timestamp over
the existing <=1 fs integrator completion gap; larger/future gaps still fail.
No clock/tolerance/stop-rule/work change. Seven pure controls including actual
recorder gap/unknown-gap/future adversaries pass; fresh qualification required.
Exact sourcef7212733 qualifies in CI38526574704: 8604 pass/0 fail/302
documented skips; all four existing RLC regressions pass. Harris38526574700
and xv638526574737 pass; every enabled exact-head check succeeds, with only
the declared optional vectors-full skipped. Independent raw-log audit accepts
all6 cases (3600 scalar readings/18 means), simultaneous KCL and both completed
negative controls. Maximum voltage mean error34.772398 nV, output/input current
means68.993334/69.034496 nA; waveform/work receipts unchanged from baseline.
No physical/device-default/GUI/package/deployment qualification. This durable
failure/repair closeout changes documentation only; tested executable bytes
remain identical to f7212733.

2026-10-13 ADP7118 native instrument current startup — CLOSED failed diagnostic, Codex bwcx.
Branch lane/adp7118-native-instruments-20261013, exact basefe7e515961e4ab0398ce39ad76aaf272517434ec.
Four evidence paths only: this ledger, scripts/qualify-adp7118-instruments.mjs,
test/adp7118-native-instruments.test.mjs and spec-updates/adp7118-native-instruments.md.
Six explicit RC cases (linear, temporary inrush limit, sustained overload,
each with ideal/4-ohm VIN supply) for existing current-limited-envelope mode.
Independent continuous piecewise RC/current and IQ integrals; no sampled
engine output or device state as oracle input. Native200 samples at6 us on
VOUT, package output-current and source input-current channels, currentClock
simulation; watched means15 us..1.2 ms.80 provisional observer callbacks at
15 us leave room for existing10 us device wakes under one whole20000/60001/200
work budget. Warm-up included, actual integration charges retained; refusal
cannot count as completion. Fixed0.5 uV/10 uA/11 uA waveform and1 uV/1 uA
mean bounds; output-current bound follows the voltage bound/.05 ohm and
input-current includes the stated IQ slope. Completed wrong-capacitance
electrical mutation required; pure reference/refusal/mutation controls locally,
actual engine and existing regressions hosted. Preserve all six reports on red.
No power/Board/MNA/profile/default model, GUI, pin, workflow, deployment or
physical ADP7118 qualification change; any required repair needs a fresh claim.
Canonical claim7c0c304a preceded implementation. Three pure controls pass:
independent25 ns quadrature checks of voltage/output/input means, exact region
anchors and ideal/resistive supply identity; malformed/sparse grid/observer/
clock/work/current refusals; executable changed-IQ and omitted-last-current
mutants. Actual published observations must satisfy simultaneous port/load/
supply KCL and IQ/drop checks. Engine test excluded locally by name; hosted
six-case completion and completed capacitance mutation remain landing gates.
No actual native current-waveform agreement or main landing claimed yet.
Exact28bb88ef CI38468813289 fails one mean (8553 pass/1 fail/302 skips),
Harris38468813412 green. All6 captures/point checks/current means complete;
linear-r0 voltage mean1.438662 uV misses fixed1 uV. All6 actualadvances156,
maximum2072 attempts/6212 solves. Capacitance mutant not reached. Preserved
failed diagnostic, not merged success; repair continues in the claim above.

2026-10-13 LM741 solver-native linear pole — DONE, Codex bwcx.
Branch lane/lm741-linear-pole-20261013, exact basec5078499ebcde97ce615689667244b37c76eb22f.
Eight paths only: this ledger, src/board.js (LM741 solver-view expansion),
src/devices/analog-amps.js (shared nominal card and explicit-mode admission),
src/lm741-linear-pole.js, test/lm741-linear-pole.test.mjs,
scripts/qualify-lm741-step-phase.mjs, test/lm741-step-phase.test.mjs and
spec-updates/lm741-step-phase.md. Continues the failed evidence-only diagnostic;
no duplicate owner or adoption of a failed gate. Opt-in transientModel=linear-pole
uses a hidden MNA capacitor/controlled-source pole, not scheduled device wakes.
First envelope: declared fixed supplies checked against actual solved rails,
explicit zero offset, connected package signal/supply leads, open trim/NC,
linear common-mode/output/slew domain; unsupported parameters/domains refuse
by name rather than clipping or inventing dynamics. Legacy mode unchanged.
Same six sign/phase fixtures, independent continuous reference, dense scopes/
means and whole20000/60001/200 budget, completed amplitude mutant required.
Pure expansion/admission controls locally; actual engine/legacy regression
and mutated dynamics hosted. Preserve c637/bb0200 failures and actual work.
No MNA kernel, other op-amp kinds, waveform/source primitives, workflow, pins,
GUI, default behavior or deployment change. Landing requires exact affected
hosted qualification; no physical LM741 or nonlinear qualification claim.
Canonical claimd725cbc1 landed before implementation. Explicit linear pole,
topology/physical-solution refusals and package output-current mapping are
implemented. Six pure controls pass, including real wrong-pole/removed-slew
mutations, unchanged legacy initialization and absent-mode solver-view identity.
The two actual engine tests were deliberately excluded locally and must run
hosted with existing LM741/other op-amp regressions. Six-case reference/grid/
bounds/work authority unchanged; no waveform success or main landing yet.
Sourcea5aa2b5f qualifies in CI38457137645 (8550 pass/0 fail/302 unchanged
skips, all enabled jobs green) and Harris38457137856. Independent raw audit
accepts six cases,2400 scalar readings/12 means/1200 provisional records:
point maximum3.781350 nV/.378135 pA; all captures complete with200 charged
advances, maximum741 attempts/2217 solves. Actual amplitude mutant completes
and disagrees. No legacy-default/nonlinear/physical/GUI/adoption claim.
Documentation-only closeout preserves the exact tested executable bytes.

2026-10-13 LM741 step-phase waveform audit — DONE diagnostic candidate, Codex bwcx.
Branch lane/lm741-step-phase-20261013, exact base73130a1e.
Four evidence paths: this ledger, scripts/qualify-lm741-step-phase.mjs,
test/lm741-step-phase.test.mjs and spec-updates/lm741-step-phase.md.
Six small-signal follower experiments, positive/negative10 mV and three
input-event phases, dense voltage/current samples and watched means.
Independent continuous finite-gain/one-pole reference includes output/input
resistance and load; no controller beta/ticks or engine traces as oracle inputs.
Explicit reference-model boundary, fixed100 µV/10 nA agreement and single
whole20000/60001/200 budget including warm-up. Local pure math/control tests;
actual engine observations hosted. Preserve mismatches as failed diagnostics,
not qualification or permission to weaken bounds. No production/model/pin/
GUI/workflow/deployment edits. Any required model repair needs a separately
published scope expansion after the actual waveform failure is diagnosed.
Canonical claim22a8fea0 preceded implementation. Six-case runner and analytic
ramp/mean reference implemented; three local pure controls and genuine
wrong-pole/final-observation mutations pass, including sparse-sample refusal
and independent quadrature of analytic means. This is an unqualified
diagnostic, not a source/model fix or permission to land a failing gate.
Hosted c6373251 numericalCI38443238986 failed: two aligned cases completed
but differ8.302436 mV; four offset-phase cases refuse at19.4 µs/193 callbacks
after200 actual integration advances. Attempts/solves remain bounded. Actual
amplitude mutant not reached. Independent piecewise-reference audit confirms
the completed cases' mismatch. Forward evidence adds provisional actual input,
output/current and controller drive/update/wake records to existing callbacks,
retaining partial failed captures. Same four paths; no source/model, reference,
limit, grid or accounting change. Fresh diagnostic qualification, no unchanged
rerun, production repair, waveform success or landing authorized by this head.
Forward observer review removes getter-triggered solves: direct published
maps with null/missing/convergence/dirty markers only. No observer-created
solution or invented zero. Supersede7a155197 before actual diagnostic use.
Actualbb0200f2 CI38448865246 remains red; Harris38448865183 green cannot
rescue waveform qualification. Independent1,172-observation audit finds no
input deviations or completed scope/published-output discrepancy. Drive holds
zero until input+300 ns; at that update the published solution still uses the
old drive, with the new output visible at the following observation. Offset
wakes split capture intervals and preserve the actual200-advance refusal.
Work/zero-phase waveform receipts match the initial diagnostic. No tolerance,
accounting, default/source fix or landing change; continuous solver-native
pole adaptation is only a proposed separately claimed repair.

2026-10-13 transistor instrument qualification — DONE, Codex bwcx.
Branch lane/transistor-instruments-20261013, exact base5f4dc246.
Five evidence paths: this ledger, scripts/qualify-transistor-instruments.mjs,
test/transistor-instrument-oracle.test.mjs, scripts/oracle-census.mjs and
spec-updates/transistor-instrument-qualification.md. Four independently
authored NPN collector circuits; explicit exponential IS/BF/BR/N card with
zero junction/storage parameters, matched thermal constants and cold load
capacitor. Measure200 voltage/current observations and two watched means;
independent0.5/0.25 ns SPICE refinements, fixed10 µV/100 nA reference and
100 µV/1 µA agreement bounds, one whole20000/60001/200 capture budget.
Preserve case denominator and refusals; actual resistor mutation must complete
and disagree. Pure controls locally, actual engine/SPICE qualification hosted.
No production/model/default/GUI/pin/workflow/deployment edits, vendor-device
or physical switching-time claim. Op-amp/regulator batches remain subsequent.
Canonical claim0d306c5c preceded implementation. Four pure controls pass:
immutable explicit-card fixtures, work/grid/card/reference/mean refusals,
executable polarity/final-point mutants, and unavailable-provider CLI preserving
all four cases with no engine acquisition. No actual transistor waveform run
yet. Exact-head hosted four-case comparison and completed wrong-resistor
control remain the landing gate; no numerical success is inferred from mocks.
Sourcee848e18f qualifies in CI38430984626 (8541 pass/0 fail/302 documented
skips, every enabled job green) and Harris38430984662. Four actual cases,
1600 scalar observations and8 means pass. Independent raw-bracket/deck/card/
work audit: maximum point4.679718 µV/46.797176 nA, reported mean0.387760 µV/
1.087597 nA; Ohm's law independently holds for points and means within10 pA.
The actual base-resistor mutant completes and disagrees26.974599 mV.
Documentation-only closeout preserves every tested executable byte.

2026-10-14 CI once per commit — CLAIM, VPS Claude (opus), by owner decision of 2026-10-14 ("ci once is sufficient").
Branch lane/ci-once-per-commit-20261014, exact base f99007eec9073d5754f884d3e6f35202f388d985.
Owns this row and the trigger blocks (only the `on:` sections) of
.github/workflows/ci.yml, harris-native.yml and x86-xv6.yml, which run on both
push and pull_request so that every pushed commit of a branch with an open PR
is built twice, and the one trigger assertion in
test/harris-native-ci-workflow.test.mjs that requires pull_request. The push
trigger stays (on every branch, as ci.yml explains); the pull_request trigger
goes, so each commit is built once and its checks still show on the PR. No
job, step, threshold or other workflow changes.

2026-10-14 ESP8266 simulator kind (blob-free firmware) — CLAIM, VPS Claude (opus).
Branch lane/esp8266-adapter-20261014, exact base c9cdee6c8b684e67c66bf61ab618c91279f52235.
Owns this row plus: a new dependency on our fork CrispStrobe/esp8266js
(MIT, pinned by commit, as avr8js is), src/esp8266js-adapter.js (boundary-A
adapter: attachBoard, boot a flash image without the ROM, advanceNs/timeNs,
serial both ways, pins both ways), its kind entry in src/target-kinds.js and
branch in src/debug-target-factory.js, a board kind for a NodeMCU-style board
if the factory needs one, test/esp8266js-*.test.mjs, and a small fixture
directory test/fixtures/esp8266/ holding images built from the fork's own
blob-free firmware (sources and hashes named in its README). Only firmware
that contains no Espressif SDK code is run or committed (the SDK's licence
limits it to the chip itself). No change to other engines, the CPU cores,
labwired, x86 provisioning or consumer pins; a debug target (breakpoints,
memory) is a later, separate claim.

2026-10-13 shared LAN world for the emulated machines — CLAIM, VPS Claude (opus).
Branch lane/shared-lan-world-20261013, exact base 22a8fea07273e9ad8aa3011c0d57cb6dc7445854.
Owns this row plus a new directory src/net/ and its tests test/net-*.test.mjs:
(1) a LAN medium that is a drop-in for the NE2000's link (send(frame, from) /
deliver(frame)), so 8086 machines, and later other backends' network devices,
share one wire with host-side nodes; (2) a host-side IPv4 node written from
the RFCs (ARP 826, IPv4 791, ICMP echo 792, UDP 768, DHCP server 2131, DNS
1035; TCP 793 and an HTTP endpoint as a later step) that tests and
applications use to be "the network" a guest talks to; (3) package exports
for the new files and census entries they require; (4) by owner decision of
2026-10-13, a bridge to a real network as an explicit user setting: an
egress policy (off by default; loopback, multicast and broadcast always
refused; private, link-local and carrier-NAT ranges refused unless separately
allowed; a plain-language list of what switching it on means) and a gateway
node that applies it. bw-board opens no connection itself: the transports
(fetch, a relay, native sockets) are handed in by the embedding application,
outbound only, and every decision is reported to it. The NE2000's own links
stay offline. No change to src/ne2000.js, the CPU
cores, labwired, x86 provisioning or consumer pins. v86 stays oracle-only:
its network code is not read. No radio, timing or loss model, and the nRF
radio air stays a separate medium.

2026-10-13 Calliope mini 1.x on the labwired tier — CLAIM, VPS Claude (opus).
Branch lane/labwired-calliope-mini-v1-20261013, exact base 9c834916331f04eb0325679b137801f963b274d8.
Owns this row plus: the labwired-wasm PIN in scripts/build-labwired-wasm.mjs
(ae91f9ad -> labwired-core d523df44, the first commit carrying
configs/systems/calliope-mini-v1.yaml), a hosted labwired-wasm release at that
ref, the `calliope-mini-v1: s110` entry in scripts/gen-labwired-catalog.mjs,
the regenerated src/labwired-catalog.js, a new real-engine test
test/labwired-radio-pair.test.mjs with its fixture directory
test/fixtures/labwired/radio-pair/ (a micro:bit V1 sender and a Calliope
receiver on one shared air), its suite-list and count-floor line in
.github/workflows/labwired-wasm.yml, and census entries those additions
require. The test observes GPIO edges on the motor driver lines only: no motor,
radio-accuracy, timing, RTx or hardware claim. No adapter, CPU, x86 or
consumer-pin change; tests whose expectations move with the engine are
reported, not relaxed.

2026-10-13 labwired shared radio air — CLAIM, VPS Claude (opus).
Branch feat/labwired-shared-air-20261013, exact base b7f9a973b244fed8401dc9e4d079085d1a719e58.
Owns this row plus the `labAir` option only: src/labwired-adapter.js (option,
attach after the S110 SoftDevice on every build), the one pass-through line in
src/debug-target-factory.js, and a new describe block in
test/labwired-firmware-only.test.mjs. Host tests with a stand-in engine only;
no engine pin, catalog, wasm release, workflow, CPU, x86 or consumer-pin change,
and no radio-accuracy or timing claim. A Calliope mini board entry needs a
labwired-core system manifest first and is a separate claim.

2026-10-13 full-profile source-position preparation — CLAIM, Codex x86.
Branch lane/386-full-tree-source-position-20261013, exact base e77f34bdf2a9bcac6636b0aeb7d0320f83ff47ff.
Owns this row, scripts/i80386-full-tree-profile-source/ and
.github/workflows/i80386-full-tree-profile-source.yml only. Bounded closed
external descriptor/table and separately versioned before/after source positions;
all fourteen inherited source rows plus explicit new profile kinds; exact advertised
workflow identity, no self-row table hash cycle, finite Git/live byte joins and
first-error cleanup. Independent reader and manufactured controls, including a separate fixed Git
plumbing adapter tested only on owned temporary repositories. The adapter stays
unconnected; its clean scope is the index plus explicit admitted files. External
seal stays unset and the gate production Git interface refuses; no actual input acquisition,
product/compiler/guest execution, source ownership/lease or RTx qualification.
Future Git adapter integration, complete transitive graph/supervisor/event/job admission and
actual hosted execution remain separate. No consumer pins or unrelated lanes.

2026-10-13 transient qualification matrix — DONE, Codex bwcx.
Branch lane/transient-matrix-prepare-20261013, exact base4c5fe57c.
Five evidence paths: LANES.md, scripts/qualify-transient-matrix.mjs,
test/transient-matrix.test.mjs, scripts/oracle-census.mjs and
spec-updates/transient-matrix.md. Prepare the first twelve independently authored
RC/RLC/diode transient cases,200 voltage/current samples and two meter means per
case, using two raw SPICE refinements and predeclared bounds. Explicit zero IC,
matched thermal constants/model cards, sign/load/time and single whole-capture
work authority; retain unavailable/refused cases and numerical mismatches.
First batch is not all-family/physical/corpus qualification. Opamp, regulator
and transistor families remain subsequent batches, with actual model-domain
review before choosing independent references. No production/model/pin/workflow
edits or local engine/oracle execution. LOCAL preparation only until current
scope lane's final forward head qualifies and lands; no qualification dispatch or matrix
landing before that prerequisite. Other target/source lanes excluded.
Historical preparation checkpoints: Canonical25b6763d preceded preparation. Twelve cases implemented; three
pure controls pass, including invalid CLI/model/refinement/grid/work/mean
adversaries and isolated real final-point/polarity comparator mutants. No
numerical execution or branch push performed; engine integration/qualification
is deliberately held behind the current-scope prerequisite. Remaining families
and later roadmap stages are explicit in spec-updates/transient-matrix.md.
Integrated combined current/motor candidate0f57d034 locally; every production
and workflow byte remains identical to that candidate. Both current and matrix
oracle census gates are preserved. Three pure controls remain green. Numerical
qualification still held until the current-scope combined head lands.
Prerequisite now landedc31c7402 with combinedCI8521/0/302 andHarris green.
Matrix contains its exact engine/workflow bytes. Release first hosted numerical
qualification now; three pure controls and two comparator mutants pass locally,
while twelve actual cases, physical-resistor mutant and unavailable-provider
CLI test remain hosted requirements. No matrix agreement has been claimed yet.
First CI38391653313 atf3065261 failed RLC-3 reference refinement (12.124181 µV
versus fixed10 µV), before its engine acquisition; eleven other cases agreed.
Forward evidence repair halves both SPICE steps to0.5/0.25 ns uniformly,
preserving all circuit/model/work/bounds. Three pure controls pass; fresh
hosted qualification required, no unchanged rerun or landing.
Replacement03503ed0 qualified all twelve cases in CI38397645192
(8526 pass/0 fail/302 documented skips) and Harris38397645169.
Independent raw-bracket audit: maximum point14.929572 µV/14.343681 nA;
reported mean agreement0.344975 µV/0.636373 nA. Physical20% resistor
mutant completed and disagreed0.294583 V; unavailable-provider CLI refused.
Integrated separate current-main LabWired/x86 changes for final combined
qualification. Circuit/model/oracle bytes remain identical to03503ed0.
No physical/corpus-wide claim, consumer pin movement or deployment.
Final circuit-plus-LabWired/display integration4b23dcd1 qualified in
CI38418024812 (8536 pass/0 fail/302 documented skips) and Harris38418024893.
Independent raw audit again accepts all twelve cases and electrical mutant.
Latest isolated x86 tooling merges preserve every tested circuit/oracle byte;
focused pure controls pass. Normal guarded master integration closes this lane.

2026-10-13 simulation-time current scope — DONE, Codex bwcx.
Branch lane/current-scope-simulation-clock-20261013, exact base a7f4d02d.
Six paths: LANES.md, src/board.js (explicit currentClock option, accepted-solve
current acquisition, sample barriers and display-write exclusion only),
scripts/compare-winding-current-scope.mjs,
test/current-scope-simulation-clock.test.mjs, scripts/oracle-census.mjs and
spec-updates/current-scope-simulation-clock.md. Opt-in currentClock=simulation
records exact simulation-time sample pairs from accepted branch-current maps;
default display-loop acquisition remains unchanged. Refuse unknown target,
nonfinite/missing current, failed solve and indeterminate source alias without
inventing zero. Preserve signed OUT current, reset/late attach/wrap/fractional
readiness, discontinuity history and one whole-capture budget. Standalone current
channel must impose its own sample grid. CLI proves400 winding current samples
against independently refined UIC SPICE with original fixed1uA agreement and
1nA refinement bounds; no voltage channel may conceal missing current barriers.
Affected engine tests and all actual numerical acquisition hosted only.
No solver/device/model/tolerance/budget/pin/workflow/other-target changes.
Canonical995821fa preceded implementation. Explicit simulation mode selects
the existing MNA route; legacy display and voltage modes retain their selectors.
Two pure comparator/exit controls and source syntax checks pass. Actual
RC/default/reset/refusal/fractional/snapshot contracts, three actual method
mutants and400-point independent current comparison await hosted qualification.
Exact35190036 CI38349264289 fails one fixture assertion (8510 pass,1 fail,
302 skipped), while Harris38349264153 passes. Generic duplicate ideal vsource
rows are singular, not the supported redundant-vcc alias case. Forward test
repair distinguishes both physical cases: singular source/load readings refuse;
duplicate rail aliases solve the load but refuse nonunique source current.
Production and numerical bounds unchanged. Fresh qualification required.
Exact88cdd9fb CI38356419036 fails the private-cache persistence assertion
(8510 pass,1 fail,302 skipped); Harris38356419022 passes. The cache is legitimately
cleared after advance. Forward evidence repair uses validated public load current
plus actual accepted-sample checks instead; no cache-lifetime requirement or
production change. Fresh exact-head qualification remains required.
Exactd219dd03 CI38360976179 reveals missing static MNA authority: an initially
closed-form passive DC board has no current snapshot when the new observer is
attached, so alias acquisition reports unavailable rather than indeterminate.
Forward production repair primes existing MNA only at simulation-clock attach
for healthy powered nonreactive/no-device networks; transient sampling never
flushes a later endpoint. Add standalone single-rail DC capture without display
or getter priming, preserving all earlier failures and fixed numerical bounds.
Exacta96afb96 CI38368554383 fails only the exact-one-solve observer test:
the explicit new setup charge duplicated the charge already owned by
_solveMNA/_solveLiveMNA. Remove the redundant charge, not the test or ceiling.
Static/alias cases now pass; Harris38368554410 passes. Forward exact-head
qualification still required; earlier full-run failures remain preserved.
Exacta45524ad passes CI38375224631/Harris38375224622:8513 passed,zero failed,
302 skipped. Static priming, source aliases, exact-one solve accounting, three
actual method mutants andall400 current samples pass. Independent raw grid/pair
audit confirms maximum current error1.547073nA and3833/11491/51 capturework,
withzero voltagechannels. Current main's motor-model source changes are merged
for fresh combined qualification; no matrix or consumer adoption yet.
Exact combined0f57d034 passes CI38384253011/Harris38384252976:8521 passed,
zero failed,302 skipped. Independent raw400-point audit remains1.547073nA
maximum error with3833/11491/51 work andzero voltagechannels. Latermainb7f9a973
adds isolated x86 source-admission tooling only; qualified engine/test/general
workflow bytes are preserved. Matrix qualification and consumer adoption remain
separate pending stages; original failures are not erased.

2026-10-13 winding edge instruments — DONE, Codex bwcx.
Branch lane/winding-edge-instruments-20261013, exact base e2c1a507.
Seven evidence-only paths: LANES.md, scripts/diagnose-winding-uic-reference.mjs,
test/winding-uic-reference.test.mjs, scripts/compare-winding-edge-instruments.mjs,
test/winding-edge-instruments.test.mjs, scripts/oracle-census.mjs and
spec-updates/winding-precision-diagnostic.md. Within the original single bounded
zero-storage capture, attach ideal differential voltage
sample channel at1ms; compare400 actual25ns voltage samples and10us voltage/current
meter means against all three independently refined raw SPICE waveforms.
Preserve authored12pF/10Mohm load and whole-capture20000/60001/200 ceilings.
Require fixed10uV/1nA reference refinement and100uV/1uA engine agreement bounds
for every sample and interval mean before qualification. Explicit current
polarity, exact grid/capture metadata, clipped raw-waveform integrals, refusal
controls and load-bearing mutants required. New scope barriers are a distinct
observed numerical experiment, not unchanged capture bytes or physical scope
fidelity. Default reference API must remain compatible. Engine/SPICE execution
hosted only; no production, pin, workflow, unrelated source or deployment edit.
Forward design correction: source trace confirms current scope channels are
display-loop sampled, not sim-time sampled. This lane does not claim400 current
scope samples. Signed current meter mean remains required; current scope
sim-time acquisition is a separate future engine lane. Claims32bee9a2/e77f34bd
preceded implementation. Eleven pure controls pass; four isolated executable
mutants (polarity, final sample omission, success exit and held-endpoint raw
integral) fail caller assertions with original source restored. Default
reference method controls remain green. Actual dense refinement, observed
completion and instrument agreement were pending at implementation.
Exactb29ada8f passes CI38342434122/Harris38342434165:8500 passed,zero failed,
302 skipped. All400 voltage samples and both signed instrument means pass.
Independent raw audit verifies every grid point, pair, bracket and polarity.
Maximum sample error1.793191uV; mean errors0.099997uV/1.344902nA. Work remains
3833 attempts/11491 solves/51 advances. Reference maxima1.017216uV/0.381059nA
meet unchanged refinement bounds. No physical or current-scope claim.

2026-10-12 full-tree authenticated TAR bridge preparation — CLAIM, Codex x86.
Branch lane/386-full-tree-archive-bridge-20261012, exact base
0fa4278b011930483328dff36fe2c111902e7d88 from the standalone writer PR526.
Owns this row, scripts/i80386-full-tree-archive-bridge/{bridge.py,controls.py,
README.md} and .github/workflows/i80386-full-tree-archive-bridge.yml only.
Authenticate four fixed builtin byte inputs before decoder or writer creation;
parse only the toolchain TAR.BZ2 against the exact reported inventory and bounded
GNU L subset; reserve content/chunk/decoded bounds and require complete closure
before filesystem writes. Three ZIPs remain opaque in this slice. Five selected
notice inputs are separately untrusted and incomplete; they are not supplied or
authenticated by the four archive inputs alone. Enforce authenticated once-only
parser entry and poison delegated writer work on reentry. Only manufactured
controls run; no real archive acquisition, compiler, guest, performance, consumer
pin or historical CPU-stack integration. Independent source review and bounded
hosted controls precede any separately gated actual full-tree scenario.

2026-10-12 winding engine/reference comparison — DONE, Codex bwcx.
Branch lane/winding-engine-reference-comparison-20261012, exact base
23f1e69ccf584738965e9e5fb36582d1a7a792b7. Five evidence-only paths:
LANES.md, scripts/compare-winding-reference.mjs,
test/winding-reference-comparison.test.mjs, scripts/oracle-census.mjs and
spec-updates/winding-precision-diagnostic.md. Compare the existing completed
zero-storage precision-v1 capture at its three exact shared times (500000,
1000000,1010000 ns), without repartitioning or new probes. Require completed
single-authority work receipt and zero initial storage, independent reference
refinement first, then fixed 100uV/1uA agreement bounds matching the existing
authored winding oracle's engineering envelope. Those bounds are not the
precision profile's local error guarantee. CLI retains actual errors and fails
on disagreement; hosted live test emits evidence before asserting. Pure
controls reject incomplete, nonfinite, duplicate, shifted, OP-substituted and
unstable evidence. No production, workflow, pin, load, budget or profile change.
All engine/SPICE execution hosted; finite three-point agreement cannot qualify
the unsampled falling edge or realistic instrument behavior. Canonical claim
d16f0dd4 preceded implementation. Three pure controls pass, including fourteen
refusal adversaries and two isolated executable agreement/exit mutants that
fail the caller oracle. Actual engine/reference agreement and hosted
qualification were pending at implementation. Exact c161adf4 passes
CI38311529436 and Harris38311529416:8494 passed,zero failed,302 skipped.
Actual three-point comparison passes; maximum voltage error0.202777uV and
current1.245507nA, with3432 attempts/10288 solves/51 observations. Independent
reference refinement passes first. This does not qualify unsampled edges,
instrument integrations, physical fidelity or consumer package adoption.

2026-10-12 standalone full-tree provisioning preparation — CLAIM, Codex x86.
Branch lane/386-full-tree-provisioner-20261012, exact base
c1f34017b8088bf2376dcf52bb98990b625f9172. Owns this row,
scripts/i80386-full-tree-provisioner/{provision.py,controls.py,manifest.json,
README.md,provenance.json} and
.github/workflows/i80386-full-tree-provisioner.yml only. Publish an isolated
reported-inventory writer and bounded manufactured controls without the historical
CPU/source stack. Fixed paths, types, extents and hashes; exclusive nofollow
outputs; thirteen physical aliases against eleven canonical targets; final
hash/extent/identity/link-count observations; five selected notice roles with
literal formfeed and greater-than-32-KiB tests. Preserve original mutation
failures and require exact builtin container/key checks before iteration/lookup.
The reported inventory is not a minimal C closure; the five notices are not
complete notice coverage. Content bounds do not qualify RAM/disk/time sufficiency.
No actual archive acquisition, parser connection, compiler, guest, performance,
consumer pin, physical hardware or unrelated source changes. A bounded hosted
manufactured profile and independent review must precede integration; actual
full-tree/parser/notice inputs remain a separate lane.


2026-10-12 ESP32 DevKit on the labwired tier; LEDC duty reaches the circuit — DONE candidate, Claude (Lite task B9).
Worktree `/mnt/volume1/code/wt/b9-esp32-ledc-board`, branch `feat/esp32-labwired-bench`.
Session `df930874-a977-40f8-996f-8689b428942c`. Owns this row, the `ESP32_DEVKIT`
entry in `src/labwired-chips.js` (board kind `esp32_devkit`, descriptor = the
catalog's `esp32` at the wasm PIN), the `arduinoEsp32` pass-through in
`src/labwired-bridge.js` + `src/labwired-adapter.js` (installs the engine's
Arduino-ESP32 boot thunks), `test/labwired-esp32-ledc.test.mjs` + its fixture
`test/fixtures/labwired/esp32-ledc-bench/`, the labwired-wasm PIN/catalog bump,
its suite-list/floor line in `labwired-wasm.yml`, and the oracle-census gate
entry. Engine side: labwired-core fork #206 (ESP32/C3/S3 LEDC → GPIO matrix
pad edges). Measured with a real Arduino-ESP32 2.0.17 image, 220 Ω + red LED
per pad: full on 6.099 mA; analogWrite(64) 1.525 mA = 25.00 %; ledcWrite(768
of 1024) 4.574 mA = 75.00 %; analogWrite(0) 0 mA. On the previous engine
(labwired-wasm-31b6f8aa) the two PWM LEDs read 0.000 mA. Also repaired two tests stricter than
their gates: `test/fastpath-census-evidence.test.mjs` now hashes the receipt's
files at the archiving commit 4c468e24 (fetched in ci.yml), not the live tree,
and `test/labwired-word-workflow.test.mjs` accepts a labwired-wasm floor >= 108.

2026-10-12 sparse refactor pivot admission — DONE, Codex bwcx.
Branch fix/sparse-refactor-pivot-admission-20261012, exact base
2508b53d. Eight paths: LANES.md, src/sparse.js, test/sparse-lu.test.mjs,
test/winding-precision-diagnostic.test.mjs,
test/winding-linear-solver-sensitivity.test.mjs,
test/winding-newton-sensitivity.test.mjs,
test/winding-error-components.test.mjs and
spec-updates/winding-precision-diagnostic.md. Admit numeric reuse only while
the retained pivot still satisfies full factorization's largest-remaining
partial-pivot rule; otherwise use the existing full-factor fallback.
Hosted exact-kernel adversary/residual and executable guard-removal mutant,
stable-pivot positive control, broad sparse/solver tests and unchanged-policy
zero-storage waveform completion required. Update live diagnostic assertions
to current-source behavior while preserving earlier failed receipts in prose.
No device/assembly/profile/budget changes, blanket cache disabling, waveform
oracle claim, dependency pin, workflow or unrelated production edit.
Actual engine execution hosted only. Numeric cause/guard efficacy and
performance remain to be measured; the matrix adversary is not a guest result.
Canonical240f2b16 preceded implementation. Candidate adds exact two-row
independent solution/residual proof, stable changed-value reuse control and
actual guard-removal kernel mutant. Historical same-pattern tests now exercise
the existing full-factor fallback when changed values require repivoting.
Current live winding tests require completion and no floor witness, while
the earlier failed-source evidence remains intact. Syntax/diff checks pass;
all numerical tests and broad qualification are hosted and remain pending.
Exactca168e03 passes CI38284904347 and Harris38284904465:
8485 passed,zero failed,302 skipped. The actual obsolete-pivot residual/
guard-removal mutant passes; guarded current-source waveform completes1.01ms
with3432 attempts/10288 solves/51 observations and no floor witness.
Remote masterc1f34017 introduced ESP32 integration during qualification.
Merged it for combined qualification; sparse implementation and all five
affected test files remain byte-identical to the testedca168e03 versions.
No independent SPICE agreement or performance ratio is established.
Exact combined19e12bda passes CI38293714144 and Harris38293714293:
8486 passed,zero failed,302 skipped; zero-storage completion remains
3432 attempts/10288 solves/51 observations. New masterc9bfff9f advances only
Markdown/docs receipts fromc1f34017; preserve that publication without another
unchanged engine qualification. Final ledger correction counts five affected
test files accurately; tested executable/workflow/test bytes stay unchanged.

2026-10-12 winding linear solver sensitivity — DONE, Codex bwcx.
Branch lane/winding-linear-solver-sensitivity-20261012, exact base
d96d4ceb. Four evidence-only paths: LANES.md,
scripts/diagnose-winding-linear-solver.mjs,
test/winding-linear-solver-sensitivity.test.mjs and
spec-updates/winding-precision-diagnostic.md. Three isolated module arms:
original cached sparse LU, fresh sparse factorization and original dense
partial-pivot solver. Preserve assembled equations, Newton threshold,
zero-storage caller, histories, precision policy and work authority.
Original module hashes and exact selector controls required; runtime hosted.
No production solver change, performance claim, pin or workflow edits.
Canonical2247d985 preceded implementation. Two local pure selector controls
pass, including executable cache-reuse negative; no numerical capture local.
Exact8961915887 passes CI38277473063 and Harris38277473010:
8484 passed, zero failed, 302 skipped. Original cached sparse LU reproduces
the floor refusal and exhausts20000 attempts/59992 solves; both fresh sparse
and dense arms complete1.01ms with3432 attempts/10288 solves and51 observations.
This isolates factor reuse as causal for this fixture, not its precise numeric
mechanism or independent waveform agreement. No production change adopted.

2026-10-12 winding UIC reference — DONE, Codex bwcx.
Branch lane/winding-uic-reference-20261012, exact base
e6b9bc868c648684c8481aa50510d93990d26273. Five evidence-only paths:
LANES.md, scripts/diagnose-winding-uic-reference.mjs,
test/winding-uic-reference.test.mjs, scripts/oracle-census.mjs and
spec-updates/winding-precision-diagnostic.md. Independent authored SPICE
deck with explicit zero IC/UIC, matched thermal/device/load parameters,
fixed 100/50/25 ns refinements through 1.01 ms and actual normal-OP negative
control. CLI reports per-time refinement deltas and fails if predefined
reference bounds are unmet; method validity is not engine agreement.
No engine/exporter dependency, production/pin/workflow edits or local SPICE
execution. Runtime qualification hosted; preserve unstable reference results.
Canonical claim d31369f0 preceded implementation. Pure parser/alignment/
refinement controls reject missing, duplicate, failed and shifted reference
evidence. Live reference is registered in the mandatory ngspice census.
Numerical outcome and qualification remain pending; unstable-reference method
results do not count as waveform agreement or a corrected engine.
Forward source review found `numdgt` does not own measurement formatting.
Explicit child NGSPICE_MEAS_PRECISION=15 and low-precision-output refusal now
protect refinement from rounded values; pure ambient-override/truncation
controls pass. Earlier 46709459 receipts are superseded, not qualification.
CI38268219098 at f14713d2 reds on insufficient v0 precision; Harris passes.
Source review confirms interactive FIND can bypass environment precision via
a hard-coded short output path. Forward deck repair prints distinct stored
measurement scalars with numdgt=15; only those names are authoritative and
raw short FIND lines are preserved but excluded. Precision bounds unchanged.
Fresh qualification pending; do not classify this red as reference instability.
Independent raw audit of numerical-green4d22bb12 found FIND stores rounded
values too: scalar printing padded zeros and passed the length gate falsely.
Those reference values are disowned. Forward direct-waveform wrdata repair
removes FIND entirely, validates time/vector authority, retains original
bracketing rows/hash and independently interpolates each requested time.
Actual seven-digit-rounding negatives supplement syntax checks. Temporary
solver directories are task-owned and restored/removed on every path.
Three local pure controls pass; fresh actual qualification remains required.
Forward audit binds the padded-value negatives to the original bracketing
waveform rows, not interpolated results: interpolation can itself introduce
extra digits. A rounded-input pure control demonstrates that distinction.
Exact0fefc421 passes CI38283788303 and Harris38283788593 (8482 passed,
zero failed,302 skipped), but actual refinement is UNSTABLE: startup voltage
deltas54.979/49.884uV and post-edge current deltas up to6.193nA exceed
unchanged10uV/1nA bounds. Full-precision values are valid characterization,
not a qualified reference. Forward reference-only controls tighten reltol,
abstol,vntol and trtol while retaining models, zero IC/UIC, sample times,
100/50/25ns refinements and acceptance bounds. Actual stability is now a
mandatory hosted assertion; raw evidence is emitted before any refusal.
Exactc24f97d0 CI38290291832 fails only startup refinement (8481 pass,1 fail,
302 skipped):31.005/7.927uV adjacent startup deltas; all falling-edge voltage
and current deltas meet the unchanged bounds. Harris passes. This is an
insufficient reference, not an engine failure or permission to widen bounds.
Forward deck distinguishes paired1/.5/.25ns startup/print increments from
unchanged100/50/25ns maximum integration steps. The near-quadratic startup
dependence motivates this test; causal confirmation and stable refinement
remain hosted requirements. Exact controls assert both sets of deck values.
Exactc689cc46 passes CI38304881907 and Harris38304881996:
8482 passed,zero failed,302 skipped. All ten sample-time voltage/current
comparisons now meet unchanged10uV/1nA adjacent-refinement bounds: maximum
voltage difference0.530275uV,current0.200133nA. Raw three-waveform hashes and
bracketing rows retained. Normal-OP startup is4.999995V versus UIC0.026017V.
This qualifies the finite independent reference, NOT engine agreement.
Integration preserves exact qualified reference script/test bytes and all
current master changes; ngspice census combines both independent gate entries.

2026-10-12 winding error components — DONE, Codex bwcx.
Branch lane/winding-error-components-20261012, exact base
f5be8c2566333f2213eb1b718db47dd80eccb8c3. Four evidence-only paths:
LANES.md, scripts/diagnose-winding-error-components.mjs,
test/winding-error-components.test.mjs and
spec-updates/winding-precision-diagnostic.md. Isolated in-memory Board
instrumentation records the dominant normalized endpoint-error component,
signed full/half values and incoming storage history at the first floor
failure, plus a bounded preceding rejection window. Preserve original caller,
zero storage, source/device equations, precision profile and work authority.
No production changes, tolerance/budget changes, pin or workflow edits.
Hosted numerical execution only; genuine original-source routing and
missing/duplicate-anchor negatives required before qualification.
Canonical claim e6b9bc86 preceded implementation. Two local pure controls
pass, including exact original-line preservation, history snapshot/floor-stop
and executable wrong-normalization mutant. No local numerical capture ran.
Actual hosted caller must preserve original failure, 50 provisional rows and
20000 attempts while reproducing its dominant component/error exactly.
Exact source80411f08 passes CI38265472136 and Harris38265472103:
8481 pass/0 fail/302 skips. At the first floor, all three solves report
convergence; winding full/half voltages differ by 6.96452251425228e-7 V,
normalized error11.950940967672846, while inductor currents differ by
2.42861286636753e-17 A. Refined source rejects shift the dominant component
from collector to winding as h shrinks. This narrows the next investigation
to linear residual/conditioning and history, not a claimed solver repair.
Integration preserves the newer UIC claim; every non-ledger byte matches
the exact qualified80411f08 source.

2026-10-12 winding Newton sensitivity — DONE candidate, Codex bwcx.
Branch lane/winding-newton-sensitivity-20261012, exact base
fda6d33af77fdf48f9edb60d14c8ad826dd0bc2d. Four evidence-only paths: this
ledger, scripts/diagnose-winding-newton-sensitivity.mjs,
test/winding-newton-sensitivity.test.mjs and
spec-updates/winding-precision-diagnostic.md. Test the unproved fixed-Newton-
tolerance hypothesis with isolated in-memory modules: unchanged1e-6 baseline
and a single1e-10 diagnostic arm, preserving the exact winding CLI caller,
zero storage, precision profile, error scales, source/device model and one
20000/60001/200 authority per fresh capture. No production source edits,
arbitrary tolerance knob, default/profile/pin/workflow change or gain claim.
Preserve raw source hashes and originals; fail on changed/missing anchors.
Method tests report actual completion or refusal without requiring improvement.
Hosted runtime only; a successful sensitivity method is not solver qualification.
Canonical claim4e1f2572 preceded implementation. Three local pure preparation
controls pass, including exact embedded MNA-selector/source-byte proofs and
an executable original-module-routing mutant. The unchanged baseline source
is byte-identical before import rebinding. Both arms retain original source
hashes, and runtime checks reject any changed on-disk source. No local transient
capture ran. Exact f5be8c25 landed after CI38251375347 and Harris38251375321
passed: 8478 pass/0 fail/302 skips. Both arms exhaust the same work authority;
the tighter arm records an earlier nonconverged solve, not a successful repair.
Production tolerance remains unchanged. Raw results and caveats are recorded
in the diagnostic specification.

2026-10-12 finite winding precision diagnostic — DONE, Codex bwcx.
Branch lane/winding-precision-diagnostic-20261012, exact refreshed base
86f585f32c1d75e3ea35e19e87f488a26be89f4f. Four evidence-only paths: this
ledger, scripts/diagnose-winding-transient.mjs,
test/winding-precision-diagnostic.test.mjs and
spec-updates/winding-precision-diagnostic.md. Fresh hosted reproduction of the
zero-storage precision falling-edge failure, compared with separately labeled
public time-zero operating-point and DC turn-off controls. CLI retains initial
storage, exact public bounded receipts, work counts, failure latches and
provisional observations; failed captures exit nonzero, not qualified waveforms.
Preserve 20000/60001/200 whole-capture ceilings, precision-v1, device equations,
source corners, probe load and original zero-storage initialization. No solver,
workflow, CPU, consumer pin, GUI, deployment or oracle-agreement claim.
Canonical remote claim precedes implementation; runtime diagnosis stays hosted.
Claim8d3218af preceded implementation. CLI emits public status/receipt/storage
and provisional samples, with an actual nonzero process exit for failed capture.
Hosted regressions exercise that real CLI and both separately labeled OP controls;
their TAP diagnostics retain measured counters and failures. Two local pure
argument/serialization/exit-mutation controls pass, syntax/whitespace checks pass.
No transient capture or numerical oracle ran locally. Exact source diagnosis,
CI/Harris qualification and landing remain pending; a green failure-preservation
test must not be credited as successful zero-storage winding simulation.
First CI38221691144 reproduces the original zero-storage refusal exactly;
Harris38221691185 passes. CI is red only on this lane's unjustified DC-current
assumption (>100mA vs actual19.575mA). Forward test repair uses independent
series KVL, not a lowered arbitrary current threshold. Whole-capture budget
checks now read the bounded receipt; partial committed integration counters
are retained separately. Both actual OP controls complete, but neither is a
zero-storage repair or SPICE-agreement claim. Source35848f27 and its red remain
preserved; fresh replacement qualification is required.
Replacement fda6d33a landed after CI38235616256 and Harris38235616215 passed.
Full suite8474 pass/0 fail/302 unchanged skips. The fresh failure and both
distinct completion controls match the first receipt; the KVL/budget repairs
pass. This closes the diagnostic lane, not the underlying precision failure.

2026-10-11 transient floor-step ringing and reset controller — DONE candidate, Claude Code.
Branch fix/reset-transient-controller-20261011, base current master. Cause of
Lite's intermittent green-flag failure on the 54-motor-driver bench: after a
short first advance (9.536 us) the trapezoidal inductor history no longer fits
the motor's back-EMF stamp; full and half steps then disagree by 0.92 mV at the
winding node at every step size down to 1e-15 s (normalized error 42.7), the
controller forces floor steps and advanceToLive refuses the run. Separately,
reset() keeps the step seed, trapezoidal history, failure latch and the motor's
speed/current, so a restart inherits them. Envelope: src/board.js (interactive-v2
opt-in profile flag floorHistoryRestart: one damped BE history restart before
accepting a floor step; reset() reseeds controller state and latch), src/devices.js
(optional device `reset` hook), src/devices/dc-motor.js (reset to rest), new
test/reset-transient-controller.test.mjs, and the profile-record assertions in
test/transient-analysis-profile.test.mjs and test/npn-winding-transient-boundary.test.mjs
(new field only). Legacy interactive-v1 and precision-v1 keep their recorded
behaviour; no tolerance, minimum step or attempt ceiling changes. Exact hosted CI
before guarded landing; Lite pin adoption is a separate Lite lane.
Canonical claim14e92442 preceded the branch push. Four new tests in
test/reset-transient-controller.test.mjs pass and all four fail on the
unpatched engine. Local affected set (179 transient/inductor/motor/reset files)
1876/1878 pass; the two failures are the emu8051 checkpoint subtests, which fail
identically on the unpatched base. 280 randomized advance/reset trials of the
bench through the circuit UI's armBoardForRun pass; on current master 6 of 120
fail. Legacy interactive-v1 startup refusals still red as recorded.

2026-10-09 RLC instrument oracle — DONE candidate, Codex bwcx.
Branch lane/rlc-instrument-oracle-20261009, fresh exact base
f9da7cbe29d6cc79f308e6d71c5bd231f76c5376. Four-path evidence-only envelope:
this ledger, new test/rlc-instrument-oracle.test.mjs, new
spec-updates/rlc-instrument-oracle.md and scripts/oracle-census.mjs (register
the new live ngspice caller only). Authored passive RLC ramp with explicit
12pF/10Mohm physical load; public zero operating-point initialization, finite
unchanged work ceilings, actual sampled scope and watched DC mean. Independent
closed-form response/quadrature and separately refined ngspice reference;
prove wrong inductance, excitation phase and each instrument's wrong wiring
red against unchanged expected output. Preserve measured default versus
precision differences; no global late-ring, nonlinear or physical scope
claim. No runtime, GUI, workflow, CPU, package/pin or deployment edits.
Canonical remote claim precedes implementation; one exact CI/Harris set and
guarded normal fast-forward. Consumer adoption of the prior live-span repair
remains separate and is not implied by these upstream tests.
Canonical claim1f40565f preceded implementation. Final focused regression and
census identity/coverage checks pass22/22, zero skips. Eight actual captures
retain200 samples each: default and public precision positive controls, wrong
L, wrong phase, wrong scope/meter nodes and reversed scope/meter polarity.
Each incorrect observer retains the other instrument's independently correct
result. Precision uses unchanged finite ceilings and public0.5ns max-step;
default stays default. Independent analytic mean quadrature refines below1nV;
live SPICE125ps/62.5ps refinement precedes nine-point reference agreement.
The new live external caller is registered in the census in the same commit.
Only the declared four evidence paths change. Candidate identity is this
commit; exact hosted CI/Harris remains required before guarded landing.

2026-10-09 winding turn-off oracle — DONE candidate, Codex bwcx.
Evidence branch lane/winding-turnoff-oracle-20261009; repair branch
lane/reactive-live-span-20261009, isolated owned worktree, exact base
00fe5f1b55ca004c1eb2322c8eaa98ee43a3dc5e. Three-path evidence-only envelope:
this ledger, new test/winding-turnoff-oracle.test.mjs and new
spec-updates/winding-turnoff-oracle.md. Independently authored matched ngspice
deck and public default Board API; prove settled, flyback-decay and restart
samples, with reference refinement and executable wrong-value negatives.
Explicit 12 pF/10 Mohm probe loading is part of BOTH modeled circuits, not a
repair or claim about the unloaded motor lesson. Preserve measured unloaded
convergence and finite precision-capture failures, plus unresolved late-ring
reference sensitivity. No full-waveform qualification or physical scope claim.
No production equation/profile/work-limit, GUI, package/pin, CPU, workflow or
deployment changes. Canonical remote claim before repository implementation;
one exact CI/Harris qualification before guarded landing of this evidence.
Expanded 2026-10-09 after branch-only diagnostic56c32063: additionally owns
src/board.js advanceToLive scheduling-span selection only and
test/live-device-clock-quantum.test.mjs affected live-span coverage. The
probe-loaded direct1.1-to3.1 ms live request exhausts20,000 integration attempts;
intermediate endpoints complete. Reactive MNA live scheduling may tighten its
existing1 ms span to the already authored public transient maximum-step bound.
This is a temporal scheduling repair, NOT actual-work bounded continuation or
permission to renew finite-analysis authority. Keep idle1 ms behavior, event
barriers, state publication, budgets, tolerances, profiles and failure latches
unchanged. Prove resumed actual clocks, ordinary matching partitions, closed-
form RC and direct winding restart; restoring old span must red real callers.
The expanded remote claim precedes any scheduler edit. Late-ring global
accuracy and finite precision failure remain separately open.
One test-only path expansion: test/npn-winding-transient-boundary.test.mjs
must resume its existing sampled-scope caller at reported actual times. Its
old single-call completion assumption no longer applies to100 kHz sample-grid
quanta; retain all100 samples, waveform/meter assertions and genuine failures.
No numerical expectation or tolerance is weakened. Final envelope: six paths.
Expanded canonical claims5fe05713 andc720e1f3 preceded their respective edits.
Final local affected gate89/89 passes, zero skips: actual direct winding
restart, independently refined SPICE settled/flyback/restart samples, sampled
scope/meter, closed-form RC, identical ordinary partitions, clock receipts,
PWM/device barriers, reentry, old failures and finite whole-capture budgets.
Two isolated source mutations red real callers: restore1 ms span (2 failures)
and ignore authored20 us bound (1); both restored. Idle/static-unbounded and
nonreactive1 ms paths remain unchanged; sub-ns solver bounds yield a positive
1 ns clock quantum. This is temporal scheduling, NOT independently CPU-work-
bounded integration or global late-ring accuracy. The original deliberately
red checkpoint56c32063 is preserved. Candidate identity is the commit holding
this row; one exact hosted CI/Harris set remains required before guarded
landing. No consumer pin or deployment change in this upstream lane.
Hosted CI37966959459 attempt2 rejected the candidate for one census omission:
the new winding-turnoff-oracle test probes ngspice but is not registered.
Expand this existing lane by scripts/oracle-census.mjs only, adding the test
to the existing ngspice gates list. Seven-path final envelope; no new debt
exemption, detector weakening, workflow, solver or numerical change. Publish
this canonical expansion before the forward evidence repair, then qualify
the exact replacement once. The original hosted failure remains preserved.
Canonical expansion6d4cae0d landed before registration. The forward repair
adds only this test to the existing ngspice row; the original five solver,
caller-test and specification blobs remain identical to6398c733. Focused
census/row-identity/winding checks pass19/19 with zero skips. Hosted original
test job recorded8762 tests:8459 pass,1 census failure,302 skips. Its vectors,
vectors186, corpus and separate Harris jobs passed; no unchanged failure
rerun is used as replacement qualification. Fresh exact-head CI/Harris is
required for the corrected candidate. No consumer adoption is included.

2026-10-09 PWL off-current readback — DONE candidate, Codex bwcx.
Branch lane/pwl-off-current-readback-20261009, isolated worktree, exact base
d268109214f0d23ff9197b0ce737c5dc233b7759. Three-path envelope: this ledger,
src/mna.js current extraction only, new test/pwl-off-current-readback.test.mjs.
Split the independently reproduced readback prerequisite from the unresolved
NPN winding startup lane. That lane is frozen at839f6250160056a27d55fdd09c06d07c91f2aa31
while this bounded prerequisite qualifies; no concurrent solver implementation.
Off PWL junctions stamp1 nS but report zero current. Preserve numerical stamps,
model equations, region classification, profiles/floors, failure latches and
all consumer pins. Prove signed diode leakage/collector KCL and off BJT base
and controlled-collector readback, plus restoration-of-zero mutations and
adjacent BJT/junction tests. One exact CI/Harris qualification, then guarded
normal fast-forward. No startup fix, model upgrade, GUI/adoption, workflow,
performance or deployment claim. Existing desired startup failures remain
intact in the separate frozen diagnostic lane, not reclassified as successes.
Remote claimf97676da preceded this isolated implementation. Nine new actual
caller tests cover signed diode/LED reverse/zero/sub-knee currents, motor
flyback collector KCL and both NPN/PNP off-state base and beta-scaled collector
currents. New and adjacent suites pass22/22, zero skips. Independently restoring
the diode/LED, NPN or PNP reader to the original knee-only function makes
respectively5,1,1 caller assertions fail; each restored and final suite green.
Only extraction uses the new off-companion reader. The numerical stamp and
original knee function used by region classification remain byte-identical.
The commit containing this row is the candidate identity; one automatic
exact-head CI/Harris set remains required before guarded landing.

2026-10-08 NPN winding transient boundary — DONE candidate, Codex bwcx.
Branch lane/npn-winding-transient-boundary-20261008, isolated worktree, exact
base ac7595b609daa75717c696830982f59940c97e8b. Five-path envelope:
this ledger, src/board.js transient boundary handling, src/mna.js authoritative
nonlinear-region diagnostics if required, new
test/npn-winding-transient-boundary.test.mjs and new
spec-updates/npn-winding-transient-boundary.md. Reproduce the motor winding
startup failure without consumer/UI dependencies, distinguish a physical
switching boundary from integration or convergence error, and implement only
an independently justified repair. Installed Lite Build37833383585 confirms
the clock stops on minimum-step-accuracy-unmet; its scope-reset journey passes.
Native isolation identifies the quasi-high motor-control pin and electrical
winding inductance; zero back-EMF does not remove the failure. Refining the
diagnostic instance floor from10ns to1ns or100ps still fails at the same
transition, so a smaller floor is not a repair. Preserve model equations,
profiles/tolerances/floors/work ceilings and genuine failure latches. Prove
actual startup and switching traces with independent electrical controls and
named mutations before any implementation landing. No CPU, device-model,
workflow, CUI/Lite source, consumer pin or deployment change. Keep the Lite
adoption frozen until owning upstream qualification and guarded adoption.
Baseline checkpoint: the new standalone electrical suite has two real
weak-drive failures and one passing independent strong-drive RL control.
These are desired-behavior regressions, not expected-failure passes. Both
unqualified integration drafts were removed; runtime source bytes remain
identical to the base. The scoped specification records the native reduction,
rejected experiments, limited independent SPICE control and remaining proof.
Only the lane branch receives this deliberately red checkpoint; no production
implementation or consumer adoption is released by it.
Forward diagnosis adds two passing controls without changing runtime bytes:
the fixed-clamp independent RL crossing is20.189651071 us with a4.608179252 V
collector jump and continuous18.992153294 mA winding current; the actual
19 us pre-boundary state agrees with RL. A separate explicitly authored
shockley/VAF100 control matches five independently measured ngspice42
startup samples within1 microamp/1 mV at unchanged accuracy settings.
The generic2N2222 card contains no VAF, so this is not a silent lesson-model
replacement. Suite remains deliberately red3 pass/2 fail/0 skip; event
location and consistent post-event state remain the required repair.
Further local event/L-stable prototype passes the fixed-clamp regression but
not the default-model regression. The latter has a measured pre-event
saturated voltage accuracy failure, not a saturated-to-active event. Draft
removed; production source remains baseline-identical. No broader event
exemption, latch clearing, profile change or consumer release authorized.
Readback prerequisite repair stays in the existing mna/test/spec envelope:
PWL off-junction extraction now includes the exact conductance already stamped.
The numerical stamp, knee current used for region classification, equations,
profiles and failure latches are unchanged. Two actual caller regressions
cover motor flyback KCL and off-state BJT base/controlled-collector currents;
restore-zero mutation fails both. Adjacent13/13 pass. Expanded lane suite is
5 pass/2 still-failing startup regressions/0 skip. Branch checkpoint only;
no complete startup qualification, master landing or Lite adoption.
Readback prerequisite separately qualified and landed at4e4cf9c45b7083efec4b94bc44d20fcbea92f319
after CI37901045984 and Harris37901045960 passed. This startup lane resumes
on that ancestry; current combined focused suites14 pass/2 startup fail.
The reduced active/off-flyback equations establish a5 ps affine decay mode,
2000 times shorter than the unchanged10 ns floor. Exact admitted post-event
propagation is a hypothesis, not a repair or arbitrary equilibrium projection.
Both startup failures and the held Lite adoption remain unresolved.
Leakage-inclusive reference correction: collector voltage is continuous at
the fixed-clamp event, then rises by4.608 V with the5 ps decay time; the
earlier instantaneous-jump diagnosis applies only to the zero-leakage limit.
Including leakage in the saturated trajectory corrects the crossing time to
20.189645866630 us. Three additional independent controls prove boundary
continuity/KCL/winding law, match a5011-point ngspice42 linear post-event
oracle within5 microvolts, and reproduce genuine trapezoidal full/half norm
failure. These are reference controls, not a production repair or permission
to exempt voltage errors. No runtime source or consumer pin changes.
Forward runtime audit adds only opt-in detached BJT region/clamp diagnostics
in the existing mna envelope. Flag-absent solved results are preserved; a
real default19.853 us snapshot produces a10 ns full/half voltage norm5.48786
while all three converged trials remain saturated. Two executable caller
tests preserve that distinction and reject falsified always-active labels.
Second-order L-stable SDIRK prototype also fails both desired startup cases
and is removed; board integrator source remains unchanged. Combined suite
19 pass/2 unresolved startup failures/0 skip; adjacent suites16/16 green.
No event exemption, model upgrade, successful repair, adoption or landing.
Working diagnostic control now resolves both startups at1 fs with the
original integrator and unchanged accuracy scales/work ceilings:97/147
attempts, independent settled current/voltage agreement. Actual held motor
fixture loaded through Circuit.fromJSON with explicit lane-engine injection
also completes start/off/restart/10 ms healthy. Three persistent subfloor
controls preserve these facts; ordinary-profile regressions remain red.
Earlier100 ps failure did not prove all finer floors fail. Combined suite
22 pass/2 ordinary-policy failures/0 skip. Third-order SDIRK substitution
also failed and was removed. Shipping the successful route needs an explicit
revision of the current floor-preservation contract and broader qualification;
no public profile/default, package, browser or deployment change is made here.
User approved the precision-policy revision after the working subfloor
control. Implementation envelope expands only to the original five paths plus
test/transient-analysis-profile.test.mjs (named-policy/default compatibility),
test/adp7118-current-limited-startup.test.mjs (factual default-policy assertion)
and spec-updates/adaptive-transient.md (current public policy). Reviewed default
interactive-v2 permits1 fs refinement with the same error scales, seed,
maximum step and attempt ceiling; explicit interactive-v1 and precision-v1
remain unchanged. Live work accepts only the two reviewed interactive IDs;
finite/precision reuse and genuine failure refusals remain authoritative.
No device/model equation, source corner, instrument load, workflow, CPU,
CUI/Lite source/pin or deployment change. Fresh remote master is exact
4e4cf9c45b7083efec4b94bc44d20fcbea92f319. Publish this expanded claim before
the policy implementation, then focused/budget/source/instrument/mutation
checks and one exact hosted CI/Harris qualification before guarded landing.
One typing-only path is also required: src/types.js adds interactive-v2 to
the existing configureTransientAnalysis ID union. No other API/model surface
changes. This brings the declared final envelope to nine paths.
Final local qualification:114/114 focused tests pass, zero skips. Both original
startup regressions pass with default interactive-v2; legacy-v1 still refuses
failed history. Actual scope/meter capture, flyback/restart, finite/precision
refusals and the20000-attempt backstop are covered. Three isolated source
mutations red actual callers: restore10 ns floor (3), allow precision live
reuse (1), exceed attempt ceiling by one (1); restored before final green.
Original motor fixture through Circuit.fromJSON and shared armBoardForRun,
with explicit candidate-engine injection and no private profile override,
completes start/off/restart/10 ms. Native consumer-model evidence only;
installed GUI/package adoption remains held. The commit containing this
row is the frozen candidate identity. One automatic exact-head CI/Harris
qualification and guarded normal fast-forward remain required for landing.
Closeout: exact upstream09c0f027 landed after CI37918681671 and
Harris37918681729 passed; full suite8456 pass/0 fail/302 unchanged skips.
Lite PR753 adopted that source and reviewed CUI5f336b244, landing8e8c4deb2
after all12 enabled checks passed. Build37939576073 reports6396 pass/0 fail/21
skips; actual scope-reset capture and all six motor green-flag runs pass.
The qualified package and GUI repair closes this lane. Deployment, physical
fidelity and arbitrary-model/continuous-waveform claims remain separate.

2026-10-08 scope reset capture epoch — DONE candidate, Codex bwcx.
Branch lane/scope-reset-capture-epoch-20261008, isolated worktree, exact base
60b2f39526e7d665f61070f031a6a9418fcbde4d. Four paths only: this ledger,
src/board.js (reset's attached-channel capture state only), new
test/scope-reset-capture-epoch.test.mjs, new spec-updates/scope-reset-capture-epoch.md.
Actual native DC witness: attach100kHz voltage scope at20000ns, reset time to0;
at10000ns count remains0 and first sample appears30000ns with start20000ns.
Reset must retain handles/configuration/loads but clear old numeric/digital
rings, partial buckets and interpolation, re-anchor voltage deadlines and
establish the new epoch's initial digital level. Prove late/fill/wrap/partial
envelope/sample/current/digital histories, fresh-board equivalence, retained
reference/probe load, and actual existing failure refusal after reset. Preserve
all failure/overflow latches; never turn reset into skipped-history recovery.
No model reset redesign, meter/current cadence, solver/caps/profiles, scheduler,
CPU, CUI/Lite/package/pin, workflow or performance change. Remote claim before
implementation; one final exact CI/Harris set, no local build/browser/benchmark.
Remote claim7fca6c99 preceded implementation. Unchanged source reproduced nine
new failures with the existing refusal control passing. The repair resets only
attached-channel capture state and records the solved initial digital level;
voltage sampling retains fresh-board acquisition behavior. Ten new tests plus
four adjacent suites pass38/38, zero skips. Three isolated source mutants red
on actual caller assertions: retained old voltage deadline (six fresh-board
comparisons fail), uncleared numeric ring (manual-current history fails), and
retained digital level (initial transition missing). Each restored; final suite
passes. Existing finite/device refusal authority remains load-bearing. Hosted
CI/Harris qualification and guarded landing remain pending; no installed GUI,
consumer adoption, deployment or performance claim.

2026-10-07 cooperative live device clock — DONE candidate, Codex bwcx.
Branch lane/live-device-clock-quantum-20261007, exact base
1bc294726dbdca6f74aaa6aa2fe1ec25119d4f0a. Four paths only: this ledger,
src/board.js (new opt-in live advance plus its reentry guard), new
test/live-device-clock-quantum.test.mjs, new spec-updates/live-device-clock.md.
Complete a limited number of real device/PWM intervals and return actual
processed time, never skipping to an unfinished target. Fixed per-interval
span ceiling and bounded entry count are scheduling limits, not a wall-time
or whole-analysis solver-work guarantee. Preserve ordinary advance behavior,
model/solver defaults, event ordering, caps and failure authority. Refuse
bounded/precision-analysis reuse and nested clock advancement; do not clear
failed history. Actual native LM741, scheduled gate, PWM and passive controls;
partial/completed receipts, continuation, no-op/invalid arguments, failures,
ordinary-path equivalence and load-bearing mutations. No CUI/Lite/package/pin,
workflow, CPU, model tuning, reset or deployment changes. Remote claim first;
one final exact CI/Harris qualification before guarded landing. Previous
timestamp/refusal fix1bc29472 landed after CI37679327541 and Harris37679327694
both passed; live GUI completion remains unqualified until consumer adoption.
Remote claim0160e515 preceded implementation. The opt-in API completes at most
32 scheduling intervals by default (allowed1–128), each ending at the earliest
device wake, PWM edge, target or fixed1ms horizon. Frozen receipts distinguish
requested and processed clocks; no-op does no work. It refuses prior failed
history, current/completed finite captures and precision analysis, and preserves
ordinary callback error identity. Nested ordinary/live clock calls are rejected
before advancement and latch even when swallowed by a listener. Options are
sampled before checking analysis authority so a getter cannot bypass admission.
Thirteen new native tests cover actual LM741 event-by-event capture equality
and independent finite-gain endpoint; scheduled ring histories; exact PWM
time-first switching; actual RC charge versus its independent exponential;
span/count/no-op/validation, analysis authority, inconsistent circuit, skipped
history and reentry/failure cleanup. Combined affected/adjacent65/65 pass,
zero skips. Four isolated mutants fail real caller assertions (omitted device
deadline, omitted PWM boundary, false completion, finite-analysis reuse), restored.
An attempted additional pwm-duty.test.mjs run refused module loading because
this sparse checkout lacks avr8js; it is not counted as passed or skipped and
remains required in full hosted CI. No default path/model/budget cap was changed.
Fresh exact-head CI/Harris required; no GUI, package or performance claim yet.

2026-10-07 device-refusal hosted red1 evidence expansion — DONE candidate, Codex bwcx.
Existing device-substep-measurement-refusal lane remains the sole owner.
Expand its envelope by test/ltspice-universal-opamp2.test.mjs only, from exact
master4eb85e003b47e24730ebd9657c2be646e8a5556d. CI37660003629 completed with
8401 passes,302 skips and three failures in that existing test: current readings
were acquired after device-step exhaustion. Preserve that red. Repair the test's
advancement to complete its actual device work, asserting no overflow/accuracy
failure before reading measurements; preserve every numerical/model bound.
No new production, model, solver, API, workflow, package or consumer change.
Publish this claim before editing that test; then merge the original source
candidate unchanged and qualify one forward replacement with all affected tests.
Remote expansion claim3b63837b preceded evidence edits. Local original test
reproduced the same three hosted failures. Its fastest model tick is10ns;
advance in at most1us intervals (at most100 such wakes), asserting no device
overflow, no transient failure and the exact destination before readings.
All prior gain/current/headroom/slew/bandwidth assertions are unchanged. Combined
affected suite38/38 passes, zero skips. Restoring a one-shot advance in the helper
reds the same three cases at the new skipped-history assertion; restored.
Board source is byte-identical to33ecef23. No live-clock API or consumer change
is included; the next exact-head CI/Harris replace, rather than rerun, the red.

2026-10-07 incomplete device advancement measurement refusal — DONE candidate, Codex bwcx.
Branch lane/device-substep-measurement-refusal-20261007, exact base
3d4d28f0cacfe65b51609c9cddf95c5e25972caa. Three new paths of ownership: this
ledger, src/board.js (ordinary device-overflow status and shared analog measurement
validity guard only), new test/device-substep-measurement-refusal.test.mjs.
Stack the independently tested wrapped-envelope label repair79b30b6f without
changing it; qualify both source fixes on one final exact head before landing.
Reproduction: a native LM741 sine bench advanced50ms hits200 device steps but
returns stale numeric scope/meter results with accuracyMet:true. Keep the200 cap,
advance clock, device model and all solver/profile/budget defaults unchanged;
refuse analog captures/means after incomplete device work and report a named
ordinary transient failure. Bounded-advance receipts retain their own authority.
Test actual LM741 overflow, prior/fresh scopes and meters, later solve/power/reset
non-recovery, and an actually completed small-step positive control; executable
guard/status mutants. No CPU, scheduler/chunking, digital transition contract,
current sampling cadence, reset redesign, CUI/Lite/pin/workflow/deployment change.
Remote claim first. Earlier timestamp candidate stays preserved; no source
landing until final combined CI/Harris green. GUI completion remains a follow-on.
Remote claim27a82056 preceded source edits. The timestamp candidate was merged
unchanged, resolving only the adjacent ledger rows. Three new actual LM741
controls reproduce the false accuracy status before repair, then prove refused
existing/fresh envelope, sample and current rings; existing/fresh voltage/current
means; current sampling; later solve/power/reset non-recovery; successful small
advances and unchanged bounded incomplete-work receipt semantics. Removing the
shared validity guard reds actual scope acquisition; removing ordinary failure
status reds the accuracy assertion. Both mutants restored. Combined new/clock/
sample/bounded-budget/scheduled-gate surface32/32 passes, zero skips. The200 cap,
ordinary destination clock and solver/model parameters remain unchanged. Raw
nodeVoltage and digital transition APIs are not certified histories by this
change. Fresh combined exact-head CI/Harris remain required before landing.

2026-10-07 wrapped scope envelope clock — DONE candidate, Codex bwcx.
Branch lane/scope-envelope-clock-20261007, exact base
a79bca5892efe11742f9d4f4d87d71969e600023. Three paths only: this ledger,
src/board.js (_updateScopeChannels wrapped voltage-ring timestamp only), new
test/scope-envelope-clock.test.mjs. Envelope timestamps name bucket starts;
point-sample timestamps name sample instants. Preserve both contracts across
first fill, exact fill and repeated wrap, including late channel attachment.
Use actual native captures, distinct sample/envelope clock assertions and a
restore-old-expression mutant. No scheduling/device-step cap, solver/model,
CPU, current-channel sampling, waveform values, API, CUI/Lite/package/pin,
workflow or deployment change. Remote claim before implementation; exact-head
CI/Harris qualification precedes guarded landing. The separate stale-capture
device-step-overflow defect is NOT repaired or claimed qualified by this slice.
The initial claim push lost a disjoint source-receipt race; refreshed master
992288a0 was merged without production edits, then remote claim3d4d28f0 landed.
Four actual Board capture controls reproduce the old error before repair:
zero/late attachment, two rates, first/exact fill, first/repeated wrap and partial
buckets. Corrected combined clock/sample suite11/11 passes, zero skips. Restoring
the old expression reds all four envelope clocks; applying bucket-start semantics
to point samples reds all four independent sample-clock assertions. Both restored.
Only the wrapped voltage-ring label expression changes, not stored waveform
values, scheduling, solver behavior or current channels. Hosted qualification
pending; the separately observed stale sine capture remains an open defect.

2026-10-05 Motor direction through an H-bridge; the L293D's clamp diodes — DONE candidate, Claude (Lite task B7).
Worktree `/mnt/volume1/code/wt/b7-actuators-board`, branch `lane/b7-actuators`,
base `378abf89`. Owns this row, `setDeviceControl`'s motor `direction` verb and
the H-bridge speed route (`_motorDirection`/`_motorBridge`/`_applyBridge`/
`_motorIntentOf` beside B5's `_motorSpeed` in `src/board.js`), the solver-view
`_expandBridgeClampDiodes` beside `_expandMotorWindings`, the signed velocity /
`direction` state in `src/devices/dc-motor.js`, the doc header of
`src/devices/h-bridge.js`, `spec-updates/set-pwm.md` + `set-device-control.md`,
and `test/h-bridge-direction.test.mjs`. Measured first on an L293D bench (MCU
EN/IN1/IN2 -> h_bridge -> dc_motor): `direction` refused, so `set motor speed`
alone left IN1/IN2 undriven (a brake) at omega 0; dc_motor clamped omega at 0, so
driven backwards it sat still and no motor ever reported a direction; a disabled
output was open, so one EN-low on a spinning motor took 347 s of wall time per
100 ms and a 500 Hz PWM on EN 66 s per 40 ms. Now: forward/reverse/brake/coast by
the L293D truth table oriented by the motor's `a` lead; speed a PWM on the active
IN with EN held high (207-273 integrator attempts per 10 ms at 50 %, against
6712-7005 for the same duty on EN); a program that steers the inputs itself keeps
them and its speed goes to EN; one-pin motors accept forward and refuse reverse/
brake by name, unsteerable bridges and a coast with EN tied refused by name;
`velocity` signed, `omega` = |velocity| (forward bit-identical to master on PWM,
coast and the NPN + diode bench), `direction` forward/reverse/stopped; four
solver diodes per two connected outputs (first ms after EN-low: 20000-attempt
backstop -> ~150). A switched clamp inside the model was tried and rejected (it
cannot turn off at zero current: accuracy unmet at every release). 16 new tests;
mutations: verb not dispatched reds 8, clamp-at-0 5, no diodes 4, swapped leads
ignored 1, speed always on EN 6. Adjacent motor/PWM/device-control suites 306/306
(3 skipped as on master). Named, unchanged: gearmotor/dc_motor_encoder still
clamp at 0; a diode turn-off latches `minimum-step-accuracy-unmet`, as the NPN +
flyback bench already does (0.19 s wall per ms of PWM there).

2026-10-03 Finite bounded transient stream — DONE candidate, Codex bwcx `/root`.
Isolated /tmp/bwcx-board-stream-bounded-20261003, branch
lane/transient-bounded-stream-20261003, exact base
a22c0f0e951ca4cbd1af9c3afaa26ed4595a67fc. Four-path envelope: this entry;
src/board.js; new test/transient-bounded-stream.test.mjs; new
spec-updates/transient-bounded-stream.md. Add explicit one-shot finite chunked
capture with one native cumulative budget, <=200 synchronous provisional
observations, latched failures and existing measurement invalidation. Preserve
ordinary advance and existing two-argument bounded capture behavior exactly.
Keep20000 attempts/60001 solves/200 entries ceilings; no per-chunk allowance,
resume or unbounded/async stream. Prove actual chunked/default agreement,
independent RC behavior, later-chunk exhaustion, observer/reentrant failures,
endpoint and receipt authority, and isolated executable mutants with restoration.
Read-only1.2ms timed fixture at10us gives120chunks/665attempts/1933solves/
121entries under unchanged ceilings; this diagnostic is not API qualification.
No solver/model/profile/tolerance, CPU, other source path, CUI/Lite/package/pin,
workflow or deployment edits. Remotely merge claim before source changes;
one final exact-head CI/Harris set then guarded normal landing. CLI stays held.
Canonical claim6d4d39eb preceded source edits. New focused10/10 green:
native timed120-chunk capture, same-partition bit-exact agreement, independent
RC and ADP inrush120-point waveform/window mean at unchanged0.5uV/1uV bounds,
simultaneous current/KCL, all three hard stops, observer cancellation/async
refusal, latched caught reentrancy, malformed request and frozen final metadata.
Five executable mutants red with prototype restoration: each counter bypass,
caught failure latch removal and reset allowance per chunk. Prior adjacent
profile/scope/batch surface44/44 green including two actual ngspice probe cases;
final combined rerun and hosted exact-head qualification precede landing.
Initial new oracle used nonexistent sampleOriginNs and buffer capacity rather
than sample count; corrected to existing startTNs/count/paired storage, not
production physics or tolerances. No CUI/Lite adoption or deployment claimed.

2026-10-03 Whole-advance transient work budget — DONE candidate, Codex bwcx `/root`.
Isolated wt-board-adp-source-audit-20261003, branch
lane/transient-whole-advance-budget-20261003, exact base
744dcb8af2a72053c61ac740da05eb3f418732dc.
Four-path envelope: this entry; src/board.js; new
test/transient-whole-advance-budget.test.mjs; new
spec-updates/transient-whole-advance-budget.md. Add an explicit one-shot
advanceToBounded API for fresh zero-time captures; charge actual MNA solves,
adaptive attempts and integrator entries before executing work across all
device sub-intervals. Hard ceilings cannot exceed20000 attempts/60001 solves/
200 integrator entries. Return copy-safe actual receipt, throw named budget
failure and invalidate prior/partial/fresh analog observations; never fabricate
completion or retry a partially advanced capture. Default advanceTo and all
numerical/profile/model/tolerance contracts unchanged. Prove independent hard
stops for all three counters, timed ADP multiple intervals, bounded/default
bit-exact results, ordinary error identity, malformed/reentrant requests and
load-bearing guard/refusal mutants. No CPU/other model/CUI/Lite/pin/package/
workflow/deployment changes. CLI admission stays held until engine lands.
Canonical claim8c7c22c5 preceded edits. New focused suite10/10, no skips:
three counter-charge bypass mutants and one invalidation bypass genuinely red,
with prototype restoration; bounded/default scope storage, mean, endpoint and
ordinary status bit-exact for passive and timed captures. Direct OP/bias/test
solves charged too; getter budgets sampled once; existing incomplete-device
backstop cannot certify completion. Final combined adaptive/profile/budget
suite30/30 green, zero skips, including the safe-horizon boundary. One exact hosted CI/Harris
set then guarded normal landing; no default-path numerical or model change.
Forward audit found a public onChange listener could catch a budget refusal
and retain a false completed receipt (one actual solve, two caught refusals).
Failure now latches before throwing and the outer advance rethrows it; a public
listener regression and latch-removal mutant prove the correction. Prior
242386ce receipts do not qualify the replacement; cancel own old runs and
qualify one fresh exact-head set. Default listener swallowing remains unchanged.
Replacement focused12/12, zero skips; fifth executable mutant removes the
failure latch and reds the same public listener caller. The new observation
assertion uses meterVoltage (qualified acquisition), not raw nodeVoltage's
cached endpoint, which does not itself promise capture qualification.

2026-10-03 ADP7118 source/acquisition precision proof — DONE candidate, Codex bwcx `/root`.
Isolated wt-board-adp-source-audit-20261003, branch
lane/adp7118-source-acquisition-audit-20261003, exact base
3cf52d1dd8b77d8f4d39747f1002ed8c7206ffab. Three-path envelope: this entry;
test/adp7118-current-limited-startup.test.mjs;
spec-updates/adp7118-current-limited-startup.md. Persist independent RC proofs
across ideal/1ohm/4ohm VIN and bulk/partitioned acquisition, with separate
unchanged interactive/precision profiles and a real precision-bypass negative.
Read-only 36-run measurement found interactive maximum100.159microvolts,
precision maximum0.411microvolts, all native120-sample captures and local
accuracy gates satisfied. No production/model/solver/tolerance/work-budget,
other-device/GUI/CPU/package/pin/workflow/deployment edits; no universal accuracy
or vendor waveform claim. Existing tighter4ohm fixture assertions stay intact.
Canonical claim f1ae30b5 preceded test edits. Final focused suite14/14,
zero failures/skips:18 interactive and6 precision captures, each120 native
observations, plus two actual precision-bypass waveform negatives. Persisted
precision maximum0.408microvolts and mean maximum0.964microvolts; wider
interactive maximum100.159microvolts and mean maximum58.489microvolts.
Existing six model mutants remain red and registry restoration is verified.
One frozen exact-head CI/Harris set then guarded normal landing; no downstream
pin bump or deployment is necessary for unchanged production source bytes.

2026-10-03 ADP7118 current-limited startup envelope — DONE candidate, Codex bwcx `/root`.
Clean reused isolated wt-board-startup-context-claim-20261002, branch
lane/adp7118-current-limited-envelope-20261003, exact base
b2689a1f0a43b7566d89e9a240d3915e8469f176. Eight-path envelope: this entry;
src/mna.js lazy immutable actual-net inspection and opt-in pure final-solution
validation; src/devices.js those contracts; src/devices/power.js ADP7118 only;
new test/adp7118-current-limited-startup.test.mjs;
test/registered-nonlinear-currents.test.mjs inspection/validation authority;
new spec-updates/adp7118-current-limited-startup.md; existing
spec-updates/adp7118-soft-start.md mode-boundary pointer. Add separate explicit
startupModel:'current-limited-envelope', preserving default DC and existing
datasheet-envelope behavior. Admit fully bonded duplicate nets, direct SENSE,
open SS, static uncontrolled ideal EN source, positive parallel R/C load and
one static uncontrolled VIN source optionally behind one series resistor;
prove worst-case headroom, refuse foreign source injections/unsupported topology,
controls, prebias and dropout. Stamp clipped output and simultaneous VIN/IQ/GND
through qualified solve-local primitive; no previous-step input-current authority.
Independent analytic RC entry/release/waveform/mean and current/KCL, partitioned
advance, source refusal and mutations required. Generic diagnostic fixtures
10ohm/2.2uF and500ohm/22uF already accuracyMet=true within unchanged budget;
this is not production-model qualification. No Board/integrator/tolerance/budget,
CPU/workflow/package/pin/CUI/Lite/corpus/deployment or other-model changes.
Canonical claim lands before implementation; one final hosted CI/Harris set.
Canonical claim 6a57331f landed before production edits. The strict new mode
uses same-solve output/VIN/IQ currents; accepted-state diagnostics never select
the next matrix law. Lazy solver inspection refuses duplicate part/net IDs and
preserves actual MCU source multiplicity; a pure final-root hook guards prebias
without rejecting Newton guesses. Independent production scope proofs cover
120 observations each for sustained overload, inrush/release and linear control:
maximum errors 67.548/1.716/0.0505 microvolts, capture-mean errors
-10.202/-2.352/-13.273 microvolts. Actual accepted adaptive solutions preserve
the ceiling and simultaneous terminal KCL at 211 overload and 225 inrush points.
Independent unbounded-peak controls bracket the ceiling by +/-0.5 percent.
Six isolated production mutants red actual Board consequences, including stale
VIN authority before endpoint diagnostic repair; registry/dispatcher restored.
The complete focused startup/DC/primitive surface passes 52/52 without skips;
36 independent full legacy solver results remain bit-exact to the foundation
parent. Solver/integrator tolerances and work budgets are unchanged. No vendor
transient certificate, downstream adoption or deployment is claimed.
Final audit found that public getDeviceState returns live state: an added
drive could otherwise contribute extra output current without matching VIN.
The new mode now refuses additional state drives and mismatched/uninitialized
mode state, with public getter/restore regressions and a sixth load-bearing
mutant. Earlier 7222dc89 CI37098874966/Harris37098874961 greens qualify only
that superseded tree; the forward repair needs its own exact-head receipts.

2026-10-03 Registered nonlinear terminal-current authority — DONE candidate, Codex bwcx `/root`.
Clean reused isolated wt-board-startup-context-claim-20261002, branch
lane/registered-nonlinear-current-authority-20261003, exact base
6bcb1055f6ed8a345161c6ec916af642c266953b. Five-path envelope: this entry;
src/mna.js solve-local nonlinear registered current stamps, both convergence
arms, final companion/extraction/refinement authority; src/devices.js API
contract; new test/registered-nonlinear-currents.test.mjs; new
spec-updates/registered-nonlinear-currents.md. Foundation only: pure evaluator
returns terminal injections, Jacobian, exact piecewise region and voltage
residual normalization. Same-solve multiport current/KCL, clamp/knee crossings,
common-mode invariance, final extraction, protected hook authority, trial-state
isolation, current source scaling, explicit invalid/missing-terminal refusals,
and named load-bearing mutants. Legacy/no-primitive numerical path unchanged.
No ADP7118 or other model change, Board/controller/tolerance/budget edits,
CPU/workflow/package/pin/CUI/Lite/corpus/deployment edits. Two read-only design
audits identified the premature no-diode convergence arm and frozen-refinement
boundary; canonical claim 6c820aaf landed before implementation. Final focused
proof 10/10, zero failures/cancellations/skips. Five in-memory production mutants
red real Board callers: omitted convergence authority, stale current extraction,
legacy hook override, missed tiny-refinement region crossing, and omitted
accepted-companion restoration. Two authored fixture clamp mutants also red.
The adjacent 75/75 surface passed before the final schema-drift case; no summed
overlapping denominator. Independently cloned full legacy results on 36 fixtures
are exactly equal to the parent solver. Initial point/authority-key allocations
and companion scans remain lazy on the no-primitive path; solver voltage
tolerance, trust-step magnitude and iteration/work budgets are unchanged.
Boundary search never publishes an interpolated trial point as a solved root.
No ADP startup integration or source-stepping exercise is claimed. Frozen-head
automatic CI/Harris qualification remains the landing gate.

2026-10-02 Live solve exceptions and placeable meter availability — DONE candidate, Codex bwcx `/root`.
Clean reused worktree wt-board-duplicate-rail-current-20261002, new branch
lane/live-solve-fault-and-bench-availability, exact base
373c300ab53531ce525e843d2ae0deef97ee2cf7. Six-path envelope: this row;
src/board.js live-solve exception authority, sticky observer invalidation and
matching device-update validity; src/devices/bench-meters.js opt-in analog
measurement-state availability; existing test/vsource-ground-reference.test.mjs
and test/bench-meters.test.mjs; spec-updates/failed-solve-instruments.md.
Measured primed 1 V meter remains 1 after setControl makes a ground/self ideal
source inconsistent and solve throws; cache becomes null. Separate real singular
parallel-source fixture leaves placeable voltmeter reading=0 with failed solve.
Retain original exception identity/propagation, distinguish live from observational
OP/test-current solves, preserve successful zeros, ordinary digital/device callbacks
and physical meter loading. Prove null-cache controls, recovery, sticky histories,
real transient exceptions, unavailable reading/deflection, and named mutations.
No numerical/source stamp, current-sharing, tolerances, CPU, workflow/package/pin,
CUI/Lite/corpus/deployment edits. Both fixes qualify together before one adoption.
Focused final 40/40, zero skips. Adjacent scope/source/meter/OP/transient surface
164/164 before the final added matching-failed-device-result case; that new
case is included in the restored 40/40. No summed overlapping denominator.
Actual control and transient self-constraint exceptions retain their original
identity/message, invalidate old means and unobserved analog capture intervals,
and permit fresh readings only after successful MNA/closed-form/power-off recovery.
Observational explicit-DC refusal leaves healthy time-zero live readings intact.
All three analog bench devices expose available:false and reading:null; analog
needle deflection is null too. Recovery restores signed physical readings and
true zero; unchanged 10 Mohm loading/0.1 ohm burden and logic-probe gates pass.
Six isolated buildable mutations red and restored: omitted live exception
invalidation (6), missing sticky meter interval (1), missing sticky scope interval
(1), stale device state after throw (3), ignored failed-result validity (4), and
missing matching fractional device result (1). Unexpected solver-stamp exception
is rethrown by identity; unrelated recorder exceptions still propagate.
Exact source 9b9ebff4 qualified in CI 36977432739 and Harris 36977432742,
both terminal green. Concurrent master a9efdf36 independently qualified CI
36976452100/Harris 36976452087/Chip RTx 36976452061. Its CPU diagnostics,
independent tests and records change no package/src or required CI/Harris
workflow. Local forward merge passes 53/53, zero skips; qualified repair patch
SHA256 remains ba677316acef3fe4c407bfc79ed9acb60b141d8ca1a865ef6c650bb8005cf7ce.
Entire qualified and merged package runtime remains SHA256
c041236c666443948f0acbc86ad783bdc69ede047f5e6c86536260c16b228924.
These disjoint, independently green changes commute at the package boundary;
this is not a hosted receipt for the merge. Normal guarded FF follows; automatic
master runs are combined-tree alarms, not another identical-runtime gate.

2026-10-02 Failed live solve instrument refusal — DONE candidate, Codex bwcx `/root`.
Isolated worktree wt-board-duplicate-rail-current-20261002, new branch
lane/failed-solve-instrument-refusal, exact base
e56eff3d2065b508c765cb621b72e5efe2f947c3. Four-path envelope: this row;
src/board.js instrument-only named refusal and sticky capture validity;
existing test/vsource-ground-reference.test.mjs; new
spec-updates/failed-solve-instruments.md. Two independent parallel ideal
1 V sources reproduce converged:false with successful 0 V/0 A meter and
scope readings, including installed CUI batch/watch CLI. Precision refuses.
Do not solve arbitrary ideal-source cycles or invent current sharing. Protect
voltage/current meters, branch current and analog scope capture from explicitly
failed solutions, including matching fractional transient results and invalid
history intervals. Preserve valid zero, power-off current, digital channels,
unknown-current fallbacks on valid solves, general nodeVoltage consumers and
unrelated exception propagation. No solver/tolerance, CPU, workflow/package,
pin, CUI/Lite/corpus or deployment edits. Exact package adoption follows later.
Focused 22/22, zero skips; adjacent scope/meter/OP/transient surface 151/151
before adding the final real fractional-publication proof. Four isolated
buildable mutants genuinely red and restored: failed-solve guard (3 tests),
sticky meter interval (4 including earlier metadata coverage), scope validity
(3), and missing matching-result argument in real transient publication (1).
Actual CUI BW_BOARD diagnostic batch/watch now refuse before numeric output;
precision retains its existing cycle refusal. Scope-only also refuses, but
exposes the consumer's uncaught capture exception: fix that separately during
package adoption, not in this engine envelope. No installed/deployed claim.
One frozen automatic exact-head qualification precedes guarded landing.
Final adjacent surface passes 152/152, zero skips. Exact source 21481d64
qualified CI 36973086306 and Harris 36973086267, both green; hosted main
7911 total/7622 pass/0 fail/289 documented environment skips. Master f4deb08a
separately passed CI 36973146456 and Harris 36973146432. Its new native-clock
tools/tests and GPIO evidence do not change src, package metadata or required
workflows and never call the Board/instrument APIs. Forward merge preserves the
three-path repair patch SHA256
942101f63ec84f3b9c89a4c19ed89b565e1e2d04048f29f692d95afd5686b6a0
and the complete qualified package runtime hash
12ca8d699c369fce71f9641e2992f96b0f0a96bc326c649d1d98c6ff44cb5639.
Merged source plus both newly landed native-clock suites pass 75/75, no skips.
This documents behavioral commutation at the package boundary, not an exact
hosted receipt for the merge; automatic master runs remain combined-tree alarms.

2026-10-02 Duplicate supply-symbol current attribution — DONE, Codex bwcx `/root`.
Isolated worktree wt-board-duplicate-rail-current-20261002, branch
lane/duplicate-rail-current, exact base
dfeaadbdc2a3921d3b7a838079201455dff87685. Six-path envelope: this row;
src/mna.js duplicate-symbol availability and aggregate rail-current metadata;
src/board.js scoped refusal, railCurrent(netId) API and OP/cache propagation;
src/types.js those API contracts; existing test/rail-duplicate-symbols.test.mjs;
new spec-updates/duplicate-rail-current.md. Measured [A,B] 5 V aliases feed
1 kohm at 5 mA/0, reversed ordering gives 0/5 mA, with no availability warning.
Preserve one-row-per-rail solving and total delivery; refuse per-symbol current
for ALL duplicate participants, including allocated owner. Expose finite total
rail current explicitly rather than assigning it to an arbitrary label.
Prove 1/2/3/8 symbols and permutations, distinct rails, signs, zero load,
power-off, conflict refusal, OP/non-UIC cache, meter histories and mutations.
Keep known single-symbol readings and unrelated absent-current fallbacks.
No current-sharing physical model, source stamp/NR/tolerance changes, generic
rail-conflict solver rewrite, CPU/workflow, package/pin, CUI/Lite/corpus or
deployment edits. Prior source-current consumer closed at qualified f28050d.
Local proof: focused 14/14; adjacent/API 128/128, zero skips. Five isolated
buildable mutations red (owner/alias availability, aggregate sign, conflict
refusal, adopted-cache sign), sources restored. Current scope refuses before
writing a false alias sample; independent voltage acquisition remains usable.
Two constructed ngspice +/-5 V, 1 kohm controls agree with signed total delivery
and Ohm's law; not a corpus qualification. Existing unloaded-rail 1 pS numerical
shunt remains 5 pA at 5 V, explicitly documented rather than rounded away.
OP still returns conflict metadata; transient state adoption refuses it.
Hosted qualification follows on this frozen implementation head.
Initial CI 36963740075 was held: 7532 pass/1 fail/289 skips; sole failure was
inherited uncatalogued labwired-f0-timing.test.mjs, not rail behavior. Upstream
5752f200 fixed its census registration and landed in master db66b3b5. Forward
merge preserves all five lane source/spec/test diffs byte-for-byte (SHA256
6a62847b8aa3d0800e325c6348b4a6fbd97e7321e8d6f7ed3656f08d3621ffec).
Combined local rail/adjacent/API/census/clock-witness proof: 183/183, zero skips.
The first candidate's Harris green does not substitute for combined-head CI.
Qualified bef4b3bb: CI 36965389333, Harris 36965389249 and xv6 36965389373
all green; hosted main 7905 total/7616 pass/0 fail/289 environment skips.
Master f400df4f separately passed CI 36965792801/Harris 36965792796. Its
additional F0 evidence, parser test and default-off manual diagnostic workflow
have no engine/package/required-workflow changes or overlap with this lane.
Forward merge preserves the five-path patch SHA256 above AND complete package
runtime hash 0ab6495f8fb308c6ceda42e17a60ea8f30f52e4a5b764e67ce295cc2ecb5f6d4.
Merged rail/census/F0 tests pass 25/25, zero skips. Behavioral commutation is
proved at that runtime boundary; the added test reads only separate F0 tooling.
Normal guarded FF carries both green trees; automatic default-branch runs are
combined-tree alarms, not a claim that this merge already has exact-head CI.

2026-10-02 Indeterminate ideal-source current observers — DONE candidate, Codex bwcx `/root`.
Isolated worktree wt-board-indeterminate-current-20261002, branch
lane/indeterminate-source-current, exact base
6f693b077f1b712e4a484c3d789f21a152c866a4. Five-path envelope: this row;
src/mna.js explicit redundant-source current metadata in all return paths;
src/board.js scoped public current refusal, OP/cache propagation and sticky
meter history handling; existing test/vsource-ground-reference.test.mjs;
new spec-updates/indeterminate-source-current.md. Four ground/live ideal/
resistive controls prove raw absent ideal current becomes public/meter zero,
while determinate resistance gives 0.5 A and unrelated load remains 1 mA.
Actual installed precision CLI falsely succeeds with a zero-current reading.
Mark only omitted same-node ideal-source current, not every absent map;
preserve power-off, known zero, unknown/custom-device fallbacks and voltage
observation. Refusal must not register empty history or corrupt unrelated
meter/solve state; topology-induced failures remain sticky across capture.
Prove raw, instantaneous, repeated/mean, OP initialization and transient
observers plus finite-resistance controls and load-bearing mutations.
No current convention/tolerance, generic source cycles, parser/GUI, CPU,
workflow/package/pin, CUI/Lite/corpus or deployment changes. Prior source
adoption closed at qualified CUI 4eb8bc0 before this implementation claim.
Focused 17/17 and adjacent source/OP/non-UIC/current/meter surface 84/84,
zero failures/skips, retaining existing live ngspice controls. Five isolated
buildable mutants genuinely red and restored: suppressed public refusal (3),
lost all-ground metadata (2), lost initial-cache metadata (1), lost sticky
interval failure (1), premature failed-prime watch registration (1).
Power-on, determinate-zero restoration and netlist-reset recovery are covered;
unrelated recorder errors still propagate. Board/MNA restored blobs
10b40cb1a9d33869661c64c78a44bb14358ba635 /
5b522f288b7440ca1b9d387910174f4ae959f9ac. Diagnostic CUI BW_BOARD override
now exits 2 with Cannot read current and zero JSON bytes for the actual
precision self-short fixture; this is not package adoption or deployment.
One frozen automatic CI/Harris qualification precedes guarded normal FF.

2026-10-01 Resistive-source self-constraint — DONE candidate, Codex bwcx `/root`.
Reuse clean closed worktree `/mnt/volume1/code/lego/wt-board-source-constraint-20261001`,
new branch `lane/resistive-source-self-constraint`, exact base
`28dcfee95906f113899910d12a7a1704668e5759`. Five-path envelope: this row;
only finite-positive-internal-resistance same-node independent-source
allocation/stamp/zero-node handling in `src/mna.js`; existing
`test/vsource-ground-reference.test.mjs` and `test/operating-point.test.mjs`;
new `spec-updates/resistive-source-self-constraint.md`. Measured 5 V/10 ohm
short reports no ground current or 0.6 A on a 1 V node instead of 0.5 A,
and corrupts the unrelated supply current from 1 mA to 601 mA. Both old and
ideal-repaired engines reproduce; equivalent explicit-source/resistor ngspice
controls prove 0.5 A and 1 mA in both placements. Allocate the solvable
resistive row on ground and cancel same-node incidences without grounding
the live node; preserve ordinary distinct-node stamps and ideal-source guards.
Prove signed currents, KCL, all-ground, merged grounds, OP/live conventions,
power-off and current-limit compatibility; no invented ideal-short CC model,
generic cycles, source semantics, tolerance/budget, Board/CPU/workflow,
CUI/Lite package/pin or corpus changes. One exact hosted qualification.
Final focused/adjacent proof: 95/95 with zero skips, including four signed
ground/live Thevenin equivalent ngspice controls inside the existing OP gate.
Actual public meter means retain 0.5 A circulation and 1 mA unrelated load
across three advances; strict OP is observational and uses its documented
opposite terminal-current convention. Three isolated buildable mutants red:
lost resistive allocation (5), lost incidence cancellation (4), premature
zero-node return (2). Restoration syntax/hash/diff and focused 25/25 green;
MNA blob `6a75099a782bce11f412820a1cc5ee59d949c616`. No heating or ideal
zero-resistance current-limit short claim. Hosted qualification precedes FF.

2026-10-01 Independent ideal-source self-constraint — DONE candidate, Codex bwcx `/root`.
Isolated worktree `/mnt/volume1/code/lego/wt-board-source-constraint-20261001`,
branch `lane/ideal-source-self-constraint`, exact base
`fef791758182377cf7714d344d29f46d480d1d11`. Five-path envelope: this row;
only independent-source consistency/allocation in `src/mna.js`; existing
`test/vsource-ground-reference.test.mjs` and `test/operating-point.test.mjs`;
new `spec-updates/ideal-source-self-constraint.md`. Refuse nonzero ideal
voltage across the same solver-local net, including merged ground symbols
and zero-node circuits; omit valid zero redundant rows without grounding
a live node. Use existing waveform/DC/control voltage authority. Preserve
power-off, detached terminals, positive internal resistance/current limits,
ordinary source polarity/currents, caller netlists and strict OP state.
Require exported solver/public Board regressions and isolated guard,
allocation and early-return mutants. No general cycle solver, board.js,
waveform/parser, tolerance/work budget, CPU, workflow, package/pin, CUI/Lite
or corpus changes. User explicitly released this separate upstream task
while CUI scope-summary candidate bc98cd1 remains frozen for hosted CI.
That CUI candidate subsequently passed all four jobs of CI 36897790381 and
landed unchanged on master; no engine pin moved there. This upstream repair
passes 91/91 focused/adjacent tests with zero skips, including live ngspice
controls, current-limit, source polarity/KCL, waveform, OP, transient and meter
regressions. Three isolated buildable mutations genuinely red: removed
conflict guard (6), restored redundant live row (3), validation after the
zero-node return (1). A mutation-restoration duplicate declaration was caught
by the restored run, removed, and the final syntax/full focused surface rerun;
it is not a valid mutant result. Invalid public setNetlist now refuses during
its actual solve; valid zero-source OP remains observational and preserves 1 V.
One exact hosted CI/Harris qualification remains required before guarded FF.

2026-10-01 README refresh — DONE, Codex bwcx `/root`.
Clean reused worktree `wt-board-public-docs-20261001`, branch
`docs/readme-current-20261001`, base `fbadc8fc40c5fcba52573194e2b34fe13784bbb0`.
Envelope: README.md and this claim only. Current installation, public API,
capabilities and limits replace stale counts, benchmarks and campaign prose.
Preserve detailed historical evidence, source/tests, workflows, pins and packages.

2026-10-01 Public capability wording — DONE candidate, Codex bwcx `/root`.
Isolated worktree `/mnt/volume1/code/lego/wt-board-public-docs-20261001`,
branch `docs/public-capability-wording-20261001`, exact base
`1d64a30257fd43e0e937cf9e8575a9106a357e3b`. Docs-only three-path envelope:
this row, README.md user-facing capabilities/guest descriptions, ROADMAP.md
public boot milestone wording. Remove internal next-lane commentary and
promotion of guest media outside the distributable product. Preserve engine
source, tests, workflows, private artifacts, raw receipts and their historical
qualification limits. No package/pin or executable change.
README/ROADMAP no longer promote commercial guest media or prescribe an
internal next OS lane. Source-built guest results distinguish validation
from an included product image; no new compatibility or licensing claim.
Exact three-doc envelope and diff check verified; no test reads either
edited document. Historical technical receipts and sources are untouched.

2026-10-01 Constant analytic meter interval compaction — DONE candidate, Codex bwcx `/root`.
Isolated worktree `/mnt/volume1/code/lego/wt-board-meter-compaction-20261001`,
branch `lane/analytic-meter-compaction-20261001`, exact base
`66723aa09ce47765c453a929a427a7cbf5e0eaf2`. Four-path envelope: this row;
only meter publication/compaction in `src/board.js`; existing
`test/inductor-meter-integral.test.mjs`; and existing
`spec-updates/inductor-meter-integral.md`. Fresh ownership/range review finds
no competing meter block claim. CUI integral adoption is closed at 4abb34f.
Measured 700 watch ticks: 701 retained points, 493,500 actual numeric history
reads, versus two batch points; no wall-time speedup claimed. Coalesce only
identical analytic functions with unchanged left/right limit at the removed
point. Preserve clipped windows, physical/static power boundaries, frozen
parameters, first read, expiry/reset, sticky failures and hard capacity;
prove actual bounded history/read work and load-bearing mutations.
No adaptive-history compaction, MNA/solver/topology/tolerance/work-budget,
scope, source-waveform, CPU, workflow/census, package/pin, CUI/Lite, corpus or
deployment changes. Upstream exact qualification precedes normal guarded FF.
Focused and adjacent proof: 47/47, zero skips, including live ngspice.
Five isolated mutations red: disabled compaction (2), ignored power factor
(1 numerical mean failure), dropped static-limit guard (1), ignored frozen
parameters (1), lost first support point (11). Restored Board blob
`a0af069cf35713cd386ac757619578db923c160c`; diff check clean.
Paired identical 700-tick workload: 701 -> 2 points and 493,500 -> 4,200
indexed history reads; means -0.0000909456817667973 ->
-0.00009094568176679739 A. This is not a wall-time speedup certificate.
One automatic exact-head CI/Harris qualification remains the landing gate.
Initial 27b1d68f qualification was cancelled/disowned before completion:
mutation restoration left two new lines unindented; forward formatting-only
repair restores the intended style without changing the tested behavior.

2026-10-01 Analytic inductor meter integrals — DONE candidate, Codex bwcx `/root`.
Worktree `/mnt/volume1/code/lego/wt-board-inductor-meter-20261001`, branch
`lane/analytic-inductor-meter-20261001`, exact base
`dfc5d4b731f94355c320418ae4e1a2527778e07a`. Seven-path envelope: this row;
`src/source-waveforms.js` exact delayed/damped sine integrals; `src/board.js`
meter segment publication/read and a parameter-edit refusal only; existing
`test/meter-waveform-integration.test.mjs` protective refusal replacement;
new `test/inductor-meter-integral.test.mjs`; and new
`spec-updates/inductor-meter-integral.md`; plus only the new live-ngspice test
entry in `scripts/oracle-census.mjs` (scope expansion recorded before editing).
Preserve the direct topology,
endpoint solver, unwatched work counters, signed currents, window/expiry,
reset/power and bounded storage. Freeze interval parameters, refuse parameter
edits during an active analytic watch until reset, and prove clipped windows,
delay/damping/phase, polarity, caller schedules and negative mutations.
No MNA equations, topology expansion, tolerance/budget, scope, CPU, workflow,
package/pin, CUI/Lite, corpus or deployment changes.
Restored focused and adjacent tests: 42/42, zero skips; the new live ngspice
inductor mean comparison and both existing meter oracles actually ran.
Four isolated mutants red: wrong voltage integral kind (10), full rather than
clipped interval (1), reversed signed inductor current (12), and live rather
than frozen parameter descriptor (1). Board/source-waveforms restored blobs
`c884822bf33accabe1786006b4f9252b4f069bb8` /
`a6ef0993e95c6b16fc569c63d8e71728c4455d96`. Candidate contains this closeout;
one exact hosted CI/Harris qualification precedes guarded normal FF.
Initial source candidate `3d8545da` is superseded: census validation exposed
the new oracle test's missing `NGSPICE` override. Both initial automatic
runs were cancelled; the forward test-only repair honors that actual input.

2026-09-30 Meter waveform integration — DONE, Codex bwcx `/root`.
Isolated worktree `/mnt/volume1/code/lego/wt-board-meter-audit-20260930`, branch
`lane/meter-waveform-integration-20260930`, exact base
`f10f96fd9e18f6cd85e5d7042ee3c4a916c728dd`. Five-path envelope: this row,
only meter history/read/accepted-solution publication and the meter-aware
algebraic-direct eligibility condition in `src/board.js`, new
`test/meter-waveform-integration.test.mjs`, and new
`spec-updates/meter-waveform-integration.md`, plus the live-ngspice gate entry
in `scripts/oracle-census.mjs`. B5 is already merged by PR139;
this is its measured time-integral follow-up, not a duplicate actuator lane.
Nine read-only public-API checks show caller scheduling changes a 7 ms pulse
mean from the correct 2.142857 V to 0 V, while DC stays exact. Fix actual
accepted solve timestamps plus matching branch currents, piecewise-linear
continuous integration with left/right discrete edges, and meter-observable
algebraic source stepping. Preserve first read, 100 ms clipping, 2 s expiry,
PWM/DC/sign/reset/power semantics and unwatched endpoint efficiency. Existing
attempt limits stay fixed; failed transient work must refuse a meter mean.
Meter history is capped at 100,000 retained points; overflow refuses rather
than allocating unbounded storage or presenting a partial integral as valid.
No MNA equations, tolerances, scope/LED history, actuator routes, analytic
source-constrained-inductor shortcut, device/CPU, workflow, dependency/pin,
CUI/Lite, private corpus or deployment changes. The analytic inductor shortcut
remains an explicit separate meter follow-up, not a general accuracy claim;
its unchanged endpoint solver now gives a named unqualified-mean refusal.
Restored expanded regressions: 103/103, zero skips, including oracle census,
both live ngspice
integral comparisons, RC signed-current/charge checks, PWM, scope sampling,
profile limits and unwatched one-solve efficiency. Five isolated production
mutants red by named consequences: endpoint-only routing, outer-clock history,
stale branch-current cache, missing discrete left limit, and overwritten
same-time edge. An initially surviving same-time mutant prompted a new real
source-control regression; it now reds, with all mutations restored.
Forward final boundary repair retires expired samples before capacity checks;
strictly ordered capacity fixtures distinguish genuine overflow from a full
rolling window with space available after retirement. Removing retirement
reds the boundary test, and restored source hash is `16f0228619aa69c7e8790f782929f31daf424216`.
The earlier `b66a6835` CI/Harris/xv6 receipts were superseded. Final source
candidate `6af9ed90191d2eefc48d55c3158a84878f955d6a` passed exact CI
`36777084674` (7,150 total / 6,866 pass / 0 fail / 284 environment skips;
both new live meter oracles ran) and Harris `36777084785`. The successor
incorporates remote `3ee9f830`'s disjoint README-only update and this ledger
closeout; executable/source/test/provenance bytes are unchanged from the
qualified candidate. Guarded normal FF only, no repeated qualification for
identical code and no downstream adoption/deployment claim yet.

2026-09-29 RISC-V program-mode reset returns to the image entry — DONE candidate, Claude (Lite task C5, first item).
Worktree `/mnt/volume1/code/wt/c5-followups-board`, branch `lane/c5-riscv-reset`, base master
`5eeb4922`. Session `df930874-a977-40f8-996f-8689b428942c`. Owns this row, the ROADMAP E8
note it replaces, `RiscV32Machine.loadImage`/`_handOff`/`reset` in `src/riscv32-machine.js`
and `test/riscv32-debug-reset.test.mjs` (3 cases). Found by C4: `reset()` restarted at the
CPU's resetPc 0 with sp 0; an assembler image (textBase 0x1000) has no code there. Now
`loadImage` records the hand-off {entry, sp} and `reset()` re-applies it (pc, sp, the
argc/argv words) after the CPU reset. Convention, matched to z80/6502/i8086/avr8js and
rp2040's `resetToProgram`: a CPU reset, not a reload — registers, CSRs, privilege,
counters, TLB and decode cache to reset values, RAM kept (a mutated `.data` stays), devices
(CLINT, UART) keep state, mtime continuous; the SBI firmware's armed-timer flag clears.
Asserted: state after reset deep-equals a fresh load (pc, x, all 4096 CSRs, priv, halted,
retired, exitCode); `.data` kept across it; code rewritten behind the core runs after reset
(decode cache flushed); timing stats zero after reset and a rerun equals the first run with
caches + bimodal on (fresh, cold model — C4's stance). Red before the fix (3/3). Mutations
red, each alone: no hand-off on reset (3), hand-off without sp (2), without argv zeroing (2),
CSRs not cleared (1), `_firmwareInit` skipped (1), both decode-cache flushes removed (1),
timing model carried across reset (1).

2026-09-29 E8 timing models: retire trace, 5-stage pipeline, caches, predictors — DONE candidate, Claude (Lite task C4, first increment).
Worktree `/mnt/volume1/code/wt/c4-e8-board`, branch `lane/c4-e8-timing`, base master
`aeed114f` (C2's decode cache #141 already merged, so the core hook is on top of it).
Session `df930874-a977-40f8-996f-8689b428942c`. Owns this row, the ROADMAP E8 section,
`src/riscv32-trace.js`, `src/riscv32-timing.js`, `src/uarch-pipeline.js`,
`src/uarch-cache.js`, `src/uarch-predictor.js`, the two peek methods in
`src/riscv32.js` (`peekTranslate`, `peekRam` — never called by `step()`), the timing
methods of `src/riscv32-debug.js` (`setTiming`, `timing`, `resetTimingStats`, the
`extensions.timing` capability, the 50 K-instruction slice while timing is on), and
`test/uarch-{pipeline,cache,predictor}.test.mjs` + `test/riscv32-trace.test.mjs`
(53 cases). Design in ROADMAP E8 "What landed". Hand-derived cycle tables asserted
exactly; the cache against a brute-force reference access by access; FreeRTOS, RVC
and the S-mode (Sv32) kernel bit-identical traced vs untraced. Mutations red (14,
each alone, scripted): forwarding off (9 cases), no load-use (3), bimodal never
updates (4), gshare never updates (2), gshare without history (2), BTB without tag
(1), LRU->FIFO (6 cache + the pipeline conflict kernel), no dirty bit (15), evict
newest (11), mul/div latency ignored (1), free D-miss (3), peek via `_translate` (1),
instruction read after the step (1), interrupt records dropped (2). Hook cost: the
riscv-bench A/B on this branch's push (see the PR). Found, not fixed (not this lane's):
a program-mode debug-target `reset()` returns to pc 0, not the image entry.

2026-09-29 RV32 predecoded-instruction cache + fetch front — DONE candidate, Claude (Lite task C2, second increment).
Worktree `/mnt/volume1/code/wt/c2-linux-boot-board-dc`, branch `lane/c2-rv-decode-cache`,
base `0b281d81` + master `411982dc` merged in. Owns this row, the decode cache and fetch
front in `src/riscv32.js` (`_dcPages`/`_dcHas`/`_dcEpoch`, `flushDecodeCache`,
`_dcInvalidate`, the `_gen` fetch front), the flush calls in
`riscv32-machine.js` (`load`, `loadImage`) and `riscv32-debug.js` (`writeMem`),
`test/riscv32-decode-cache.test.mjs` and the master A/B step of
`linux-riscv.yml`. Design: per physical page, expanded instruction + epoch|length;
a one-entry fetch front (virtual page -> decoded page) valid while a generation
moved by every TLB flush, trap/xret, mstatus/menvcfg write and flush is unchanged
and the privilege matches. Core stores zero the <= 3 slots they overlap; FENCE.I
and host writes bump the epoch (O(1): Linux runs FENCE.I every ~130 K
instructions, and a first version that dropped the pages each time was 0.96x on
Linux); page-crossing 32-bit instructions are never cached. Measured on CI, same
runner, master -> this tree: Linux cold boot to the prompt, Node interleaved A/B
17.44 -> 23.06 MIPS (1.32x, A/A 1.00x; 3.90 s -> 2.93 s), Chromium 3.61/3.53/3.60 s
-> 2.52/2.46/2.49 s (run 36581830326); CoreMark 36.75 -> 44.49 MIPS, xv6 29.37 ->
40.31, xv6 A/B 1.35x (A/A 1.02x), ALU 41.20 -> 45.84 (run 36581830185). Box A/B:
Linux 1.29x, ALU 1.17x. Equivalence: the Spike lockstep gate (incl. riscv-tests
fence_i under Sv32, arch-test Zifencei) stays green, and the cached core rebuilds
the published Linux snapshot bit for bit (67.6 M instructions + four commands).
`test/riscv32-decode-cache.test.mjs`, 11 cases each also run uncached; mutations
red: no store invalidation fast (2) / slow path (1), slot range ignoring the
instruction 2 bytes before (1), FENCE.I without flush (1), `_tlbFlush` without a
generation bump (2), satp without TLB flush (2), no privilege in the front (1),
caching page-crossing instructions (1), `load`/`writeMem`/`loadState` without a
flush (1 each). Two bumps were removed as unreachable (a fetch-TLB fill cannot
evict the front's page while the pc is on it; the restore's own flush duplicated
`loadState`'s).

2026-09-29 RV32 whole-machine snapshot: the Linux lesson opens at the shell prompt — DONE candidate, Claude (Lite task C2).
Worktree `/mnt/volume1/code/wt/c2-linux-boot-board`, branch `lane/c2-rv-snapshot`,
base `cfacdf60`. Owns this row, `src/riscv32-snapshot.js`, the `saveState` /
`loadState` pairs on RiscV32 / RiscV32Machine / CLINT / PLIC / UART, the snapshot
functions in `src/riscv32-linux-session.js` (openLinuxSnapshot,
makeLinuxSnapshot, linuxSnapshotBase), the adapter's `linux.snapshot` and the
factory's opening of it, `scripts/riscv32-linux-snapshot.mjs`, the
`linux-snapshot` bench workload, `test/riscv32-snapshot.test.mjs`,
`test/linux-riscv/snapshot.mjs` + `snapshot-pin.env` and the snapshot steps of
`linux-riscv.yml`. Measured first (master `3f964432`, run 36533499176): cold boot
to the prompt 68.0 M instructions, Node 3.87-4.02 s, Chromium 3.54-3.72 s; the
Lite lesson is slower still because the adapter spends <= 10 ms per frame.
Snapshot: RAM per 4 KiB page as zero / same-as-boot-image / literal (2089
literal pages), 8,585,586 B raw, 2,006,204 B gzip-9, raw sha256 `1972e440…`,
gzip `7b82fc38…` — the same bytes on the box (Node 20) and CI (Node 22, run
36576659198); published on brickwright-media-lab `media/riscv32-linux-v1` at
`07132874` beside the kernel (it holds kernel/BusyBox memory, so it is GPL like
them). Opening it (gunzip, media sha256s, boot image, restore) takes Node
0.116-0.122 s, Chromium 0.048-0.053 s on CI. Equivalence on CI with the real
kernel: a cold boot run to the snapshot's 67,571,000 steps in one run saves
byte-identical; save(restore(S)) == S; `ls /`, `echo`, `cat /proc/cpuinfo`,
`uname -a` on the cold-booted and the restored machine give byte-identical output,
instruction count (75,571,000) and final state. Mutations (box): dropping the
CLINT, PLIC, UART, SBI-timer or TLB restore each reds that gate (PLIC also hangs
uname); dropping the zero-page fill does NOT (no page is zero at the prompt yet
non-zero at boot), so `test/riscv32-snapshot.test.mjs` builds that state and
reds it. The TLB is saved rather than flushed: Linux clears PTE.A without an
sfence, so a flushed TLB could diverge later.

2026-09-29 Actuator intent through the pin, servo calibration, averaged meters — DONE candidate, Claude (Lite task B5).
Worktree `/mnt/volume1/code/wt/b5-pwm-followups-board`, branch `lane/b5-pwm-followups`,
base `93185447`. Owns this row, `setDeviceControl`'s motor-speed/servo-angle
routes, `_mcuPinsDriving`/`_drivingPin`/`_motorSpeed`/`_servoPulse` and the meter
watches (`meterVoltage`/`meterCurrent`) in `src/board.js`, `servoCalibration` and
the `signal` field in `src/devices/servo.js`, the typedefs in `src/types.js`,
`spec-updates/set-pwm.md` + `set-device-control.md`, the servo cases in
`test/pwm-duty.test.mjs` and `test/actuator-intent-and-meter-mean.test.mjs`.
Measured first: `setDeviceControl(motor, 'speed', N)` was refused ("has no
simulator action"), so Lite's devices `set motor speed` did nothing; `angle` set a
servo target with no pulse, so the canvas said "no signal"; the servo default
calibration was 1000..2000 us while every driver that reaches it emits 500..2500
us (a 45-degree program read 0, a 0-degree one was ignored); a meter on a 25 %
PWM net read the instant (0 or 4.94 V). Now: speed N = N % duty (clamped 0..100)
by setPwm on the MCU pin found by walking the drawn netlist (through base
resistor/driver transistor/H-bridge, rails stop it; ambiguity and absence refused
by name) — same omega as setPwm on the pin, bit for bit; servo angle also sends
the 50 Hz frame the servo decodes (0/45/90/180 within 0.5 degree); default
calibration 500..2500 us; `meterVoltage`/`meterCurrent` = 100 ms mean (25 % PWM
reads the duty-weighted mean to 1e-9; DC reads exactly nodeVoltage/branchCurrent).
10 new tests; mutations: no motor route reds 4, no servo pulse 1, old 1000 us
calibration 1, instantaneous meter 2, no meter recording 2. Motor `direction`
stays refused (needs an H-bridge IN-pin mapping). No solver or CUI edit.

2026-09-29 Driven PWM: setPwm switches the pin, so analog outputs follow duty — DONE candidate, Claude (Lite task B1).
Worktree `/mnt/volume1/code/wt/b1-pwm-duty-board`, branch `lane/b1-pwm-duty`,
base `d29c3482`. Owns this row, `setPwm`/`getPwm` and the advanceTo edge split in
`src/board.js`, the typedef in `src/types.js`, `spec-updates/set-pwm.md`, the
ngspice census gate entry, `test/pwm-duty.test.mjs` and
`test/pwm-duty-ngspice.test.mjs`. Measured first: the emulated-timer routes
already carried duty as edges (avr8js `analogWrite(9, 64)` into 220 R + red LED
= 25.1 % of full-on; motor speed and servo angle followed too). The hosts with
no timer could not: the stc12 drivers' guarded `b.setPwm` hit no method (silent),
and the MakeCode bridge / micro:bit+ drove `pct >= 50` (25 % = 0.000 mA dark,
75 % = 12.549 mA full). `setPwm(pin, percent, {hz, pulseUs})` now makes the board
switch the pin itself at real edge times inside advanceTo (true switching, not a
duty x V average, which reads a 25 % red LED dark): 25 % = 3.137 mA = 25.00 % of
full-on. LED, motor and servo are held from real AVR (Timer1) and Pico (PWM
slice) programs and from setPwm, 41 tests; ngspice PULSE transient agrees on
duty linearity to < 0.002 % of full-on (absolute -0.66 % = the DC LED model, same
at 100 %). Mutations: duty forced to 1.0 reds 14 (+ the ngspice gate), ignoring the
PWM in advanceTo reds 12, an instantaneous ledBrightness reds 13, dropping avr8js's / rp2040js's
advance-before-edge reds 9 each. No solver, device-model, CUI, Parts, 386 or
workflow edit.

2026-09-29 micro:bit board model: GND/3V pads are real supply pads — DONE candidate, Claude (Lite task A1).
Worktree `/mnt/volume1/code/wt/a1-microbit-gnd-board`, branch `lane/a1-microbit-gnd`,
base `3f964432`. Owns this row, `src/devices/board-kinds.js` (registration of
`microbit` and `microbit_breakout` only) and `test/makecode-boards.test.mjs`.
Root cause: `registerBoardKinds()` registered calliopemini/CPX/PyBadge but never
`microbit`, so bw-circuit-ui's `engineKindFor` collapsed the micro:bit to the
generic `mcu` surface. Reproduced on `3f964432`: P0 (setPin high) -> 220 R ->
LED -> the micro:bit's own GND pad measured 0.000 mA with every node at 5.000 V.
Both kinds are now `boardModel`s at 3.3 V with `3v`/`3v_l`/`3v_r` -> 3v3 and
`gnd_l`/`gnd_r` -> gnd roles; the same loop measures 5.880 mA with P0 at
3.153 V and the GND pad at 0.0006 V, identical to the Calliope. Mutations:
dropping the `microbit` registration reds 7 (the A1 loop reads "GND pad 5.0000 V
is not a ground"), dropping its `3v` role reds 2, dropping the breakout's
`gnd_r` role reds 8. Current ratings untouched (`microbit` stays bw-parts'
not-yet-rated row). No solver, CUI, Parts, 386 or workflow edit.

2026-09-27 AD8602 physical/package-neutral dual rail-to-rail op-amp model — DONE candidate, Codex `/root`.
Isolated worktree `/tmp/wt-bwcx-ad8602-board`, branch `lane/ad8602-model`, claim
base `6ec8da77b82cb842f0c9b16ebc43436b65566aab`. Distinct `ad8602` R-8 physical
and `ad8602_channel` package-neutral identities retain the exact eight/five
terminal contracts, two independent shared-rail channels, honestly high-Z
inputs, 2.7 V minimum supply, rail-to-rail common mode, guaranteed 1 mA output
envelope, typical 80 V/mV gain, 8.4 MHz GBW and 6 V/us slew. The maximum budget
is 3 mA for the dual and 1.5 mA for one logical channel; the datasheet headline
750 uA is correctly treated as typical rather than maximum. Focused AD8602 plus
unchanged AD8541/LT1678 coverage passes 20/20. Gain, slew and bandwidth mutants
each make their named behavioral proof red. The external macro-model remains a
downstream blocker; no proprietary payload, generic op-amp rewrite, unrelated
solver/parser/device/CPU change, or transistor/noise/distortion equivalence claim.

2026-09-27 AD8541 physical/package-neutral rail-to-rail op-amp model — DONE candidate, Codex `/root`.
Isolated worktree `/tmp/wt-bwcx-ad8541-board`, branch `lane/ad8541-model`, exact
base `eddc5f8b295a575056817f31856699febe06ef9d`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused AD8541
test. Add one manufacturer-bounded R-8 physical contract and a separate
five-terminal package-neutral source contract: 2.7 V to 5.5 V operation,
rail-to-rail input, guaranteed loaded output envelope, finite gain, 1 MHz GBW,
documented slew and maximum supply budget. Preserve `AD8541.lib` as a named
downstream source-model substitution blocker; no proprietary model payload or
claim of transistor/noise/distortion equivalence. Prove exact physical/logical
terminals, power refusal, finite gain, feedback, common-mode/output bounds,
slew and bandwidth with independent mutations. No generic controller, solver,
other device, face/art, importer/exporter, corpus, workflow, package pin, CUI,
Parts or Lite edit.
Implemented the Rev. H bounded card: the exact R-8 physical order and a
separate five-terminal source identity, 40 V/mV typical finite gain, 1 MHz
gain bandwidth, 0.92 V/us slew, 1 mV typical offset, guaranteed 2.7 V minimum
supply, rail-to-rail common mode, and the guaranteed 125 mV loaded output
floor at 1 mA through a conservative 100 ohm output. The unspecified
differential resistance remains high-Z and the 85 uA maximum-temperature
supply budget is explicit. Focused AD8541 plus adjacent unchanged
precision/current coverage passes 51/51. Independently changing gain
40k->20k, slew 0.92->9.2 V/us, or bandwidth 1->10 MHz makes its named
consequence red. The proprietary source macromodel remains outside this card.
Exact-head hosted CI/Harris remain the landing gates.

2026-09-27 LT1678 physical dual precision op-amp model — DONE candidate, Codex `/root`.
Isolated worktree `/tmp/wt-bwcx-lt1678-board`, branch
`lane/lt1678-dual-model`, exact base
`bb51e5fb594e7f2ce940bde78fb6775cce38002b`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused LT1678
test. Add the manufacturer-bounded shared-rail two-channel SOIC-8 contract and
a separate package-neutral five-terminal source channel: finite open-loop gain,
20 MHz gain bandwidth, 6 V/us slew, honestly high-Z differential inputs because
the specified 2 GOhm value is common-mode resistance, 3.1 V guaranteed minimum
supply, asymmetric common-mode/output limits, independent channels, and the
whole-package supply budget. Preserve the proprietary LTspice macro-model as a
named downstream substitution blocker; this bounded native card is not a claim
of transistor-level or numerical equivalence. Prove exact terminals, physical
versus logical identity, both shared-rail channels, power refusal, finite gain,
common-mode/output limits, slew, and bandwidth with independent mutations. No
generic op-amp, solver, other named device, face/art, importer/exporter, corpus,
workflow, package pin, CUI, Parts, or Lite edit.
Implemented the shared-rail SOIC-8 dual plus its separate package-neutral
channel: 7 V/uV typical gain, 20 MHz gain bandwidth, 6 V/us slew, 20 uV
typical offset, 100 ohm open-loop output resistance, guaranteed 3.1 V minimum
span, conservative +/-15 V common-mode and loaded rail-to-rail output bounds,
and a 9 mA whole-package budget. The 2 GOhm common-mode resistance does not
become a false differential stamp. Focused LT1678 plus adjacent unchanged
precision/current tests and independent channel/slew/bandwidth mutations are
the exact-head qualification surface; the proprietary source macromodel stays
explicitly outside the native card.
The first downstream clean install exposed the controller's new passive-beta
guard stranding an unloaded OP747 follower at -0.96 V: a numerically noisy
unity factor just above one was discarded instead of bounded. The forward
repair clamps any positive measured passive factor to one and adds the exact
four-channel unloaded regression; restoring the discard makes that proof red.

2026-09-27 OP27 real precision op-amp model — DONE candidate, Codex `/root`. Isolated
worktree `/tmp/wt-bwcx-op27-board`, branch `lane/op27-real-model`, exact base
`15f969cc755f41df594b5193c0ee50ebc8477672`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused OP27
test. Add the manufacturer-backed single-amplifier PDIP-8 electrical contract
through the existing precision-op-amp controller: 1.8M typical open-loop gain,
8 MHz gain bandwidth, 2.8 V/us slew, offset, supply/common-mode range, and
the guaranteed 600-ohm loaded swing. The data sheet specifies common-mode,
not differential, input resistance, so this card keeps the inputs high-Z
rather than laundering the 3 GOhm common-mode figure into a differential stamp.
Offset-null pins stay physical and explicitly unmodelled. Prove exact
terminals, power refusal, finite gain, feedback, both loaded swing directions,
slew and small-signal response, with independent gain/slew/bandwidth mutations.
No generic op-amp, solver, other named device, face/art, importer/exporter,
corpus, workflow, package pin, CUI, Parts, or Lite edit.
Implemented the Rev. H bounded card: 1.8M open-loop gain, 8 MHz GBW,
2.8 V/us slew, 10 uV typical offset, 70 ohm open-loop output resistance,
the +/-11 V common-mode guarantee, and a 600-ohm loaded output above the
guaranteed +/-10 V floor. The focused OP27 plus unchanged OP07/analog/current
surface passes 49/49. Independently changing gain 1.8M->0.9M, slew
2.8->28 V/us, or bandwidth 8->80 MHz makes its named consequence red.
Exact-head CI and Harris qualification remain the landing gates.

2026-09-27 OP07 real precision op-amp model — DONE candidate, Codex bwcx. Isolated
worktree `/tmp/wt-bwcx-op07-board`, branch `lane/op07-real-part-v2`, exact base
`58db46525805505be2e8019e365ce78433d76929`. The implementation was replayed
without source/test drift after the disjoint stock-xv6 series advanced master.
Owns this row, `src/devices/analog-amps.js`, `src/current-ratings.js`, one
focused OP07 test, and the disjoint `.github/workflows/x86-xv6.yml` forward
repair required when the replayed current-master workflow failed the existing
external-input and literal-action pin gates. Add the manufacturer-backed
single-amplifier DIP-8 electrical contract
using the existing precision-op-amp controller: finite gain and differential
input resistance, input offset, dual-supply/common-mode and loaded output
limits, 0.6 MHz-class response, and 0.3 V/us slew. Null pins remain present
and explicitly unmodelled. Prove exact terminals, power refusal, feedback,
finite open-loop gain, both swing directions, slew and small-signal response,
with independent mutations of gain/slew/bandwidth. No generic op-amp, solver,
other named device, face/art, importer/exporter, corpus, workflow, package pin,
CUI, Parts, or Lite edit. The inherited workflow repair changes no xv6 input:
it fetches the same full xv6 commit without a moving-ref clone, verifies the
resolved HEAD, and pins the three existing Actions to their full revisions.
Implemented the OP07C typical bounded card from Analog Devices Rev. G: 400
V/mV large-signal gain, 33 MOhm differential input, 60 uV input offset, 60
ohm output resistance, +/-13 V guaranteed common-mode envelope and loaded
output held inside the +/-12 V floor at +/-15 V supplies, operation down to
+/-3 V, 0.6 MHz response and 0.3 V/us slew. The conservative supply budget is
5 mA from the 150 mW OP07C maximum at +/-15 V. Focused OP07 plus unchanged
precision/analog/current-rating coverage passes 59/59. Independently changing
gain 400k->200k, slew 0.3->3 V/us, or bandwidth 0.6->6 MHz makes its named
numerical assertion red. Exact-head hosted CI/Harris remain the landing gate.

2026-09-27 LT1763 physical DC model — DONE, Codex bwcx. Isolated worktree
`/tmp/wt-bwcx-lt1763-board`, branch `lane/lt1763-model`, base `d009a4f7`.
Owns only `src/devices/power.js`, a focused LT1763 test, and this ledger row:
real package terminals, fixed/adjustable feedback, shutdown, input range,
dropout/current limit and full-device KCL. Excludes physical artwork, CUI/Lite
pins, transient bypass/noise/thermal behaviour, and every other regulator.
Implemented the SO-8 lead contract and bonded ground pins; fixed and adjustable
feedback; 1.8V..20V input refusal; SHDN hysteresis; load-dependent 130mV..300mV
typical dropout; the guaranteed 520mA current-limit floor; the six-point typical
ground-current curve; shutdown current; and eight-terminal KCL. Focused old/new
power and source-once coverage is 18/18; dropout, threshold, limit and
ground-current mutations each fail their independent consequence assertion.

2026-10-02 ADP7118 internal soft-start envelope — DONE candidate (hosted pending), Codex bwcx `/root`.
Isolated wt-board-adp7118-soft-start-20261002, branch
lane/adp7118-soft-start-20261002; exact base
6ba28adc1450a7553450ae09992b6b3f9eb01749. A concurrent evidence-only
landing was merged before claim publication. Expanded six-path envelope: this row,
src/devices/power.js ADP7118 only, test/adp7118-soft-start.test.mjs, and
spec-updates/adp7118-soft-start.md, plus src/board.js opt-in accepted-transient
callback provenance and src/devices.js documentation of that optional contract.
Expansion anchored at exact current master c8119b99c0ec3ff4e57c617337e91038431eb993:
independent audit reproduced startup stamp bookkeeping mutation during the
explicitly read-only biasPointVoltages query. Keep stamps pure; pass the actual
accepted-transient provenance through the fresh read callback for opt-in models.
Existing callback arity and non-opt-in readers must remain unchanged. Prove
cloned-state nonmutation plus unchanged next trajectory, actual callback context,
ordinary device compatibility, existing startup/CLI/mean proofs and mutations.
Prior e1a52728 landing is held; no consumer adoption while this defect remains.
Forward pure-stamp repair now removes both stamp bookkeeping fields and uses
the opt-in read callback context at accepted transient substeps. The bias-query
regression was red before repair and now preserves full state and the next
trajectory. Existing four-argument callbacks/non-opt-in read shape are proved
unchanged. Final combined focused surface: 42/42, zero skips; seven Power
mutants plus one real Board-dispatch mutant red with restoration. The actual
CLI retains 120 accurate scope observations (0.051 uV maximum analytic error)
and a capture-window mean within 13.3 uV; reactive overload exits 2 with named
refusal and no numeric output. All 21 cloned default snapshots remain exactly
equal to the parent. Expanded claim published at 8c2c16e2, merged into this
candidate; replacement exact-head hosted qualification remains pending.
Further caller audit reproduced a caught reactive startup refusal leaving a
numeric partial meter/scope capture and accuracyMet:true. e237705b landing is
held too. The existing six-path envelope now includes narrowly invalidating
live observers on an opted-in accepted-transient device-update refusal and
marking the existing transient status unsuccessful, while rethrowing the
original exception. Prove caught-error identity, stale/fresh meter and scope
refusal, status honesty and intentional-reset recovery; preserve ordinary
callbacks, observational queries and unrelated exceptions. No solver change.
Caught-refusal forward repair is now locally complete: original error identity
is preserved, existing observer invalidation refuses old/fresh meter and scope
reads, and device-update-refused status takes precedence even before any
completed advance. Ordinary callbacks retain previous semantics. Two new
regressions red before repair; three added executable observer/status mutants
red with restoration. Expanded adjacent surface passes 85/85, zero skips;
all eleven mutations red. CLI analytic waveform/mean and 21 exact cloned
legacy snapshots remain unchanged. e237 CI/xv6 cancelled; its Harris green
is historical only. Claim aa92959d merged; new hosted qualification pending.
Add explicit opt-in startupModel:
'datasheet-envelope' for fixed 1.2–5 V/open-SS configurations. Preserve legacy
DC behavior by default. Interpolate a bounded delayed single-pole envelope
through Rev.H typical EN-to-10% (80 us) and EN-to-90% (380 us) anchors;
label interpolation rather than a vendor/transistor macromodel certificate.
Prove timing, monotonicity, enable/UVLO restart and hysteresis, actual output
capacitor/KCL/current-ceiling controls, conservative named unsupported modes,
scope capture and caller-consequence mutants. No scheduler, integration formulas/budgets,
global tolerance, other regulator, CPU, workflow/dependency/pin, CUI/Lite or
corpus edits. External CSS, adjustable/noise-reduction networks, noise/PSRR,
temperature and overshoot/loop-stability qualification remain excluded.
Initial focused surface passed 32/32, zero skips: eight new startup/mutation
tests and existing ADP7118/LT1763/ADP151/scope controls. Four executable
in-memory production mutants each red their real caller consequence; registry
restoration and unchanged source bytes asserted. Default path independently
matches the exact parent in 21 cloned full-state/current/voltage snapshots
over three loads, EN hysteresis/shutdown/restart and VIN dropout/UVLO changes.
New-mode regressions exposed DC-controller preload and current-limit windup;
opt-in initial command reset, forward-current actuator bound and anti-windup
close both without altering the default branch. External/prebiased startup
remains explicitly refused, not an accuracy success. Subsequent actual CLI
capture exposed minimum-step-accuracy-unmet at about 70.011 us: the apparently
correct ramp is NOT transient-qualified and the voltage meter refuses it.
Two new mandatory accuracyMet assertions reproduce this red in the direct
timing and scope tests (0/2 pass). The old 32/32 checked endpoints/history but
omitted this authority; it is not sufficient evidence for landing. A matching
legacy-DC capacitor CLI control also refuses its meter, so startup is not
claimed as the sole cause. Harris 37027443304 passed on initial 7a1e96d5;
queued CI 37027443204 was cancelled after discovery, not treated as green.
No unchanged rerun, tolerance relaxation, main landing or consumer adoption.
Repair the device/transient boundary and prove actual CLI scope plus voltage
meter accuracy before requalification. Global solver changes remain outside
this envelope and require a separately measured scope/ownership decision.
Forward device-only repair now evaluates the interpolation at actual MNA time,
posts its exact nanosecond corner, and keeps continuous updates from restarting
integration. A 10 us periodic wake fits the unchanged 200-deadline limit for
the complete envelope. Non-reactive current limit uses a real Norton stamp;
reactive overload/high-inrush transitions explicitly refuse pending a separately
scoped nonlinear solver stamp. Direct SENSE is mandatory in this opt-in mode.
Final focused 34/34, zero skips, includes retained accuracy assertions, actual
deadline budget, both reactive-limit refusals, 120 closed-form RC scope checks
and a capture-window voltage-meter integral. Six isolated executable mutants
red and restore the registry/source. Default 21 cloned state/current/voltage
snapshots remain exactly equal to the parent. Actual CUI checkout CLI capture
returns accuracyMet:true with 120 samples: max analytic scope error 0.051 uV,
meter mean error 13.3 uV (4.156958 V versus 4.156971 V). This is diagnostic
BW_BOARD override evidence, not installed adoption or vendor-SPICE agreement.
Reconcile current master and qualify the frozen replacement once before landing.

2026-09-19 Harris route evidence documentation — DONE, Codex Sol. Isolated worktree
`/mnt/volume1/code/wt/astra-harris-route-docs`, branch `lane/harris-route-docs`.
Owns documentation-only corrections in `docs/HARRIS-COMPILED-NETS.md` and
`docs/SST286-RUNNER.md`: distinguish reference/compiled wired DOS, Harris semantic
and hybrid routes, and independent fast286 evidence. No implementation, package
pin, private transcript, or new software-proof claim.
Corrected the dated compiled-DOS status without rewriting its history; added a
five-route evidence table, exact public receipts and local DOS input provenance.

2026-09-21 inferred part params say what the engine reads — DONE, Claude Opus 5
(lego session). Isolated worktree `/mnt/volume1/code/wt/board-infer-params`, branch
`lane/inferred-part-params`, base `78089d5d`. Owns two `src/infer-netlist.js`
emissions and their tests. MEASURED by sb3-creator's `circuit-params-are-read`
gate against this engine: (1) the inferred `sevenseg8` carries
`params.commonAnode`, while `devices/a2-displays.js` reads `params.common` and
tests it with /anode/i — so a COMMON ANODE display declared in a program is
inferred as common cathode and the declaration does nothing; (2) the same gate also reported
`led.vf` inert, which this lane MEASURED to be the gate's own site ranking
rather than an engine fact — it preferred `circuit.json` as a proxy for
"authored", and 26 rebuilt examples had made that file a generated bench. That
half is fixed in sb3-creator's gate; nothing about `vf` moves here. No device model, solver or other inference changes.
Landed: sevenseg8 now emits `common: 'anode'|'cathode'` and the new
`test/infer-declared-params.test.mjs` drives registerSevenseg8's own init() with
what is emitted rather than asserting a spelling. Reverting the emission reddens
both cases. The seven infer and validate suites pass 101/101.

2026-09-30 DONE candidate — `/root` (Codex bwcx), fractional solver-time scope samples.
Worktree `/mnt/volume1/code/lego/wt-board-scope-fractional-20260930`, branch
`fable/scope-fractional-sample-times`, exact base
`8543de2965f8deb98d61dd1b724eaa46eddcd4fe`. Own this paragraph,
only scope sample-time publication/interpolation/history in `src/board.js`,
`test/scope-fractional-time.test.mjs`, `docs/SCOPE-SAMPLING.md`, and only the
ngspice gate list in `scripts/oracle-census.mjs` (register the new live check).
Measured on the pinned consumer: 1x/10x high-impedance RC pulse captures fail
unchanged microvolt comparison; precision still has isolated 7.58/16.45 uV
sample errors. Publication rounds a fractional-nanosecond solver instant and
can flush a sample before its authored time. Preserve the actual solve timestamp
for sample readiness/interpolation. Early flush also skipped the existing sample
barrier: the measured precision fixtures restore 4/14 attempts, so work equality
is not claimed for corrected samples. Preserve integration algorithms, LTE,
profiles, source functions, envelope/digital and integer-only sampling behavior.
Prove an early-rounded synthetic point refuses to flush, interpolation between
two fractional instants, both real probe RC analytical waveforms, local work and
named defect-restoring mutations. No MNA/solver, devices, emulator, dependency
pin, CUI/Lite, corpus, workflow or unrelated source changes. The canonical
Board checkout's existing merge conflict remains untouched.
Restored expanded verification: 76/76, zero skips, including 800 live ngspice
observations and their independent analytical controls. Four isolated mutations
red by the intended assertion: dropped publication timestamp (both probe
waveforms), premature readiness, rounded interpolation, and stale control-edge
history. All restored before final verification. Hosted qualification pending;
no pinned CUI/Lite consumer adoption is claimed.

# Who is doing what in bw-board — claim before you start, release when you finish

2026-09-28 DONE candidate — root Codex: exact source-constrained inductor endpoint path,
isolated worktree `/mnt/volume1/code/wt/board-source-constrained-inductor`, branch
`lane/source-constrained-inductor-direct`, exact base
`98808922c7e4ddcc8ae6155b636a5f02bafa825e`. Owns this row, the exact SPICE-SINE
derivative in `src/source-waveforms.js`, the strict classifier and endpoint evaluator
in `src/board.js`, and focused tests. Exact ADI row 5158 completes all 100 requested
nonzero endpoints with 100 analytic attempts, zero MNA solves, exact sine current,
exact L*dI/dt voltage (including derivative zero crossings), and exact terminal KCL.
Only one ideal inductor and one ideal SPICE-SINE current source across the same
grounded two nets is admitted; loads, scopes, devices, other waveforms and extra
parts remain adaptive. Focused and adjacent coverage passes 54/54. Independently
zeroing the derivative, dropping the exact part-count guard, or ignoring polarity
reds a named consequence. No tolerance/profile/budget change, generic symbolic
reduction, scope interpolation, CUI pin, corpus/workflow/docs, or unrelated device
change.

2026-09-28 DONE candidate — root Codex: transient selective-shunt correction, isolated
worktree `/mnt/volume1/code/wt/board-transient-selective-shunt`, branch
`lane/transient-selective-shunt`, exact base `c77f3d324f45836a35a7b3836f587db21756b31b`.
Owns this row, the transient invocation of the existing matrix-derived selective
node-shunt mode in `src/mna.js`, and its focused test. The exact ADI row 5158
ideal-inductor/SINE-current topology no longer sees the numerical blanket shunt
become a physical 1 ps time constant: its first 30 ms remains qualified and its
current and voltage agree with the exact sine and derivative. A genuinely empty
matrix row proves the fallback shunt remains load-bearing. Focused transient,
inductor, non-UIC and PULSE coverage passes 44/44; restoring the blanket shunt
reds the row-5158 consequence while the floating-row control stays green. The
separate near-current-extremum derivative-cancellation failure remains honestly
open and is not hidden by a tolerance, floor or budget change. Junction GMIN, DC
refinement, profiles, ceilings and source semantics are unchanged. Excludes
Board/CUI package pins, other continuation, importer/corpus/workflow/docs, and
unrelated devices.

2026-09-27 DONE candidate — root Codex: ADA4522-1 bounded op-amp model, isolated
worktree `/tmp/wt-bwcx-ada4522-board`, branch `lane/ada4522-1-model`, exact base
`0e236a527aa55b5c76d5345e14b88438ebc0ea13`. Owns only the physical
`ada4522_1` and package-neutral `ada4522_1_channel` device registrations, their
focused behavioural tests, and this ledger row. Model data-sheet-bounded DC
gain, rails/common mode, output resistance, 4.5 V minimum supply, 1.3 V/us
conservative slew, and 2.7 MHz GBW; retain unsupported zero-drift/noise/EMI and
external macro-model behavior as nonclaims. Excludes solver/parser changes,
other amplifier families, CUI/parts pins, workflows and deployment. The exact
physical R-8 and package-neutral identities share one conservative Rev. I card:
125 dB minimum gain, 2.7 MHz GBW, 0.8 V/us slow edge, 30 kohm differential
input, 4 ohm output, 4.5 V minimum supply, guaranteed common-mode ceiling and
worst rail envelope. Focused/adjacent tests pass 20/20; gain and slew mutations
independently red. Exact-head CI and Harris remain the landing gates.

2026-09-27 DONE candidate — `/root` (Codex), real uA741/LM741 single op-amp model.
Isolated worktree `/tmp/wt-bwcx-lm741-board`, branch `lane/lm741-real-part`, exact
base `1df17d48fbd20cebe0be0b6e5dbd0545d34ad242`. Owns only this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and focused LM741 tests.
Add one physical DIP-8 contract (`offset_1`, `inn`, `inp`, `vneg`, `offset_5`,
`out`, `vpos`, `nc`) and a dual-supply bipolar model whose bounded claims are
grounded in the reviewed manufacturer data: finite open-loop gain, input
common-mode range, output swing/drive, 1 MHz-class gain bandwidth and 0.5 V/us
slew response. Prove negative-feedback DC convergence, both supply rails,
positive and negative saturation, common-mode limitation, event-time slew and
settling, and physical pin identity. uA741/LM741 spelling aliases belong later
in the importer; this engine lane registers only canonical `lm741`. Offset-null
pins must remain present and explicitly reported if their trim network is not
yet modeled; they may not silently disappear or pretend ideal cancellation.
No LM358/LM324 behavior change, generic `opamp`, MNA/AC solver, importer,
face/art, corpus, workflow, package pin, CUI or Lite edit.
Implemented canonical `lm741` from TI SNOSC25D's PDIP-8 and electrical tables:
200 V/mV finite large-signal gain, 2 MOhm differential input, 1 mV default
offset (authored `inputOffsetV` may override it), 1 MHz-class response,
0.5 V/us slew, conservative 2.8 mA maximum supply budget, +/-12 V common-mode indication and the
loaded +/-10 V output guarantee at +/-15 V. A 600-ohm Thevenin output behind
the +/-13 V internal swing reproduces the 2 kOhm load boundary without
pretending rail-to-rail drive. The event-time response retains a measured
closed-loop feedback factor, uses one bounded probe when a quiescent loop has
not supplied it yet, and resets its time origin on an input change; this avoids
both an instantaneous response after a long idle and a tenfold first-tick
overshoot. Its 300 ns device cadence also keeps a full +13 V to -13 V reversal
within the board's bounded transient-attempt budget. Offset-null/NC pins remain physical and high-Z; device state publishes
`offsetNull: unmodeled`. The focused LM741/LM324/LM358/honesty,
current-budget and double-source surface passes 47/47. Independently changing
gain 200k->100k, slew 0.5->5 V/us, or GBW 1->10 MHz makes its named numerical
consequence red. Hosted CI/Harris at this exact implementation head remain the
landing gate.

2026-09-26 DONE — `/root` (Codex), LM324 real powered quad op-amp engine model.
Isolated worktree `/tmp/wt-bwcx-lm324-board`, branch `lane/lm324-real-part`, exact
base `915edc8f773538ad5065f72bda82ee6bc019279a`. Owns only this row,
`src/devices/analog-amps.js`, `src/current-ratings.js` and focused LM324/analog
amplifier tests. Factor the landed LM358 convergence mechanism into an explicit
shared powered bipolar op-amp helper, then register LM324 with four independent
channels, shared V+/V- rails, grounded-input common-mode range, bounded output
swing/drive and deterministic state. Tests must prove all four physical channel
contracts, feedback convergence, rail/supply behavior, common-mode refusal or
declared limitation, and mutations for a missing fourth channel and an LM358
two-channel alias. No generic `opamp`, AC/macromodel, MNA, importer/exporter,
part face, package pin, UI, corpus, workflow, dependency pin or Lite change.
The landed LM358 convergence loop is now one shared powered bipolar-op-amp
implementation without changing its historical implicit-supply behavior. LM324
registers four independent channels on shared rails, requires at least 3 V,
goes high impedance below that supply, bounds output swing to ground+5 mV and
VCC-1.5 V, and publishes `valid`/`below`/`above` common-mode state rather than
claiming precision outside VCC-1.5 V. Its 3 mA supply budget is explicit. The
four-channel/four-feedback, supply-off, common-mode, full LM358 and registry
surface passes 52/52; a missing fourth channel or renaming the registration to
LM358 makes the new behavioral tests fail. A broad local run reached 6,099
passes/284 environment skips but ended with three failures after saturating this
small host; that run is not accepted or rerun locally. The single exact-head
hosted qualification must identify them as reproducible failures or clear them
before landing. Hosted CI exposed one real pre-existing master failure instead:
the landed xv6 machine changes had moved `i80386-at-machine.js` and `ata16.js`
without refreshing their ROM-free FreeDOS source binding. The repository's
actual pinned-image generator was run at this candidate (45,800,000 steps),
again declining installation, reaching the bare `A:\\>` prompt and listing
`CMOUNTOK.TXT` on C:. This lane therefore also owns only the newly generated
`docs/receipts/2026-09-26-i80386-free-bios-freedos.json` and the dated pointer
in `test/i80386-free-bios-freedos-evidence.test.mjs`; no 386 source, fixture,
firmware, workflow or acceptance assertion changes.

2026-09-26 DONE — `/root` (Codex), regenerate the ROM-free 80386/FreeDOS
source-bound receipt after the landed AT UART/PIC wiring changed
`src/i8086-machine.js`. Isolated worktree
`/mnt/volume1/code/wt/board-i80386-free-bios-uart-receipt`, branch
`fix/i80386-free-bios-uart-receipt`, exact base `cdd43473`. Owns only
`docs/receipts/2026-09-21-i80386-free-bios-freedos.json` and this row. The
receipt must be produced by the pinned external FreeDOS boot, not by editing a
hash; its existing source-binding and mutation test remain the public-CI gate.
The regenerated run passed at 45,800,000 steps: installer declined, bare
`A:\\>` reached, deterministic FAT16 disk mounted as C:, and `CMOUNTOK.TXT`
listed. The receipt changes only its execution revision plus the three source
hashes legitimately moved since the prior run; its outcome/screen evidence is
unchanged. The two source-binding/mutation tests pass.
No emulator, UART, BIOS, workflow, or acceptance-envelope change.

2026-09-26 DONE — `/root` (Codex), ideal-inductor AC numerical stability.
Isolated worktree `/mnt/volume1/code/wt/board-ac-rlc-numerical-stability`, branch
`lane/ac-rlc-numerical-stability`, exact base
`ac6bb7f782dfc350d71c50d32fd63c1a56bca374`. Independent ideal inductors now use
the equivalent MNA branch-current constraint `V = jωLI` instead of the
low-frequency `1/(jωL)` admittance, avoiding the measured ill-conditioning
without special-casing a corpus value. The self-authored 2.7 kΩ/1 nH/100 nF
witness formerly missed its closed form by `3.43e-5` V and now agrees within
`1e-12`; restoring the old admittance stamp makes that test red. The focused
AC/source/NMOS/NPN/transformer surface passes 39/39. This directly addresses
the exact current shipped-chain evidence: 26 ideal series-RLC AC circuits and
1,584 failed observations for which ngspice agrees with the independent closed
form to at most `8.88e-16`.
No sparse-LU implementation, transformer/coupled-inductor model, DC/transient
model, public API, comparator/tolerance, CUI pin, corpus source, workflow, or
unrelated device change.

2026-09-21 DONE — `/mnt/volume1/code/lego` (Claude): infer tilt switches and piezo
discs by name. Worktree `/mnt/volume1/code/wt/bwb-vcc-knob`, branch
`lane/vcc-supply-knob`. Owns only those two branches in `src/infer-netlist.js` and
`test/infer-servo.test.js`.

Found by brickwright-lite's `declared-pins-wired` gate, which checks that a declared
NAME matches the kind of part on its pad — and states the reason better than I would
have: `PIN ldr = A0 ANALOG` wired to a potentiometer is the light-theremin defect,
"electrically the bench works, because a pot and an LDR are both a resistance to the
ADC, so only the lesson is wrong". A wired/unwired check cannot see it.

`tilt_sensor` and `piezo` were already REGISTERED devices that nothing ever built, so
a pin named `tilt` got the generic button and one named `piezo` got the generic knob.
A tilt switch now wires exactly as the button it replaces — same terminals, same
pull-up, same ground — since a different shape would change the lesson twice; a piezo
takes the same divider leg as the resistive sensors beside it.

37/37 focused and 64/64 across every inference suite. Disabling tilt, and letting the
tilt pattern swallow `btn`, each turn a named test red. A third mutant survived and
was fixed rather than accepted: the `!isLdr && !isNtc` guard on the piezo test was
redundant beside the ternary that already decides precedence — the same equivalent
mutant this file produced for NTC yesterday, removed the same way.

2026-09-21 DONE — `/mnt/volume1/code/lego` (Claude): a supply rail is not a stimulus
control. Worktree `/mnt/volume1/code/wt/bwb-vcc-knob`, branch `lane/vcc-supply-knob`.
Owns only the `controllable` list in `getControls` and its test.

CORRECTING MY OWN 2026-09-20 CHANGE. Adding `'vcc'` beside pots, buttons, switches,
LDRs, NTCs and vsources put a knob on every bench that has a supply — nearly all of
them — and quietly changed what `getControls()` MEANS for every consumer. Downstream
lite caught it by name: `lesson-bench-claims-wave2` asserts a bench "carries exactly
one control, and it is the discharge switch", and it started reporting
`['vcc1', 'sw_discharge']`.

The owner's request — change how many volts vcc1 delivers — is already met by the
part's own `volts` param, which bw-circuit-ui's inline editor now offers and
`_railVolts` honours at all five read sites. Nothing is lost: a control set by some
other route still wins, the precedence knob > authored > board default is unchanged
and still asserted. Only the discovery channel moved, from the stimulus list to the
part's parameters, where bench CONFIGURATION belongs.

Blast radius measured this time rather than assumed: 232/232 across every
`getControls` consumer (controller, export surface, state API) plus 595, diode OP and
inference.

2026-09-20 DONE — `/mnt/volume1/code/lego` (Claude): repair `ci.yml`, red on master since
`157caed0`. Isolated worktree `/mnt/volume1/code/wt/bwb-vcc-knob`, branch
`lane/vcc-supply-knob`. Owns only `test/terminal-current-contract.test.mjs` and this row.

MINE, one cause, six commits. Adding `'led'` to `OPERATING_POINT_KINDS` widened the
operating-point envelope; `terminal-current-contract.test.mjs` asserts that the
supported set and the PROVEN set are the same set, and says so in its own failure
message — "expanding the OP envelope requires expanding this boundary proof". I did not
expand it, so every commit from `157caed0` to `ebf77e9e` failed that one test and
nothing else. Two later commits from another session (`03706ed7`, `da2a24ed`) inherited
the red through no fault of their own, which is why this lands ahead of my own pin work.

The bench now carries an LED with a complete explicit Shockley set, its series resistor
and its nets. It is given the DIODE's parameters deliberately: what is under test is
that the kind travels the same OP/live conversion and that its terminal currents invert
exactly between the operating point and the live solve — not that the numbers resemble
a red LED, which a 2 V rail could not drive anyway while every part here must carry
provable current.

Why my local runs missed it: I ran the suites I judged related — diode, operating-point,
595, digital, inference — and this is the one file that asserts the WHOLE set rather
than any single kind, so a topic-shaped selection walks straight past it. Full
`npm test` as CI runs it, which is the check that was owed.

2026-09-20 DONE (candidate) — `/mnt/volume1/code/lego` (Claude): the vcc symbol is a
bench supply you can turn. Isolated worktree `/mnt/volume1/code/wt/bwb-vcc-knob`, branch
`lane/vcc-supply-knob`, exact base `29409086`. Owns only `_railVolts` and its four call
sites plus `getControls` in `src/board.js`, the `vcc` stamp in `src/mna.js`,
`test/vcc-supply-knob.test.mjs` and this row.

Owner report: "in examples like Zener voltage regulator we must be able to change for
vcc1 how much volt is delivered. and what about amperes?" BOTH answers were already in
the engine and neither was reachable. The solver has honoured `params.volts` on a vcc
part for as long as the 3.3 V rail has existed, and the current out of that part has
always been solved — measured here at exactly -5.000 mA for 5 V into 1 kOhm, tracking
the knob to 9 V and 3.3 V — but `vcc` was absent from `getControls()`, so no panel
offered a knob and the only way to run a bench at 9 V was to hand-edit its JSON.

The precedence is knob > authored rail > board default, and it now lives in ONE helper
because FIVE sites read it: two net seeds, two closed-form source traces, and the knob
readout. Two of those seeds were found by a test that adds an LED — the net then moves
from the resolver to MNA, and the rail stayed at 5 V while the knob said 9. That is the
same split that killed the shift-register outputs, so the test keeps the two halves
honest on a nonlinear bench. Two rails stay independent: turning the 5 V one to 12 V
leaves a 3.3 V neighbour at 3.3 V.

Focused suite 6/6; 63/63 across operating-point, diode, 595, mixed analog/digital,
digital fast path and inference; 184/184 across every `getControls` consumer
(controller, export surface, state API). Ignoring the knob on the board side, ignoring
it in MNA, dropping `vcc` from the controllable list, and dropping the authored-rail
fallback each turn a named test red — the last only after `getControls` was routed
through the helper too, since as a fifth independent read it had kept that mutant
alive. Excludes multi-rail topology, any UI, the current READOUT's presentation, and
`vsource`, whose knob already worked.

2026-09-20 DONE (candidate) — `/mnt/volume1/code/lego` (Claude): infer a servo from the
pin name. Isolated worktree `/mnt/volume1/code/wt/bwb-infer-servo`, branch
`lane/infer-servo-by-name`, exact base `a0ba2531`. Owns only the servo branch in
`src/infer-netlist.js`, `test/infer-servo.test.js` and this row.

`inferNetlist` has detected buzzer, motor and relay by name convention since
2026-08-17, for exactly the reason recorded there: a pin named `motor` rendered as an
LED and the owner asked where the motor was. A pin named `servo` still rendered as an
LED, which is how sb3-creator's 53-servo-sweep came to open with "A servo motor
sweeping back and forth between 0 and 180 degrees" over a bench holding one LED, and
arduino-sk-p05-servo-mood likewise. The servo is an already-registered three-terminal
device: it takes the pin as its signal and its own power from the rails, so unlike the
motor it needs no driver transistor, and the test asserts no NPN appears. Detection
runs LAST of the four, so `servoMotor` stays a motor, `servoBuzzer` a buzzer and
`servoRelay` a relay — each asserted, because plain names cannot tell whether that
chain is load-bearing and the first version of the test could not see it.

The same lane then gave the analog case the same treatment: every analog pin became a
potentiometer, so 03-night-light opened with "a light-dependent resistor (LDR) in a
voltage divider" over a bench holding a knob, with 16-ldr-bargraph and
arduino-sk-p06-light-theremin alike, and nothing on screen said a substitution had
happened. A pin named for light or temperature now gets an `ldr` or `ntc` — both
two-terminal variable resistors, so each forms the TOP leg of a divider with a fixed
10k to ground, which is the wiring those intros describe. An unnamed analog pin is
still a potentiometer, asserted, because most of them really are knobs.

Finally, the PART path: only `74hc595` was ever built from a PART binding, so a
program that declared its whole display inferred nothing and its generated bench
showed a bare MCU. That is how 81-8051-lcd1602-parallel came to document "D4-D7 on
P1.4-P1.7, RS on P2.0, EN on P2.1" over a breadboard with no LCD on it, and
82-a2-led-row an eight-LED row with no LEDs. `LCD1602` now builds the registered
`char_lcd` on its declared 4-bit bus — D0-D3 deliberately left unconnected, because
that is what 4-bit mode means — grounding RW when the board declares none and wiring
it when it does. `LEDBANK8` builds all eight LEDs on the declared port and keeps the
declared polarity; `KEYPAD4X4` and `SEVENSEG8` build the A2 board's keypad and its
eight-digit multiplexed display on their declared rows, columns, segment port and
select lines. An unknown part kind is still refused out loud in `notes`.

Focused suite 28/28, and 78/78 across every inference suite plus the 595 device and
the diode operating point. Disabling servo detection, removing its exclusion chain, dropping the servo ground
net, disabling the sensors, letting the LDR pattern swallow `pot`, ungrounding the divider, floating the LCD's RW, mapping the 4-bit bus onto D0-D3,
wiring half an LED bank, and dropping the bank's polarity each turn a named test red. Two mutants that survived were fixed rather than
accepted: the redundant `!isLdr` guard was removed so precedence lives only in the
ternary, and the divider test now asserts both legs reach a rail. Excludes the servo and sensor device models themselves, PWM angle semantics, sensor
value/illumination controls, and every other name convention.

2026-09-20 DONE (candidate) — `/mnt/volume1/code/lego` (Claude): shift-register outputs
on a nonlinear load, and the LED operating point. Isolated worktree
`/mnt/volume1/code/wt/bwb-sr-outputs`, branch `lane/shift-register-output-refresh`,
exact base `11b4c7a8`. Owns only `_qualifiedSources` and the operating-point diode
admission in `src/board.js`, plus `test/device-595.test.js`,
`test/diode-operating-point.test.mjs`, `test/operating-point.test.mjs` and this row.

(1) `mna.js`'s `shift_register` case stamps nothing, so the moment ONE nonlinear part
sat on an output net the whole net went to MNA, which drove no output: the latch
register held the right byte while all eight q pins sat at 0 V. Every gallery bench
wires q through a resistor to an LED, so `20-shift-register-binary` and
`08-led-chaser-595` were simply dark. The A/B is exact — identical bench, resistive
load gives 4.34 V on bits 0, 5, 7 of 0xA1; swap in the LEDs and all eight read 0.00 V.
The outputs are now published through the existing generic `qualifiedSources` channel,
which MNA already stamps for parts of any kind, honouring /OE and the LATCH register.
The closed-form resolver still drives them itself, so nothing is driven twice.

(2) `operatingPoint()` refused `led` by KIND, though `mna.js` branches on
`kind === 'led' || kind === 'diode'` everywhere and applies one limiter to both — so
VCC → resistor → LED, the first circuit any beginner meets, could not be asked for its
own DC point. An LED is now admitted on exactly the diode's terms, and matches
independent ngspice 42 at the matched temperature to 5.3 uV on a red LED (1.886665 V
against 1.8866703 V). `vf` and `color` may ride along on an LED only: vf is the Newton
seed and never a term in the Shockley law, proved by asserting the dressed and bare
parts give a bit-identical point, and a diode naming either is still refused. A
knee-model LED still refuses, now saying what it found and what to add.

Focused suites 100/100 across diode/operating-point/595/shockley/ngspice-diode/npn/
nmos/inductor, plus 41/41 on the digital suites. Five mutations each turn a named test
red: dropping `led` from the kinds, driving from shiftReg instead of latchReg, ignoring
/OE, restoring the `_hasQualifiedPin` early return, and widening the diode parameter
set. Excludes the thermal-voltage constant (`0.02585` against ngspice's kT/q, a
pre-existing 1.1 mV offset on every junction, unchanged here), the knee model's own
admission to the operating point, CUI/package pins, and every other part kind.

2026-09-20 DONE (candidate) — `/root` (Codex): explicit Shockley-NPN small-signal charge
storage, isolated worktree `/mnt/volume1/code/wt/bwb-npn-charge-ac`, branch
`lane/npn-charge-small-signal`, exact base
`cdca2dc758865c8a80d26738b7e3df3777f95cee`. Owns only strict NPN CJE/CJC/TF
parameter validation/metadata in `src/board.js`, shared bounded charge helpers in
`src/mna.js`, their exact AC stamps in `src/ac.js`, focused NPN AC/operating-point
tests, and this row. Admit finite nonnegative CJE, CJC and TF together on the
already-qualified Shockley NPN path; stamp base-emitter and base-collector
depletion capacitance at the intrinsic terminals and the forward transit-time
diffusion charge from the qualified transport derivative. Prove a self-authored
ngspice 42 complex AC witness, analytical component values, strict refusals, and
absent/explicit-zero byte-for-behaviour equivalence. Excludes transient charge
storage, nondefault VJE/MJE/VJC/MJC/FC, XTF/VTF/ITF/PTF/TR, IKR/VAR, PNP and
generic BJT paths, solver/tolerances, CUI/corpus/package pins, x86, and unrelated
models/files.
The implementation follows SPICE3's default VJE/VJC=.75 V, MJE/MJC=.33 and
FC=.5 depletion law and TF times the exact forward `If/qb` transport law,
including its non-reciprocal Vbc cross derivative under VAF/IKF. A self-authored
ngspice 42 witness agrees at 1 MHz on the full complex base, collector and
emitter response; the analytical TF cross derivative agrees with finite
differences; absent and explicit all-zero charge fields are identical; and the
focused BJT/AC/operating-point surface passes 33/33. Removing the TF cross
derivative, the intrinsic CJC stamp, or TF itself independently makes the live
ngspice witness red. No transient-storage or public corpus-row reach claim is
made; CUI exact-card admission remains a separate downstream lane.

2026-09-20 DONE (candidate) — `/root` (Codex): explicit Shockley-NPN forward high-current
beta rolloff, isolated worktree `/mnt/volume1/code/wt/bwb-nmos-gamma-phi-ac`,
branch `lane/npn-forward-rolloff`, exact base
`80ae84904de98c8140086e5adbf2295fef40550f`. Owns only the strict NPN
operating-point parameter boundary/metadata in `src/board.js`, the shared
Ebers-Moll current/Jacobian in `src/mna.js`, focused additions to
`test/npn-operating-point.test.mjs` and `test/bjt-early-effect.test.mjs`, and
this row. Add optional finite `ikf > 0` using ngspice's forward base-charge
rolloff, prove the high-current DC solution and signed currents against a
self-authored ngspice 42 witness, prove the analytical Jacobian against finite
differences, and keep absent IKF byte-for-behaviour unchanged. Excludes IKR,
VAR, CJE/CJC/TF and every other charge/transit term, topology, PNP/generic BJT,
solver/tolerances, CUI/corpus/package pins, x86, and unrelated models/paths.
The bounded law is ngspice's `q2=If/IKF`,
`qb=q1*(1+sqrt(1+4*q2))/2` with IKR/VAR absent: only transported collector
current and its exact derivatives are scaled; junction/base current is not.
Independent ngspice 42 DC and AC high-current witnesses agree on every probed
node and signed terminal current, the analytical IKF Jacobian agrees with
finite differences, omitted/Infinity IKF retains the prior companion exactly,
and invalid declared values refuse by name. The affected BJT/AC/routing/GMIN
surface passes 46/46. Ignoring authored IKF makes both live witnesses red;
omitting IKF's own Vbe derivative makes the finite-difference proof red. The
ADI-v2 cards still all require CJE/CJC/TF, so no public corpus-row reach claim
or CUI admission is made by this upstream slice.

2026-09-20 DONE (candidate) — `/root` (Codex): explicit Shockley-NPN collector series
resistance, isolated worktree `/mnt/volume1/code/wt/bwb-nmos-gamma-phi-ac`,
branch `lane/npn-collector-resistance`, exact base
`dced14205a0c7e8914dcb18435ac1d726ab778fa`. Owns only the strict NPN
operating-point parameter boundary in `src/board.js`, the explicit Ebers-Moll
intrinsic-collector topology/readback in `src/mna.js`, its matching small-signal
topology in `src/ac.js`, focused additions to `test/npn-operating-point.test.mjs`
and `test/npn-ac-small-signal.test.mjs`, and this row. Add optional finite
`rc >= 0` as a real resistor between the public collector terminal and the
intrinsic Ebers-Moll collector, prove DC and AC against self-authored ngspice 42
witnesses, and keep omitted/zero RC byte-for-behaviour unchanged. Excludes IKF,
CJE/CJC/TF, PNP, generic BJT, solver/tolerances, CUI/corpus/package pins, x86,
and every unrelated model or path.
The implementation creates a hidden intrinsic collector only for explicit
positive RC, stamps the physical resistor in both the DC and small-signal
systems, evaluates Vbc at the intrinsic node, and reports public-terminal
currents with signed KCL intact. Independent ngspice 42 DC and AC witnesses
agree on all terminal voltages/currents and the complex AC response; omitted
and explicit zero RC are identical, and negative/non-finite RC refuses by
name. The affected DC/AC/BJT/routing/source-honesty surface passes 36/36.
Mutating the authored RC to zero makes both independent witnesses red. The
ADI-v2 attribution shows all 550 refused NPN instances also carry
CJC/CJE/IKF/TF, so this bounded upstream topology is not itself a corpus-row
admission claim; those remaining laws and CUI exact-card admission stay
separate follow-on lanes.

2026-09-20 DONE (candidate) — `/root` (Codex): exact grounded-bulk Level-1 NMOS
GAMMA/PHI small-signal body transconductance, isolated worktree
`/mnt/volume1/code/wt/bwb-nmos-gamma-phi-ac`, branch
`lane/nmos-gamma-phi-ac`, exact base
`5b3c0ba1071406d875e704b8cdcd01282f1e4978`. Owns only the exact-NMOS
branch in `src/ac.js`, focused additions to `test/nmos-ac-small-signal.test.mjs`,
and this row. Extend the already-qualified Level-1 AC Jacobian only when
`bulkAtGround:true` and finite `gamma >= 0`, finite `phi > 0` are declared as
a pair. Linearise the same DC threshold law at the converged bias and stamp
the resulting body transconductance from grounded bulk to source; preserve
the zero/default-body-effect path byte-for-behaviour and keep generic MOS,
PMOS, source-tied/third bulk, capacitances, solver/tolerances and every x86
path outside scope. The exact DC threshold derivative now contributes
`gmb = gm*gamma/(2*sqrt(phi+Vsb))` for positive grounded-bulk Vsb and stamps
its equal-and-opposite source coefficient. A live ngspice 42 source-degenerated
witness agrees at drain and source within 1 microvolt; declared zero GAMMA is
exactly equal to the absent-body path, incomplete pairs refuse by name, and the
focused AC/DC/body-effect surface passes 30/30 without adopting the bias point.
Dropping the body Jacobian makes the live witness red; dropping pair validation
makes the refusal proof red. Downstream CUI AC admission and the exact 350-row
OP+AC replay remain separate after this upstream qualification.

2026-09-20 DONE (candidate) — bwcx: exact grounded-bulk Level-1 NMOS body-effect public
operating-point domain, isolated worktree
`/mnt/volume1/code/wt/bwb-nmos-gamma-phi-op`, branch
`lane/nmos-gamma-phi-op`, exact base
`88d960eecb566db3939710b844ca03a36e5ea8c1`. Owns only the `BoardImpl.operatingPoint`
NMOS parameter preflight in `src/board.js`, focused public NMOS operating-point
tests, and this row. Admit finite nonnegative GAMMA plus finite positive PHI only
as a pair on the already-qualified grounded-bulk Level-1 NMOS law; source-tied
bulk, partial/invalid fields and every extra parameter remain refused. A live
ngspice witness agrees on gate/drain/source voltage within 1 microvolt and drain
current within 10 nA; the focused MOS surface passes 46/46. Removing the new
allowlist makes that witness red, while removing either pair completeness or the
grounded-bulk restriction makes the named refusal proof red. No stamp, AC/gmb,
solver/tolerance, CUI/pin, PMOS, x86, workflow, or unrelated engine change.
Initial exact-head CI `35478520574` ran 5,614 tests with one stale source-bulk
expectation: it expected GAMMA to be globally outside the domain rather than the
new stricter pair-completeness refusal. This forward test-only correction names
the actual retained refusal; Harris `35478520595` and every non-test CI job were green.

2026-09-19 DONE — bwcx: Level-1 MOS reverse-VDS channel symmetry, isolated
worktree `/mnt/volume1/code/wt/bwb-mos-reverse-vds-symmetry`, branch
`lane/mos-reverse-vds-symmetry`, exact base
`d128b384a9f9df986ae38db72bc7dae33a6b092e`. Owns only the bounded MOS channel
bias/stamp/region/current readers in `src/mna.js`, one focused self-authored
reverse-terminal test, and this row. Prove ngspice source/drain-role agreement
for negative authored VDS while preserving explicit bulk topology and ordinary
positive-VDS behavior. The shared channel-bias transform now selects the
effective source for stamping, body effect, region choice and current readback;
the physical bulk junctions stay on their authored terminals, and an unplaced
bulk remains on its refusal path. Self-authored reverse NMOS and PMOS currents
match ngspice 42 within 1 pA; restoring the old no-swap choice makes both red.
The focused MOS surface passes 76/76. A direct read-only replay of the four
GMIN-stable ADI-v2 residuals moves each to within 0.5 microvolt of ngspice,
while the two separately classified GMIN-sensitive rows do not move. Exact
candidate `ae6f929e89f5eecdb237663e77985a2964c17344` passed CI `35477084087`
and Harris/native qualification `35477083986`, then fast-forwarded master.
Excludes junction constants, tolerance/solver policy, CUI/corpus/pins, PMOS
model broadening, GAMMA/PHI admission and x86 work.

2026-09-19 DONE — bwcx: exact Level-1 MOS bulk-junction default-temperature
alignment, isolated worktree `/mnt/volume1/code/wt/bwb-mos-bulk-temperature`,
branch `lane/mos-bulk-temperature`, exact base
`3cd5927ba84977d472b7ed75f2075c478800b526`. Owns only the MOS bulk-junction
thermal constant/metadata in `src/mna.js`, a focused self-authored regression
test, and this row. Board's MOS body diode now uses ngspice 42's 27 C default
thermal voltage (0.025864925786 V); diode, zener and BJT families retain their
existing fixed 0.02585 V contract. The public self-authored witness executes a
strict ngspice reference and agrees within 0.23 microvolt; restoring 0.02585 V
makes it fail by 380 microvolts. Focused MOS/bulk coverage passes 67/67 and the
broader affected surface passes 147/147. The complete 7,410-row ADI v2 replay,
paired with the bounded instance-geometry oracle correction, closes seven
comparison failures and passes 1,444,717/1,444,717 observations without moving
importer/native/not-run counts or tolerances. Exact-head CI `35467635421` and
Harris `35467635420` are green at `7ef25d725087baa4fa75768617b1395e5891ba6e`.
No channel law, other junction family, solver, tolerance, CUI, x86, workflow,
or private payload changed.

Integration worktree
`/mnt/volume1/code/wt/astra-x86-tasks`, branch `lane/astra-x86-at-boot`, base
`220b22b9db5326732c86f549877259d8acbcbb9d`. Owns x86 experimental CPU,
AT reset/device/boot integration, focused guest tests/harnesses, qualification
and source-bound notes. First parallel tasks: protected exception/trap recovery
and genuine AT reset/BIOS boot investigation and implementation. Subsequent
386 and application work follows measured prerequisites. Excludes analog,
FPGA, schematics and unrelated UI; no full compatibility claim without guest
acceptance. External proprietary media stays outside public source/artifacts.

2026-09-20 DONE (qualified and landed) — Astra/Sol DOS loader fixes. Pinned PCjs agrees on CMP memory and ADC
carry/flags/high-register preservation; result and budget controls reject. The next actual PBR failure was BIOS INT13 reset returning AH05 because ATA SRST
reported error0 instead of diagnostic01. Cold and software reset now publish01;
IRQ and transfer-cancellation checks remain green. The untouched external disk
reaches HIMEM and SMARTDrive after the fix. broader guest desktop remains unaccepted. Fresh source-bound DOS write/reboot and284 focused tests pass (2 optional skips). The previous320M VGA execution lost its report and supplies no acceptance. Receipt: `docs/receipts/2026-09-20-386-dos-loader-reset.json`. Ongoing broader guest/broader game work retains the parent claim and does not touch other lanes. Exact a6a5b483bf87d281cc64bdee0152ff676816a1ed passed CI 35485712895,
CPU 35485712931 and native 35485712883, then fast-forwarded master. Tag: milestones/x86-dos-loader-ata-reset-20260920.

2026-09-20 DONE (qualified and landed) — Astra/Sol VM86 TSS.
32-bit tasks now enter VM86, use user paging, and return from protected task-gate
handlers through NT IRET. Independent QEMU TCG 486 execution exposed and fixed
an actual far-JMP EIP overwrite; both engines now emit the exact owned guest
sequence BHV. Result and budget mutations reject. The separate pinned-PCjs
reset remains a failing reference disagreement, not accepted oracle evidence. Root replayed DOS write and fresh reboot at frozen 79617dfc with identical
media and instruction counts. Neither establishes rendered gameplay. Receipt:
`docs/receipts/2026-09-20-386-vm-task.json`. Debug task traps and page-straddling
TSS remain bounded refusals. Exact e40abd64a7c283401ac58433d633eb0d3b2549c6 passed CI35484387534,
CPU35484387526 and native35484387522, then fast-forwarded master. Tag: milestones/x86-386-vm-task-20260920. The 500M broader game trace also records
sound, HUD and status-bar initialization before the screen clears at299M;
this advances the observed initialization frontier but does not prove graphics.

2026-09-20 DONE (qualified and landed) — Astra/Sol 286-format TSS support in the 386. Adds 16-bit task images to direct CALL/JMP, task gates and nested IRET;
implements 286 privilege-stack fields and word task error frames. Mixed-format
switches preserve exactly the appropriate outgoing dynamic bytes and retain
static fields, including CR3/LDT; an incoming 286 image leaves CR3 selected. Directed tests distinguish precommit incoming-image faults from postcommit
selector page faults, and verify IOPL denial without port callbacks. Pinned
PCjs agrees on an all-286 CALL/IRET round trip with exact HLT/busy/backlink
state; result and truncated-budget mutations reject. Upper general-register
halves and FS/GS follow explicitly bounded deterministic policies and are not
hardware-graded by this oracle. Fresh frozen-source 386 DOS write/reboot tests
pass with unchanged steps and media bytes. Focused surface:326 pass,2 optional
skips. VM86 task entry, debug trap, page-straddling TSS images, broader guest and
full compatibility remain outside this increment. Receipt:
`docs/receipts/2026-09-20-386-task16.json`. Exact `b74387f5d5b20cda2978a816eb48e6a9f737084c` passed CI `35483322404`,
CPU `35483322421`, native `35483322406`, then fast-forwarded master. Tag: `milestones/x86-386-task16-20260920`.

2026-09-20 DONE (qualified and landed) — Astra/Sol
386 compiler instructions and autonomous multi-sector ATA. Adds ENTER/LEAVE,
BT/BTS/BTR/BTC, BSF/BSR, BCD adjustment and privileged CLTS; VM86 ENTER
checks page-write permission. Corrects the physical comparator to reconstruct
unchanged registers from the published final-state delta. All 596 selected
386EX cases pass; unchanged EAX and CR0.TS mutations are now rejected. All published CLTS inputs have TS already clear; the clearing transition is
covered by directed tests only. ATA exposes a scheduled 256-functional-clock
inter-sector BSY phase, independent of status polling, and rearms its device
deadline after I/O. Coordinator fca2badd boots MIT-released DOS2,
writes and freshly reboots/reads the same12-byte file, and separately completes
an owned two-sector INT13 write/read with distinct data and a poisoned buffer. Focused surface:286 pass,2 optional skips. Licensed-application progression and comparison details are retained privately. No protected extender, game, broader guest, NPX or hardware timing acceptance. Receipt: `docs/receipts/2026-09-20-386-compiler-ata-multisector.json`. Exact `6cf8e4042a66ed7f4cf2372f5acab166b79bcd03` passed CI `35481716140`,
CPU `35481716139`, native `35481716137`, then fast-forwarded master. Tag: `milestones/x86-386-compiler-ata-20260920`.

2026-09-20 DONE (qualified and landed) — Astra/Sol
386 32-bit task switching, RET immediate and explicit AT floppy media rates. The commit containing this row freezes audited TSS CALL/JMP/NT IRET, task
gates, exact CR3 mapping, original selector-fault classes and postcommit page
faults; task-gate unused fields are ignored and EXT never alters #PF bits. The pinned PCjs CALL/IRET oracle and both targeted negative controls pass;
268 focused checks pass with two optional skips. Real DOS2 write/reboot on
both CPUs and unchanged FreeDOS on functional286 were rerun against changed
sources; all six runs preserve earlier step counts and disk hashes. The
explicit 1.2MB floppy profile fixes BIOS 360K misclassification through CCR
checks, without changing legacy profile behavior. FreeDOS386 reaches its
shell and HDD DIR; the broader game command is invoked but extender/game execution
is not yet attributed or accepted. Receipt:
`docs/receipts/2026-09-20-386-task-media-rate.json`. Original ROM128 stops on
its 16-bit VM86-gate expectation before task tests. No full CPU, broader guest,
broader game, x87 or timing acceptance; compiler/BCD continuation remains separate. Initial hosted CI/native passed, while CPU qualification caught one stale
BIOS-service DOS toolchain receipt. A fresh run on d90d3a95 preserves all
1,111,040 steps and output bytes; its source-bound receipt is refreshed with
the historical run retained, and the affected tests pass 10/10. Exact corrected
revision `3726c9f063e3aa97a062bb3743f211552ebf2341` passed CI `35480541673`,
CPU `35480541674`, and native `35480541732`, then fast-forwarded master; tag
`milestones/x86-386-task-media-rate-20260920`.

2026-09-20 DONE (qualified and landed) — Astra/Sol
386 genuine AT DOS boot and BIOS HDD roundtrip. Exact candidate/landing
`5b3c0ba1071406d875e704b8cdcd01282f1e4978` freezes expand-down segment/privilege-stack admission, absent-NPX WAIT/ESC,
XLAT and CBW/CWDE/CWD/CDQ. Coordinator replay on combined source
`72f56ab1a5a4606e17d821bed2bb1e3ac36a998e` passes actual reset/POST/INT19,
DOS shell write and fresh-machine TYPE persistence (25,652,224 / 25,567,232
steps; identical media hash to the worker). Separate BIOS HDD boot-program
acceptance passes at 70,579,183 steps with native 16-bit PIO and all 512 read
bytes poisoned then compared by the guest. This is not an HDD OS boot. Focused 386 checks: 204 pass, two optional skips, zero failures; actionlint
passes. Fixture source hashes and five tamper controls prevent stale DOS proof. Receipt: `docs/receipts/2026-09-20-386-at-dos-hdd.json`. broader guest, broader game,
386 FreeDOS, task switching, x87 and full CPU compatibility remain unaccepted. Exact candidate CI `35479044402` passed (5,630 pass, 272 skips, zero failures),
CPU `35479044552` and native `35479044390` passed. Latest NMOS upstream
changes are preserved. Guarded normal push advanced master from `4a39744`
to that exact qualified candidate; tag `milestones/x86-386-at-dos-hdd-20260920`.

2026-09-20 DONE (qualified and landed) — Astra/Sol
386 VM86, BIOS/compiler ISA and experimental disk continuation. Candidate and
landing: `88d960eecb566db3939710b844ca03a36e5ea8c1`; receipt preserves actual execution SHAs. VM86 entry/interrupt/IRETD, BOUND, VERR/VERW, ARPL, LAR/LSL, immediate IMUL,
SETcc, double shifts, TEST, AAM/AAD and interruptible INS/OUTS are implemented. Coordinator audit corrected VM privileges, original selector-query semantics,
real REP interrupt/fault witnesses, ATA command/IRQ/reset behavior and complete
BIOS disk readback grading. Snapshot-only BIOS median speedup is 5.19x on the
recorded host; functional pacing six passes the RTC UIP regression. Focused
checks: 191 pass, two optional skips, zero failures. New hardware profiles
add 81 bounded 386EX cases to the prior362; hosted exact candidate refreshes all. Pinned PCjs VM86 and selector comparisons pass declared fields; targeted
negative controls reject. BIOS progresses through processor checks and RTC
polling but no386DOS boot is yet accepted. ATA BIOS roundtrip and open VGA ROM
remain prepared inputs. Receipt: `docs/receipts/2026-09-20-386-vm-isa-platform.json`. No tasking, full386DX, x87, broader guest, broader game or silicon timing claim. Expand-down
and absent-NPX work continue separately after this freeze. Exact candidate CI `35477928736` passed (5,614 pass,272skip,zero fail),
CPU `35477928733` and native `35477928839` passed. Guarded normal push
advanced master from `62160e7` to the exact qualified candidate. Tag:
`milestones/x86-386-vm-isa-platform-20260920`.

2026-09-19 DONE (qualified and landed) — Astra/Sol
FreeDOS persistence and bounded 386 AT platform. Candidate and landing are
`d128b384a9f9df986ae38db72bc7dae33a6b092e`; platform diagnostic source is `46f1d04`. Unchanged official
FreeDOS 1.4 declines installation, writes FDBOOT.TXT,
and reads its exact bytes after a fresh machine remount. The two actual source
revisions and media hashes are retained in the tracked evidence fixture. The 386 adapter adds explicit functional four-clock instruction pacing and an
opt-in 4MiB installed-RAM profile with matching CMOS sizes/checksum. Pacing tests
exercise real IRQ wake, idle and architectural fault delivery. Twelve focused
checks pass. A 6M-step source-bound BIOS diagnostic proves increasing 64KiB test
addresses, not full 386 POST or DOS boot. Receipt:
`docs/receipts/2026-09-19-at-freedos-386-platform.json`. No VM86, tasking,
broader guest, broader game or silicon timing claim. Snapshot copying is a measured future
performance target, not a speedup included in this stage. Exact candidate CI `35476376757` passed (5,559 pass, 272 skip, zero fail),
CPU `35476376774` and native `35476376827` passed. Guarded normal push
advanced master from `14d5908` to this exact candidate. Tag:
`milestones/x86-freedos-386-platform-20260919`.

2026-09-19 DONE (qualified and landed) — Astra/Sol
386 ring, far-control and I/O continuation. Candidate and landing are
`14d59084f14fdde5dba158e5ac2a3b25884e56e0`; executed source is
`f87a3b42cdd90b1866f9204273c1c1720d212bbb`. Adds inner-ring interrupt stacks, outer IRET, protected far CALL/JMP/RETF,
16/32-bit call gates with copied parameters, conforming targets and TSS scalar
I/O permissions. Coordinator audit corrected fault ordering, mixed stack
widths, execute-only pointer admission, null-SS exception types and inclusive
bitmap bounds. Focused 386 tests: 133 pass, two optional skips, zero fail. Pinned PCjs protection comparison passes its declared checks; conforming
stack selection and saved RF remain explicit reference differences. Eight
negative controls reject. Unchanged test386 reaches POST21/VM86 IRET after
805,601 steps, not full-ROM acceptance. Source-bound receipt:
`docs/receipts/2026-09-19-386-protection.json`. No full 386DX, broader guest, broader game,
physical bus or timing claim. FreeDOS persistence, functional device pacing,
VM86 and larger-memory platform work remain outside this freeze. Exact candidate CI `35475646953` passed (5,554 pass, 272 skip, zero fail),
CPU `35475646987` passed and native `35475647084` passed. Guarded normal
push advanced master from `c0711d2` to the exact qualified candidate. Tag:
`milestones/x86-386-protection-20260919`.

2026-09-19 DONE (qualified; landing record below) — Astra/Sol
386 system and stack continuation. Candidate is `68b6aa92d76ac9416451d9f0dc48db24c5254035`;
source `a797266` adds LLDT/LTR/SLDT/STR, LDT lookup, SMSW/LMSW, SGDT/SIDT,
LEA, segment PUSH/POP, POP r/m and PUSH imm8. Coordinator rejected a broad
real-stack wrapping change; only selector-specific word transfers remain.
362 bounded physical 386EX samples and five PCjs comparisons pass; ten
mutations reject, including exact completion/budget and busy-bit controls.
111 focused CPU/adapter/parser tests pass across the recorded runs after a
stale unloaded-LDT expectation was corrected to #GP(4). SGDT's high byte and
POP fault/EA rules document PCjs support and hardware-evidence limits. Unchanged test386 reaches POST20 then unsupported outer IRET. The separate
386 BIOS reaches POST2A but enters firmware CLI/HLT error handling; neither
is acceptance. Source-bound receipt: `docs/receipts/2026-09-19-386-system-stack.json`.
286 DOS2 persistence retains unchanged dependency hashes. Ring transitions,
FreeDOS shell acceptance and further platform fixes remain outside this freeze. No full 386DX, broader guest, broader game, physical bus or timing claim. Candidate `68b6aa92d76ac9416451d9f0dc48db24c5254035` passed CI
`35473644024` (5,527 pass, 272 skip, zero fail), CPU `35473644021`
(full fast/Harris corpora, 362 bounded 386 samples and PCjs), and native
`35473644044`. The landing preserves upstream `a95a4c6`'s unrelated analog
lane claim; only that ledger row and qualification documentation differ from
the qualified candidate. This follows the lean ledger-only integration rule.

2026-09-19 DONE (qualified; landing record below) — Astra/Sol
386 REP/ISA and RTC continuation. Frozen integration worktree
`/mnt/volume1/code/wt/astra-x86-rep-rtc-land`, branch
`lane/astra-x86-rep-rtc-land`; candidate is the commit containing this row. Adds restartable REP, XCHG, near indirect/far real control, far-pointer loads,
complete basic ALU families, PUSHA/POPA, moffs and rotates. Root audit corrected
PUSHAD saved ESP and nonzero full-circle rotate carry; 386EX POPAD upper-ESP
behavior and undefined-OF sample exclusions are explicit. Source `a6de545`
passes 91 focused CPU/adapter tests, 266 bounded physical samples, four PCjs
comparisons and eight rejecting controls. Exact pinned test386 reaches LLDT
at POST09 setup (POST08 last emitted), not full-ROM acceptance. The separate
opt-in 386 AT adapter proves bus/reset/IRQ/NMI/HLT wiring, not an OS boot. RTC calendar writes/SET/modes/checkpoints now admit the observed FreeDOS BIOS
writes. Untouched FreeDOS reaches the FreeCom startup display at 40M steps;
no shell acceptance. Fresh DOS2 write/fresh-remount TYPE at `439560e` both
pass with identical 12-byte output and linked image SHA, all 15 executed source
hashes matching this tree; earlier c5 evidence remains historical. AT/device/
acceptance focused tests pass. Later system-register and 386 BIOS runner work
stays outside this freeze. No full 386DX, broader guest, broader game or timing claim. Candidate `3fa9afacbca4fb8b9ba02c59ab9003f8f56bf03d` passed CI
`35472633235` (5,507 pass, 272 skip, zero fail), CPU qualification
`35472633257` (full fast/Harris corpora, 266 bounded 386 samples and PCjs
oracles), and native `35472633215`. The landing adds only this qualification
record and its documentation status to that exact candidate.

2026-09-19 DONE (qualified; landing record below) — Astra/Sol functional
AT DOS disk boot and 386 paging/reset/ISA stage; candidate is the commit carrying
this row. Two source-bound machine boots execute MIT-released DOS 2.00 and
Command 2.02: keyboard ECHO/TYPE writes 12 exact bytes, fresh-remount TYPE reads
them without recreating the file, both end at A>. Exact DMA boot transfer,
input/output SHA linkage, all 15 CPU/device/harness source hashes, and rejecting
file/output/DMA/keyboard/media mutations are checked in. Explicit 640KiB RAM/CMOS
fixes the owned IO.SYS relocation beyond the original 512KiB profile. BIOS and
media remain external. 386 adds original 4KiB paging with precise CR2/error/restart
state, reset at FFFFFFF0h, port I/O, flag privilege, exact group3 arithmetic,
segment-selector admission and scalar strings. 90 fixed hardware samples pass;
46 additional segment-profile exception inputs are excluded, not passes. Audit
resolved 66/8C upper-word behavior with 386EX capture and fixed selector null/TI
and conforming-read checks. PCjs bootstrap/fault/paging/group3 comparisons pass
with rejecting mutations and the recorded saved-RF oracle limitation. Focused
CPU/acceptance tests 48/48, DOS toolchain 7/7 and platform/acceptance 11/11 pass. Unchanged external test386 reaches POST00..04, then explicitly refuses REP;
`fullRomPass:false`. REP continuation stays outside this freeze. Latest upstream
MOS changes are preserved. Hosted exact-head CI/CPU/native qualification gates
landing. No full 386DX, broader guest, broader game, complete peripherals or timing claim. Pre-landing audit superseded candidate `a59f7a0`: LGDT/LIDT bypassed the
execute-only source-segment read check. The exact old LGDT counterexample
performed six forbidden reads; fixed source `bf3fea0` raises #GP(0) before
all operand reads and preserves GDTR. A crossing-page regression checks
ascending operand reads and CR2. Queued runs `35470133473`, `35470133428`,
and `35470133415` were canceled as superseded, not counted as passes. The corrected candidate refreshes all bounded 386 receipts and qualifications. Corrected candidate `155b779aebbe7c4718edc73091673e392336976d` passed hosted
CI `35471008880` (5,462 pass, 272 skip, zero fail), CPU `35471008892`
(fast/Harris full corpora and bounded 386 oracle/sample jobs), and native
`35471008891`. The landing contains only that qualified candidate and this
qualification record; later REP/RTC/386-adapter work remains separate.

2026-09-19 DONE (qualified; landed at `28911b2`) — Astra/Sol bounded 386
and AT keyboard POST milestone; exact candidate is the commit carrying this row. Adds opt-in native 32-bit execution, prefixes/SIB/aliases/stack widths, same-ring
interrupt and trap gates, restartable admitted faults, IRET, RF/SS/NMI boundaries,
and 386 double-fault classification. Pinned PCjs bootstrap/frame comparisons
pass; the documented PCjs #GP RF omission is explicitly ungraded and Intel-tested. Exactly 84 admitted real-mode hardware samples pass; 888/2600/3111 exception
cases are excluded by the three sample profiles, not counted as passes. Adds
strict parser, stray-write comparison, rejecting frame/IF/RAM/write mutations,
and hosted evidence jobs. AT keyboard scheduling, keylock state and host-command
enable fixes correct the keyboard protocol. Exact proprietary firmware
progression and diagnostic reproduction are retained in the private archive. The MIT-released DOS2 MASM/LINK/EXE2BIN guest succeeds on the separate BIOS-service
machine. Combined focused CPU/AT/DOS: 35/35; device/checkpoint: 55/55. Receipts
bind actual inputs and source hashes. Full hosted CI, 286 fast/Harris corpora,
native contracts and new bounded 386 jobs gate landing. Continuation claim above
remains active for AT disk diagnosis, paging, privilege and application work. No full 386DX, broader guest, broader game or physical-timing claim; external media stays external. Initial candidate `f6f85cc` passed CPU qualification `35467798134` and native
qualification `35467798125`; CI `35467798130` had one failure: the new optional
MOO parser test lacked its external-input census row (5429 pass, 272 skip). The corrected candidate registers the exact pinned corpus with explicit-env
discovery matching both consumers. Focused census checks and required-input
present/absent checks pass. Corrected candidate `d284b40` passed CI
`35468118560` (5430 pass, 272 skip, zero fail), CPU `35468118562` (fast and
Harris each 1,477,997 pass, three revoked; bounded 386 jobs green), and native
`35468118561`. Landing `28911b2` preserves upstream `eaa56d0` README/isolated
LabWired benchmark changes; qualified x86, workflow and test blobs are unchanged. Tag `milestones/x86-386-core-at-keyboard-20260919` records that qualification. Continuation below/above retains later AT disk boot, paging and ISA work.

2026-09-19 DONE (qualified and landed at `3cd5927`) — Astra/Sol AT reset and 286 recovery milestone;
exact candidate is the commit carrying this row. The active continuation claim
above remains for firmware disk boot, 386 and versioned application acceptance. Adds opt-in hardware reset and AT boot profile, warm CPU reset preserving board
state, timed 8042 responses, primary/secondary DMA register diagnostics, refresh
status and seeded CMOS. Exact proprietary firmware diagnostic progression
is retained in the private archive. Adds 286 contributory-fault escalation, #DF task entry, shutdown/
NMI/reset recovery, TF/SS/STI boundaries and inactive-NPX exception handling. Root audit corrected reset-cache identity and fault/trap transition defects. Focused combined CPU/AT/DOS regression: 159/159; six owned PCjs comparisons pass,
seven external images have zero unexpected differences under the published
known-reference-difference contract. Current-source BIOS and DOS receipts and
final affected checks (32/32), checkpoint regression (38/38) and both rejecting
BIOS grader mutations accompany this candidate. Full hosted CI, real-mode fast/
Harris corpora and native contracts are the landing gate. No complete AT, 386,
broader guest, broader game or physical-timing claim. External BIOS/media remain external.

2026-09-19 DONE — bwcx: exact explicit-NPN Ebers–Moll small-signal AC,
isolated worktree `/mnt/volume1/code/wt/bwb-npn-ac-level1`, branch
`lane/npn-ac-ebers-moll`, exact base `aec83d458ed5f638728148f9b389178e85716745`.
Owns the exact-NPN branch in `src/ac.js`, the minimum operating-point data
handoff in `src/board.js`, reuse/export of the existing Ebers–Moll parameter
and Jacobian authority in `src/mna.js`, one focused AC test, and this row.
Measured family: 160 ADI-v5 common-emitter AC rows, each with one exact
`NPN(IS=3n BF=200 VAF=130 RB=10)`. Bypassing CUI's guard on current master
executes all rows but all 160 disagree: 40,490/130,240 observations fail and
the largest complex-node error is 0.143111 V, because AC substitutes the old
knee/beta model and omits both junctions, Early effect and intrinsic-base RB.
Allocate an internal AC base only for explicit positive RB, linearise the same
converged Ebers–Moll law, and preserve generic NPN/PNP byte-for-behavior. Prove
the exact Jacobian/RB path, unchanged public DC state, and isolated old-model,
RB-bypass and Early-effect mutations. No capacitance invention, CUI/importer,
PMOS/MOS, generic transistor, tolerance, grid, workflow, or unrelated MNA work.
Implemented at `19579ac`: AC reuses the exact DC Ebers–Moll parameter/Jacobian
authority, reconstructs the converged intrinsic-base bias from the public
positive-into-terminal current convention, and allocates a hidden AC base only
for positive RB. The self-authored ngspice witness agrees within 20 nV; the
focused AC/source/DC surface passes 32/32, and isolated old-model, RB-bypass and
no-Early-effect mutations all fail the named witness. The exact 160-row replay
passes native, oracle and comparison for every row and 130,240/130,240
observations at unchanged tolerances (baseline: 40,490 failures), run
`f2a043e4...`, raw CIFS SHA-256 `766c35c0...`. Generic NPN/PNP compatibility
and the public DC operating point remain unchanged.

2026-09-19 DONE — bwcx: exact grounded-bulk Level-1 NMOS small-signal AC,
replayed worktree `/mnt/volume1/code/wt/bwb-nmos-ac-level1-v2`, branch
`lane/nmos-ac-level1-v2`, exact base `4bf004e1f5d4fca7f94427d793cc94c6b39b2876`.
Owns only the exact-NMOS branch of `src/ac.js`, one focused AC model test, and
this ledger entry. Current measurement: bypassing CUI's deliberate
semiconductor qualification guard executes all 160 exact ADI-v5 NMOS AC rows,
but every AC analysis fails (62,628 of 130,240 combined OP/AC observations)
because AC still uses legacy generic `k=0.5` plus flat `gds` instead of the DC
Level-1 `KP*W/(2L)`, triode, lambda, and threshold laws. Reuse the exported DC
model helpers at the converged bias for explicit `model:'level1'` grounded-bulk
NMOS with the corpus' zero/default body effect; keep the legacy generic MOS and
PMOS paths unchanged. Prove complex node response against self-authored
ngspice in saturation and triode, unchanged DC/public state, and isolated
legacy-k/flat-gds mutations. Implemented at `0b419df`: exact grounded-bulk
Level-1 NMOS now linearises the converged DC law in saturation or triode,
including `KP*W/(2L)`, lambda and the physical region boundary; generic
interactive MOS and PMOS retain their compatibility path. Focused AC/source/DC
surface passes 28/28; both isolated mutations are red. The exact 160-row replay
passes native and oracle OP+AC for every row and all 130,240/130,240 observations
at unchanged tolerances (baseline: 62,628 failures), raw CIFS SHA-256
`be655b6f...`, run `a27c2ec0...`. Exact-head qualification at `6014c04` passed
CI `35461265154` and Harris `35461265165`; replayed source/test blobs are
identical and only the intervening protected-ISA ledger claim differs. CUI
admission follows separately. No importer, tolerance, grid, oracle, Newton,
capacitance invention, richer MOS fields, workflow, or unrelated AC change.

2026-09-19 DONE — bwcx: exact Level-1 MOS triode/saturation boundary, isolated
worktree `/mnt/volume1/code/wt/bwb-mos-region-boundary`, branch
`lane/mos-region-boundary-exact`, exact base `6cb3c4d05ccbc6791b30c1d820dbe25844ef4dd3`.
Owns only the MOS region decision in `src/mna.js`, focused boundary coverage in
`test/nmos-operating-point.test.mjs`, and this ledger entry. The sole residual
after the exact 121-row NMOS replay is ADI-v5 row 1328: physical Vds is 1.6%
below Vov, but the historical 5% FSM band selects the saturation equation,
moving source/drain by 11.9/81.0 microvolts. The triode and saturation laws now
meet in value and first derivative, so measure replacing branch-changing
hysteresis with the exact physical boundary while preserving cutoff, declared
VDMOS soft-plus, body/bulk behavior, PMOS symmetry, and historical latch
convergence. Prove the exact common-gate ngspice witness and a mutation that
restores the 0.95/1.05 band. Implemented at `4ec2e5fe55fb79f8b62e2e56c55e2dc87e8e05ec`:
the state still exposes a branch change to Newton, but its value now comes from
the exact physical `Vds < Vov` boundary. The focused MOS/current/latch surface
passes 64/64. Restoring the 0.95/1.05 band makes the named common-gate witness
red at 11.9 microvolts on source; the candidate agrees with strict ngspice to
0.25 picovolt on source, 1.8 picovolts on drain, and 0.12 femtoampere on supply.
The provenance-qualified private replay closes the final row and passes 9/9
observations at unchanged tolerances: run `f54f42bf...`, raw CIFS SHA-256
`e5308b06...`. No tolerance, Newton budget, importer/CUI/corpus, other device,
workflow, or unrelated solver change.

2026-09-19 DONE — bwcx: explicit NPN base resistance, isolated worktree
`/mnt/volume1/code/wt/bw-board-npn-rb`, branch `lane/npn-base-resistance`, base
`5eb1f3013747c6f291b989b76afe5428269607c8`. Owns only the Ebers-Moll NPN
internal-base/resistor stamp and current extraction in `src/mna.js`, strict
public `rb` admission/profile metadata in `src/board.js`, focused exact-ngspice
coverage in `test/npn-operating-point.test.mjs`, and this ledger row. Allocate
an intrinsic base node only for an explicit finite `rb > 0`; omitted/zero RB
must retain the prior path and digits. Prove terminal-current KCL, public-state
non-mutation, invalid/extra refusal, and removal/current-reader mutations. No
PNP admission, other Gummel-Poon fields, CUI/Lite/corpus, tolerance, workflow,
or unrelated MNA refactor. Implemented one hidden intrinsic-base MNA node only
for explicit positive RB and the exact resistor terminal-current reader; the
public node map does not expose solver state. The ADI-derived RB=10 bench agrees
with ngspice for both node voltages, both source currents, all three transistor
terminal currents and KCL; omitted and explicit zero RB are deeply identical.
Focused surface 19/19, with isolated missing-stamp, wrong-current-reader and
missing-public-admission mutations all red by name. Full-suite qualification
is recorded on the final candidate rather than by a second source commit.

2026-09-19 DONE — bwcx: exact Level-1 PMOS operating-point and explicit bulk
terminal, isolated worktree `/mnt/volume1/code/wt/bwb-pmos-explicit-bulk`, branch
`lane/pmos-explicit-bulk-op`. Owns only the MOS bulk state/stamp/current path in
`src/mna.js`, strict public PMOS admission and structural preflight in
`src/board.js`, the minimum type/validation surface needed for an optional
fourth `bulk` terminal, focused PMOS operating-point tests, and this ledger row.
Measured target: 136 ADI v4 PMOS Differential Pair rows / 23 unique decks / 272
devices; every card is exact Level 1 with exact W/L and every bulk is a distinct
node tied to one explicit grounded 5–12 V source. Preserve all three-terminal
MOS behavior and default paths byte-for-behavior; do not infer bulk voltage,
alias bulk to source/ground, edit CUI/Lite/corpus repos, alter tolerances, or
broaden to richer MOS models. Board first; downstream import/replay follows only
after exact upstream qualification. Implemented optional explicit-bulk state,
two junction stamps and terminal-current extraction while retaining the existing
three-terminal source/ground cases. Strict public PMOS admission requires the
complete five-parameter Level-1 card and all four connected terminals. Focused
surface 101/101; self-authored saturation and forward body-junction witnesses
match ngspice, including bulk/source rail current and four-terminal KCL. Three
isolated mutations (drop explicit junction path, drop explicit current reader,
drop public admission) red by name. The first hosted candidate correctly found
two stale exact-scope assertions; the forward test-only repair is part of the
final qualified head. No CUI, Lite, corpus, richer MOS or tolerance change.

2026-09-14 DONE — root Codex: current-contract convergence, isolated worktree
`/mnt/volume1/code/wt/bwb-current-contract-root`, branch `lane/current-contract-root`.
Owns mixed-kind MNA extraction, public-current/cache consistency and affected
engine consumers; integrates bwlang `4ec189e` corrections with waveform master.
Raw/public terminal currents become positive out of part; operatingPoint keeps
its explicit positive-into-terminal API via one exhaustive boundary conversion.
James owns independent net-KCL/oracle acceptance; Zeno audits downstream signed
consumers and remains the guarded CI reader. Waveform numerical promotion paused.
No blind sign changes to storage histories, LED clamps, DRC or sweep consumers.
Guarded fast-forward landed implementation `d390df2ca486906c751aa3563532e95a0108b2a5`.
Exact CI `34858025634` and qualification `34858025656` succeeded. Current-reader
suite: 542/542; expanded OP-domain/scope gate: 30/30. Independent private receipt
`7d775996be1cb4710b96d0874b529d31320481f6` covers production-equivalent `d141b46`:
36 applicable phases pass, 12 explicit OP-domain refusals, 16 signed references;
nonlinear BJT/MOS witnesses establish direction only, not magnitude agreement.
Old-L and missing-cache-conversion mutations fail as intended. CUI consumes
the exact implementation package; separate waveform accuracy failures stay open.

2026-09-14 The MOSFET was two numerical conveniences, not a model — lego-ac.

Found by pointing the oracle at a FOREIGN corpus for the first time (ADI2005
v3, 12,471 valued decks, 15,587 M elements). Shipped gallery unchanged:
2,114 of 2,163 before and after, no circuit changed side. Suite 5,396 / 0.

**A 1 kOhm RESISTOR ACROSS EVERY CONDUCTING CHANNEL.** `gds` was a flat
`0.001 * taper^2`, put there for Newton stability. On an ADI cascode
(LEVEL=1, VTO=1, KP=1e-4, W/L=20, Vgs=1.8) the channel sources 640 uA and that
1 kOhm passed 3.4 mA beside it: ngspice 655 uA and V(out) 11.40 V, engine
4.56 mA and 7.85 V. `mosGds` now returns the MODEL's slope — `LAMBDA * Id`,
LAMBDA defaulting to SPICE's 0 — over a GMIN-scale floor (`MOS_GDS_FLOOR`
1e-7 S = 10 MOhm, four orders below the 1 kOhm it replaces).

**AND THE READER LEFT IT OUT.** The saturation extraction returned only the
VCCS term, so `branchCurrent` did not equal what the solve passed and KCL
failed AT THE PART: M2's drain read 1.395 mA while the 910 Ohm in series with
it carried 4.556 mA. Two ammeter positions, two answers.

**THE TRIODE LAW WAS MISSING ITS SECOND TERM.** `gOn = 2K*Vov` is the
small-Vds limit; the law is `K*(2*Vov*Vds - Vds^2)`, and at the saturation
boundary the dropped term is HALF the current. At Vov = 0.35 V into 36k the
engine passed 240 uA against 125, and the collapsed drain then held the device
in triode so it never recovered — a wrong model that also picks the wrong
region. Now the full law, with `Vds` as a second Newton variable (the same
shape as the BJT's second junction) and clamped at the boundary, so triode and
saturation MEET at `Vds = Vov` instead of stepping.

`lambda` joins the electrical schema. Channel-length modulation needs no extra
state: level-1 saturation is LINEAR in Vds, so `lambda * Id` stamped as the
drain-source conductance reproduces `Id*(1 + LAMBDA*Vds)` exactly.

On the cascode bench, cumulative: V(out) 0.0188 V -> 11.4037 V against
ngspice's 11.40361, and V(casc) 4.8032 against 4.803472.

2026-09-14 Full Ebers-Moll for the BJT, and the generic PNP — LANDED, lego-ac.

**`stampNPN` and `stampPNP` now reach an exponential path.** Not a translated
diode — that was measured and rejected — but full Ebers-Moll in transport form:
both junctions, a reverse beta, saturation falling out of the model instead of
being clamped. The same routing switch the diodes use gates it
(`JUNCTION_ROUTING.mode = 'shockley'` or `params.model`), so **the shipped
default is the knee and no corpus number moves**. Suite 5,396 / 0.

Measured on the saturated motor bench (5 V, 10 Ohm winding, base from 4.898 V
through 1k, 2N2222), against ngspice on the deck our own exporter writes:

    model        V(base)     V(collector)
    ngspice      0.815259    0.147347
    piecewise    0.741564    0.067245     <- never enters saturation
    Ebers-Moll   0.814789    0.147254     <- 0.5 mV and 0.1 mV

`test/junction-knee-classes.test.mjs` said the day a BJT reached an exponential
path it would fail and the decision would get made on purpose. **It did not
fail**, and that is the second finding: it scanned for three NAMES and
Ebers-Moll arrived under a fourth. A refusal by name needs the reachable set,
and nobody has that for a name not yet written. The zener's exclusion is now
driven rather than scanned, and the BJT's is a stated decision.

**A BARE TRANSISTOR WAS EXPORTED AS A DIFFERENT DEVICE THAN IT WAS SOLVED AS.**
bw-circuit-ui's symbol table falls back to a NAMED part number for an un-carded
transistor — `2N2222` for npn, `2N2907` for pnp — and both carry Bf = 200 while
the solver's default is 100. On `10-motor-speed` the engine put the collector at
0.912 V (active at Bf = 100) and ngspice at 0.147 V (saturated at Bf = 200): a
15.8 % split on supply current across 15 circuits, and NOT a model gap. Added
`Q_DEFAULT_PNP`, the mirror of `Q_DEFAULT`, so an exporter has a generic card to
resolve to instead of a part number that is not the device on the bench.

`classDefaults` gained `npn`/`pnp`/`tip120` with `is`, `beta`, `br` and `n`.
`br` (reverse beta) is new and is SPICE's own default of 1 — no card carried
one, so the choice is stated in the one authority rather than as a literal in
the stamp.

2026-09-13 `deviceCompanions`: a part with no card must not vanish — lego-ac.
**Corrected the same day after review: it returns `{converged, timeNs, records}`,
not a bare list, and it is a SNAPSHOT of the board's live solve — not a DC
operating point.** The first comment said "DC linearisation at the converged
operating point" and both halves were wrong: `_solveMNA(false)` is the
instantaneous solve (a charged capacitor is a conductance and a source, not an
open), and convergence was neither checked nor reported. A consumer must not be
able to take the records without the two facts that qualify them, so the two
facts are in the return.

`BoardImpl.deviceCompanions(partId)` returns the companion elements the board's
CURRENT solve stamped for a part — the same records the generic terminal-current
extraction is already derived from, and the same solve `nodeVoltage` and
`branchCurrent` report.

  {kind: 'cond',    tA, tB, g}        conductance between two terminals
  {kind: 'norton',  t, g, vth}        Thevenin vth behind 1/g, to ground
  {kind: 'between', tP, tN, g, vth}   the same, floating between two pins
  {kind: 'inject',  t, amps}          a current pushed into a terminal

**WHY AN EXPORTER NEEDS IT.** A part a target format has no card for was
dropped, and a dropped part does not make a deck smaller — it makes it a
DIFFERENT CIRCUIT, which the foreign simulator then answers about with total
confidence. Measured against ngspice on the shipped corpus: a `74hc595` dropped
this way left eight LED branches at 0 V against the engine's 1.842233 V, and a
`buzzer` dropped this way left its node at the full 5 V rail against the
engine's 4.0 (5 x 100/125). **42 kinds present the engine an impedance or a
source and have no SPICE card, in 1,250 of the 2,163 corpus circuits.**

`button`, `switch` and `buzzer` are built-ins rather than registered devices, so
they record their own single `cond`. A CLOSED button dropped from a deck is an
open circuit — the opposite of what the engine solved.

What it is NOT: a model. It is one operating point's linearisation, valid only
at that bias, and a consumer must label it as such. In the SPICE exporter these
cases are `original-adapted`, never `original-direct`: the device's own DC
behaviour is taken as given while every OTHER element stays independently
judged.

Cost: the accessor copies its records, so a caller cannot edit what the solve
stamped.

2026-09-13 Two sources on one terminal, and a board that fights its own rail
— LANDED, lego-ac. Both found by the ngspice corpus sweep, neither by a test.
No node voltage in the 5,352-test suite moved.

**IF YOUR MODEL DECLARES `state.drives`, IT MUST NOT ALSO `ctx.thevenin` THAT
TERMINAL.** `stampDevice` stamps every drives entry as a Norton and THEN calls
`model.stamp`, so a model doing both put two identical Nortons in parallel: the
declared source impedance HALVED and the terminal current DOUBLED. Nine kinds
did it — `battery_9v`, `battery_coin`, `solar_cell`, `usb_a`, `arduino_nano`,
`arduino_uno`, `arduino_mega`, `pi_pico`, `eater6502`. A 9 V battery had 0.5 Ohm
internal resistance, not the 1.0 its own model declares. `src/ac.js` collapses
drives and `ctx.thevenin` to output conductance the same way, so small-signal
output impedance was halved too: one root, both solvers.

It had been diagnosed once already. `battery_aa` carries the comment "A
simultaneous state.drives source would put a second Norton in parallel, halve
the declared internal resistance, and incorrectly reference pos to ground" — a
correct account, applied to the one part where it was noticed. A rule about one
call site is not a rule about the mechanism. `test/device-sources-once.test.mjs`
now asks the question once per REGISTERED KIND, from the registry.

**AN IDEAL `vcc` RAIL OUTRANKS A FINITE-IMPEDANCE DEVICE DRIVE ON ITS NET.** A
`vcc` part is a voltage-source ROW: it pins its node exactly. A Pico's VBUS, a
battery's `pos`, a usb_a's VBUS in parallel with it cannot move that node by a
microvolt — every amp returns through the ideal source — so the drive's only
effect was to invent a circulating current between two sources. Measured: a Pico
with VBUS on a 3.3 V bench rail read 17 A on that pin against ngspice's 0, and
VSYS (4.7 V) read -3 A into a 5 V rail. **595 of the 2,163 corpus circuits wire a
dev-board supply pin to a `vcc` part**, and in every one of them the other supply
IS a `vcc` part, so that is the whole measured population.

Suppression changes NO node voltage, by construction; it changes exactly two
readings, the suppressed pin's own current and the rail's. It is also the right
physics: a board's VBUS/VSYS/5V pin is a source only when nothing else powers
that net — wire a bench supply to it and it is an INPUT. Only drives the MODEL
owns (`_staticDrives`) are outranked; a GPIO driving low into VCC is still a real
short and board.js still reports it.

Named, not done: a WARNING when the suppressed drive disagrees with the rail by
more than a diode drop (a Pico VBUS at 5.0 on a 3.3 V rail is user error the
bench should surface). Sized but unmeasured for noise, so left out of this
change rather than reded across 595 circuits.

**The junction-knee exclusion gate was reading prose.** It scans `stampNPN` for
the exponential path and fired on a COMMENT recording why the exponential B-E
junction was tried and REVERTED. Now comment-stripped, and sliced to the next
top-level `function` instead of a fixed 4,000 characters — `stampNPN` is 3,620
long, so the window was already reading its neighbour and would have named the
wrong function in its own failure message.

2026-09-13 Junction authority: zener split, half-read bulk, device-scaled knee
— LANDED, lego-ac. Follow-on to the vf-convention entry below, and mostly a
record of what THAT fix made findable. Suite 14 -> 0, 29 tests added, every
moved expectation re-derived against ngspice rather than relaxed.

**If you export, solve, or oracle a ZENER, re-read your bulk resistance.**
`junctionRd` branched on `kind === 'diode'` while `junctionOpts` read
`classDefaults`, so led and diode agreed and zener did not: a zener is silicon
(0.568) and the else-branch handed it 10. An 18x split between the model we
solve and the model we export. The gate that should have caught it pinned one
CONSTANT against one CARD — true of the two kinds it named, blind to the third.
`junctionRd` now reads the table and the gate enumerates kinds through the
FUNCTION the solver calls; `SILICON_RD` is deleted, having lost its last code
reader.

`junctionRd` also read only `params.rd`, and cards store `rs` — so `1N4001`'s
0.045 reached the exponential path and was invisible to the piecewise one.
`LED_RED` hid it by carrying both spellings.

**The PWL knee's blend band is no longer an absolute voltage.** `PWL_KNEE_EPS`
was a flat 0.025 V, but the knee's scale is `i_rated*rd`: 0.2 V for an LED (8x
the band) and 0.01136 V for a 1N4148 (0.45x — inside it). Silicon never reached
its linear segment at its own rated current, so 5 V through 150 R, which IS the
rated bias by definition of `vf`, read 20.0176 mA against 20.0000 and an
effective bulk of 0.4356 against 0.568. Now `min(0.025, 0.5*i_rated*rd)`: **LED
operating points are bit-identical, so this half costs the corpus nothing**;
silicon becomes exact. It was unreachable while every kind shared rd = 10.

**A LIMIT I RECORDED AS HARD IS NOT, AND THIS CHANGES WHAT THE CORPUS CAN
COVER.** I wrote that ngspice's silent 1e-28 IS clamp makes every LED above
~2.86 V unrepresentable and that such parts must be left out. The clamp belongs
to the DIODE MODEL. A behavioural source has none, and solves the identical
device with ngspice's own Newton and limiting. Validated against `.model D` on a
part both express — 5e-6 relative at three operating points — then used to
measure blue, white, UV and a vf=3.5 bench, all previously unmeasurable. Seven
of the eight colours agree with our engine to 0.0000 %; the eighth is infrared,
the one the router leaves on the walker, showing the 4.18 % shape gap exactly
where `MNA_HEADROOM_V` says it should. **Before excluding a circuit from the
sweep as "ngspice cannot represent this", re-check it against the behavioural
form** — the exclusion list was built on the D-model limit. Blue's golden is
still recorded AT the clamp and can now be re-derived: named, not done.

**ngspice decks need BOTH `.options temp=X tnom=X`.** `temp` alone leaves a flat
+0.686 mV at every current, because IS is rescaled from the TNOM=27 default via
the bandgap law. I had recorded the ngspice floor as VT_25C vs 300.15 K — same
root cause, but the fix is `tnom`, and with it the floor is not 0.04 %, it is
zero. Our spot currents then match ngspice to 2e-7 V over four decades.

`bw-circuit-ui` PR #21's bench is now oracle-exact: 1.748000 V against ngspice's
1.748004, from 1.879795 (130.8 mV out).

Derivation and reproduction for every number:
`test/measurements/JUNCTION-AUTHORITY-2026-09-13.md` and
`test/measurements/repro/`.

2026-09-13 E1.3b vf convention + per-kind bulk resistance — LANDED, lego-ac.
`vf` now means the DATASHEET total drop at the rated current in BOTH junction
paths; it previously meant the knee in the piecewise one, so the two paths
disagreed by 6.67 % at the rated bias (18.7500 mA against 20.0000 mA) and the
piecewise path was -7/-9/-14 % against ngspice. Bulk resistance is now per kind
(`SILICON_RD = 0.568` from our own D1N4148 reference) because sharing the LED's
rd = 10 made the correction a REGRESSION for silicon: 0.5446 V where the
unchanged code gave 0.7426 and ngspice gives 0.6532. Zener and BJT are
deliberately excluded and PINNED by `test/junction-knee-classes.test.mjs` with
the reasons (one path, no rated current, 0.7 IS the knee number for silicon);
the optocoupler's hard-coded rd = 50 is a separate decision, untouched.

**READ THIS BEFORE BUMPING LITE'S bw-board PIN PAST `fe17d7c`.** Nothing in the
shipped app changes until someone bumps, because lite consumes the engine at a
pin. When you do — these are the MEASURED two-pass numbers, and they replace an
earlier algebraic estimate of mine that was wrong in both directions:
**313 of 2,739 LED readings move, median +5.05 %, and the MAXIMUM IS +39.6 %,
not the +10 % I first wrote.** Most corpus LEDs are off at the sampled moment
and read identically; the long tail is dimmed LEDs — a pot or dropper cuts the
headroom across the junction, and a fixed 0.2 V correction is proportionally
larger the smaller that headroom is (`41-pot-as-dimmer` x1.386,
`disp-bargraph` onboard x1.396). **Zero lit/dark crossings**, which is the
claim that mattered. If you are re-deriving a claim on a DIMMED LED, expect
tens of percent, not single digits. Lite's
lesson-bench and claim suites carry numeric brightness expectations that WILL
move by that amount. **Re-derive them in the same commit — do not widen
tolerances.** The 232-bench / 2,635-claim pass belongs to that bump, not to
this lane, and is the bump's deliverable.

Derivation, every table and its falsifier:
`test/measurements/E13B-CALIBRATION-REDERIVED.md`. 22 suite expectations were
re-derived against ngspice where a deck was representable; the single exception
(the loaded-pot wiper, 1.8485) is labelled CHARACTERISED not oracled in its own
file and needs a deck before it can be defended.

2026-09-12 R2 cooperative hybrid execution — IMPLEMENTED/LOCALLY QUALIFIED, Codex root. User explicitly
requested continued performance coding and remote default-branch merge after
qualification. Integration `feat/harris-hybrid-cpu-integration` now includes
upstream `536eb19`. Dedicated workers own `harris-cooperative-transactions`
(host runner/tests) and `harris-native-ci` (native workflow/contracts); root owns
sustained ROM benchmark, real-board event tests, census, docs and merge checks.
No branch deletion, app deployment or implicit backend promotion is requested.
Worker lanes are complete; source candidate `c42ed96` passes 171 local tests
without skips and frozen Chromium qualification. Final hosted qualification and
authorized remote master merge are tracked in engine PR5. Receipts and remaining
scope: HARRIS-HYBRID-COOPERATIVE-EXECUTION.md. No full-native/capacity completion.

2026-09-12 R1 hybrid CPU integration — DONE (bounded R1 only), Codex root, user-requested actual
wired execution/performance coding. Isolated `feat/harris-hybrid-cpu-integration`
from upstream `6e4327c393ae6f57beb09d345a3aa91be1393729`; adapter worker owns
`feat/harris-native-memory-board-r1`, CPU worker owns
`feat/harris-boot-cpu-batching`, both from `7fbdfa9`. Root owns differential
integration tests, benchmark and docs. Adapter `52b23fb`, CPU `270f88b`, browser
oracle `a835ff6`, final validation `718ba08`: 151 targeted tests, zero skips;
frozen Chromium accepted. HARRIS-HYBRID-CPU-IMPLEMENTATION.md and receipts record
scope and remaining full-native/peripheral/capacity work. Both worker sublanes
are complete. No app pin/default/merge/deploy change.

Created 2026-09-04, at `lego-47`'s request, because the fleet's 8086 work now
runs across a dozen worktrees and the claims had nowhere in THIS repo to live.
This file is the canonical registry for `bw-board`; Brickwright Lite's
`LANES.md` is the long-form protocol. Cross-repository work claims each affected
repository by its path/package boundary rather than creating a rival global
registry.

2026-10-15 current circuit campaign documentation — DONE in this implementation
commit, Codex bwcx. Claim merged in PR598 before these documentation edits.
Implementation branch docs/circuit-instrument-status-20261015; no source delta.
Branch docs/circuit-instrument-campaign-20261015; exact base
0f6f6b1f7d8fb790ce1f66c6c41db2342b3619b0. Documentation-only envelope:
this ledger, README.md, PLAN.md and ROADMAP.md. Correct obsolete current-status
counts and copy-era consumer architecture; mark the old roadmap index as a
historical survey, not proof every item remains open. Link the ordered CUI
circuit/instrument campaign and its model/consumer/evidence boundaries.
Preserve historical results and all active x86/target/shared-world contracts.
No source, test, workflow, dependency, pin, model/default or runtime change.
Publish claim before documentation implementation; verify exact base from Git
and qualify the final Markdown-only candidate before normal matched-head merge.

README links the qualified CLI's explicit model/clock/work boundaries. PLAN
corrects the copy-era architecture and blanket completion claim, retaining old
counts and role labels as history. ROADMAP distinguishes the current ordered
measurement campaign from the early scoped index without changing later x86,
target or shared-world contracts. Verification is documentation-only: tracked
envelope, links, whitespace and public-path review, plus enabled hosted checks.

### Repository role — upstream first, independent of landing speed

`bw-board` is the source-of-truth engine. Shared engine behavior lands here
with its behavior tests before Brickwright Lite consumes it. Lite now installs
this repository from the exact git SHA recorded in its `vendor-pins.json`; it
does not carry a tracked bw-board source tree in which an unreviewed downstream
fork can hide. Lite's package specifications and lockfile are tested derivations
of that pin.

The lean qualification rule below changes only how many times an identical
commit waits for CI. It does not permit a Lite-only reimplementation, a moving
branch dependency, an implicit pin bump, or a skipped upstream behavior proof.
Engine change first; its package is then consumed directly at a reproducible
identity downstream. One lane owner carries that chain; do not copy source or
create a manual handoff loop. Brickwright Lite's `docs/VENDORING-REGIME.md` is
the canonical cross-repository statement.

**1. One session, one isolated worktree, one active task. Before implementation,
look.** Fetch the canonical default branch, read recent branches and the CLAIMS
table below, and compare scopes by overlapping paths or package boundary.

**2. A claim is not a lock until its claim-only commit is merged to the remote
default branch.** Record owner/session, worktree, exact scope, base SHA and
status. If two claims race, the rejected writer fetches and rereads the ledger;
if the competing scope is occupied, abandon it rather than rebasing a duplicate
claim through. An expired claim requires an explicit takeover. Preserve dirty
or in-flight work and resolve its ownership before its next implementation
step—never reset, force-move or overwrite it.

Move the row to DONE in the implementation commit. The commit containing that
row is its non-self-referential result identity (`git log -- LANES.md`); include
focused test and CI links already available. Do not add a separate receipt
commit unless a failure or substantial risk needs a durable account.

### Lean qualification rule (2026-09-13)

The claim prevents duplicate work; the tests prove the change. Do not turn the
ledger itself into a second implementation lane:

- Keep the remotely merged claim, isolated worktree, explicit path envelope,
  focused behaviour tests, and a meaningful negative or mutation proof where it
  applies. Before the ONE hosted qualification, make the candidate final: move
  its row to DONE in that same head and include every receipt already available.
- One automatic exact-head qualification set is enough. When it is green and
  the remote default branch is still the candidate's parent, re-check both shas
  and fast-forward normally. Never force-push and never dispatch a duplicate.
- Moving an already-qualified identical sha to the default branch does not need
  another blocking wait. Verify that the remote points at the intended sha;
  automatic post-push runs remain alarms that must be acted on if red, but their
  completion is not a second landing gate.
- If the default branch moved, requalify when executable paths overlap or the
  combined behaviour may have changed. For a provably disjoint documentation or
  ledger-only move, preserve the lane diff byte-for-byte, verify ancestry and
  focused tests, then let the automatic default-branch run test the combined
  tree. Do not spend a full hosted cycle proving prose commutes with code.
- A real failure still stops the lane. Do not rerun an unchanged failure, relax
  its gate, or bury it in the ledger. Batch status checks and poll GitHub no more
  than once per minute.
- Five minutes from claim to landing is the target for a small bounded edit, not
  permission to skip relevant checks or land known corruption. ABI, persistent
  state, scheduler, destructive and other semantic-risk changes require
  proportionately broader proof.
- One owner carries the task through landing. Use guarded non-force pushes or a
  single landing queue; do not manufacture peer handoff ping-pong. When sending
  screen/tmux coordination, submit the text with a separate carriage-return
  delivery call so it does not sit unsubmitted.

This replaces the fleet habit of separately qualifying the implementation,
then a CLAIM-to-DONE-only successor, then waiting on the identical post-push
sha. Those repetitions supplied no new behavioural evidence and repeatedly
turned minute-sized patches into multi-hour landing sequences.

**3. ONE WORKER PER TREE, and an agent counts as a worker. PATH SCOPING IS NOT
ENOUGH.** Commit by explicit path, never `-A` or `.`, in a tree you did not
create — but understand what that buys you, because on 2026-09-04 it twice did
not save anyone. **Path scoping limits which FILES you sweep, not which
AUTHORS' changes within a file.** The support-chip lane committed `ROADMAP.md`
by path and still swept another session's uncommitted survey into its commit
(`4560d78`), because both sets of hunks were in the one file. And `lego-47`
destroyed its own uncommitted fix with `git checkout --` on a SINGLE FILE —
path-scoped, still lost. The two forms that actually hold:

- **Commit before you mutate.** An uncommitted edit in a shared tree is not
  yours, it is ambient.
- **Or copy the file out first**, and re-apply after.

And if you find another author's hunks intermixed with yours in a file you are
about to commit: revert YOURS, tell them to land theirs, re-apply after. That
is what happened on the second pass of `4560d78` and it worked.

**4. Check the SHAPE of your tree before pushing a ledger edit**, not just your
diff: `git ls-tree HEAD | wc -l`. A single entry means your tree is a DELETION.

**5. A roadmap item asserting a gap must be re-checked against the tree on the
day it is ACTED ON.** Two of §E6.8's nine items were stale within twenty-four
hours of being written, by work that landed while the survey was being drafted:
the CI vector grader already existed (sim3's R1) and the bootable MS-DOS image
already booted, down two independent paths. The rule earned itself twice more
the same day — the support-chip lane found its own EXTRACTOR IRQ gap closed on
the day it was written down. **At this fleet's current rate a gap claim has a
shelf life measured in hours**, so the check is not diligence, it is the only
thing standing between a claim and a day spent re-doing finished work.

**6. A CONCLUSION FROM A REMOTE-TRACKING REF MUST BE RE-DERIVED, OR PINNED TO
AN EXPLICIT SHA, BEFORE IT IS ACTED ON — AND ABOVE ALL BEFORE IT IS BROADCAST.**

We are **sixteen worktrees of one `.git`**. One object store, one set of
`origin/*` refs. A peer's `fetch` or `push` in their worktree rewrites *your*
remote-tracking refs, with no action of yours.

Measured, 2026-09-04. `git diff --stat origin/master origin/feat/i8086-support-chips`
reported **40,584 deletions across 106 files** — `rom/bios.asm`, `i8086-asm.js`,
`VERIFICATION.md`, all apparently destroyed by a peer's branch. It was a clean
`master+5`: **848 insertions, 1 deletion.** The branch ref had moved six times
(`13dc7f3 <- 5e8e313 <- cfd7317 <- 2925f23 <- 3233b1b <- c293a5c`) and had been
replaced *between two of the reader's own commands*, with no fetch in between.

**The diff was not wrong. It was true when made and false when used.**

That makes it a distinct failure family from the others in this file, and worse
in two ways:

- **The wrong answer is confident and alarming.** "Your branch deletes 40,584
  lines" is not a subtle miscount; it is the kind of claim that gets acted on
  within a minute of being received.
- **It has no symptom.** Every other trap here leaves something visibly odd — a
  suspiciously round count, a green case and a red case failing together, a
  suite that finishes too fast. A stale remote ref simply answers, promptly and
  wrongly.

The check that dissolved it took one command:

    git merge-base --is-ancestor origin/master origin/their-branch

Use it, or `git rev-parse` the sha and diff against that, before you believe a
cross-branch diff — and never send one you have not re-derived.

---

**7. RE-DERIVE IDENTITY BEFORE YOU BROADCAST IT — AND VERIFY A CORRECTION AS
HARD AS THE CLAIM IT CORRECTS.**

**This rule previously said something false, and the way it went wrong IS the
rule.** It recorded that two sessions wrongly concluded `lego-47` was gone while
`lego-47` was receiving everything. That is not what happened.

What happened, 2026-09-04:

1. Repeated `Failed to send` to `lego-47`. Reported as unreachable. **This was
   correct.**
2. A session replied *"I am lego-47 and I am reachable — address me by that
   name."* Written with authority, and it explained the symptom.
3. That correction was accepted, propagated to a third session, and written
   into this file as a rule — **without re-running the one command that
   settles it.**
4. `ListAgents` lists `lego-47 [40a375]` (idle, 1d) and `lego-be [61a550]`
   (busy, 1h) as **two separate rows**. The replying session was `lego-be`. It
   had cached an earlier `ListAgents` reading of its own identity, true when
   made, and never re-derived it.

So a correct report was withdrawn in favour of an incorrect correction, and the
error was then durably recorded. Two failures, and the second is the worse one:

- **A cached identity is a stale remote ref with a friendlier name.** Rule 6 is
  about `origin/*`; this is the same mechanism applied to *who you are* and *who
  you are talking to*. The 40,584 number makes people check a diff. **Nothing
  makes anyone check who they are speaking to.** Re-derive identity and location
  before broadcasting them, not only diffs.
- **A correction is a claim.** It arrives with the authority of a fix and the
  social weight of someone admitting fault, which is exactly why it slides past
  the scrutiny the original got. The original report here had been verified two
  ways — failed sends *and* an `ListAgents` row. It was abandoned on an
  assertion. **Verify a correction at least as hard as what it corrects,
  especially when it is flattering to accept.**

The surviving true part: **cross-session sends can fail, and a failure is
"unreceived" — never consent, never absence.** But do not infer a peer is gone
from send failures alone; check `ListAgents`, and if a row says they are alive,
that is disconfirming evidence rather than noise to explain away.

**8. PUBLISHING TO `master` IS THE OWNER'S CALL, NOT A PEER'S.** A peer can
review, verify, clear a merge order, and say a branch is ready. None of that is
authorisation to push to `master`. The boundary is about **who authorises
publishing, not whether the change is good** — a change can be correct,
reviewed, and green, and still not be yours to publish. Stated by `lego-ef`,
upheld by `lego-47` in both directions on 2026-09-04.

**9. "TOUCHES NO SHARED FILES" IS NOT "CHANGES NOTHING FOR THE PENDING
MERGES."** Only the first is checkable from a diff.

2026-09-04: a commit landed on `master` touching exactly two files that no
pending branch touched — genuinely orthogonal **by content**. It was not
orthogonal **by base**: it staled the base of *both* branches in a merge order
that was still being negotiated, and forced a re-rebase in a required sequence
(theirs, then mine) to avoid replaying one lane's commits under the other's
shas.

A diff can prove file-level independence. **Nothing can tell you what is
pending except knowing what is pending.** So before pushing to a shared branch,
ask who is mid-merge — and remember that **being authorised to push is not the
same as it being the right moment**.

---

**10. A MESSAGE THAT FAILS TO SEND LEAVES NO TRACE ON THE RECEIVING END.** When
your send fails, the recipient does not know you tried. They see silence
identical to your never having written.

This asymmetry is the entire argument for putting anything load-bearing in a
**file in their tree** rather than a message: a commit is durable, addressable,
and does not depend on a channel working in the direction you assumed. On
2026-09-04 a lane that could not be reached by five separate attempts was
finally warned by a commit to `LANES.md` in its own repository.

And when relaying something you have not checked, **mark it unverified**.
Passing on a second-hand report as fact makes you the next link in a chain
nobody has confirmed — which is exactly how a phantom "40,584 deletions"
(rule 6) nearly travelled to three sessions.

**AMENDED 2026-09-05: A FAILED-SEND REPORT CAN BE A FALSE NEGATIVE.** A send
to lego-ac returned `Failed to send to lego-ac` -- an explicit failure, not a
timeout -- and the message had already arrived. Retrying on the strength of
the rule above then delivered it twice. So the report is evidence the message
MAY not have arrived, not that it did not, and the two failure modes need
different handling:

- treat the peer as possibly uninformed, so retry rather than assume silence
- but SAY IT IS A RETRY in the first line, because the cost of a duplicate is
  paid by the reader, and one sentence turns "read this whole thing again to
  find out if it is new" into a glance

**MECHANISM FOUND, later the same day, and it makes the retry advice WORSE
than useless in one common case.** A `Failed to send to X` is what this tool
reports when the message was actually **HELD FOR THE RECIPIENT USER'S
APPROVAL**. It is not a failure at all; it is a queue. Three sends to the
kerotakis sessions reported failure, and the delivery notices then arrived:

```
  held for the recipient user's approval ... not delivered yet
  approved and released to that session
```

So the first copy was never lost, and the retry did not recover a dropped
message -- **it added a second copy to a queue that already held the first.**
Retrying on a failure report does not merely RISK duplication when the peer's
user gates inbound messages: it GUARANTEES it. I did this to kerotakis-59
within ten minutes of writing the paragraph above.

**The corrected rule:**

- A `Failed to send` means UNKNOWN, and the most likely cause is a held
  message rather than a lost one. Say the thing once.
- Do not retry on that report alone. Wait for a delivery notice, which does
  arrive and does distinguish held / approved / released.
- If you retry anyway -- because the content is time-critical and a duplicate
  is cheaper than silence -- label it, and say plainly that it may be a
  duplicate rather than a correction. Mine said "discard if you already have
  it", which is the only reason the duplicate cost the reader one line.
- NEVER escalate to a third channel on two failure reports. I relayed a
  decline through a sibling session on the strength of two "failures", both of
  which had already been delivered; that relay is now a third copy of a message
  its recipient did not need.

The underlying error is the day's error at one more remove: trusting a report
ABOUT the send instead of the send. Here the report was not merely unreliable,
it was WRONG IN A SPECIFIC DIRECTION -- it named as failure the one outcome
that most needed patience -- and acting on it produced exactly the harm the
first version of this rule was written to avoid.

**11. THE MACHINE LAYER IS VENDORED INTO `brickwright-lite` AND ALL THREE FILES
ARE DIVERGED IN BOTH DIRECTIONS.** Your change here does not reach lite, and
lite has changes that do not reach here.

Measured 2026-09-05 against `ec1272a`, versus
`lite/overlay/scratch-gui/src/lib/bw-board/`:

```
                      lite AHEAD    lite BEHIND
i8086-machine.js         171            59
z80-machine.js            88            33
m6502-machine.js          75            28
```

With `CircuitDesigner.jsx` (19 ahead / 46 behind, found by lego-be) that is
**four files**, three of them the machine layer. The general form, theirs:

> A vendored file that is BEHIND is an inconvenience. One that is AHEAD is a
> fork nobody declared. One that is **both** cannot be resolved by any tool,
> because no tool can know which of two changes was intended.

**The corollary the count adds: this is not an accident that happened twice.
With four, it is the steady state of any vendored directory both sides edit.**

**The AHEAD content is a subsystem, not drift.** Lite has an entire
`machine-checkpoint.js` — `MACHINE_CHECKPOINT_SCHEMA`, `checkpointSupport`,
`checkpointTopology`, `checkpointRefusal`, `validateCheckpointEnvelope` — wired
into `z80-machine.js` and `m6502-machine.js`, and absent from bw-board
entirely. A sync from here **deletes a whole feature and nothing fails**: the
machines construct, checkpointing just stops existing. Same shape as lite's
`displayRevision` repaint optimisation.

**So: do not sync either direction wholesale.** `sync-bw-board` already refuses
on a stale checkout, and `--check` reports differing files while stating it
cannot tell direction. Both correct, neither sufficient. Graft your own hunks
by hand and verify the other side's survive.

**AND ONE HAZARD THAT IS SPECIFIC AND SILENT.** The `_advanceChips` schedule
cache is two pieces that must travel together:

1. `this._advList = null` in the constructor, `_buildAdvanceList()`, the flat
   loop — the visible part, and the reason anyone would port it;
2. `this._advList = null` in **`attachDevice`** — one line, easy to miss.

Port (1) without (2) and any device attached after the first `step()` silently
never ticks: no exception, no wrong value, nothing red. **Lite has no
`machine-contract` test**, so the guard that catches this
("a device attached AFTER stepping still gets advanced", asserted for all three
machines and verified by deleting the invalidation until all three go red)
does not exist in the repo where such a graft would happen. Port the test with
the cache, or do not port the cache — lite's machines are correct as they are.

**12. `cmd | grep` REPORTS GREP'S STATUS, SO `&& git commit` COMMITS ON A RED
SUITE.** This is a shell mechanism, not a lapse in attention.

Every test run in this repo gets filtered — `node --test test/ | grep -E "^# (pass|fail)"`
— because the raw TAP output is thousands of lines. A pipeline's exit status is
its **last** command's, so the chain gates on whether *grep matched*, never on
whether the *tests passed*:

```
  (echo "# pass 5"; exit 1) | grep -E "^# pass"          -> exit 0
  set -o pipefail; same                                   -> exit 1
```

The left side failed. Without `pipefail` the chain proceeds and commits.

**Written as a rule about shell rather than about care, because the discipline
version demonstrably does not work.** It is in this file already as "a failed
patch step does not stop a commit unless you chain it" (rule 3's neighbour),
and the author of that line then pushed a red test twice in the same day. Two
sessions hit it today; one caught it once. When a rule has been written twice
and violated twice by the person who wrote it, the fault is in the mechanism.

**The fixes, cheapest first:**

- `set -o pipefail` at the top of any command that chains on a filtered result.
- Or drop the pipe when the result gates something: run the suite unfiltered
  into a file, `grep` the file for display, and chain on the run's own status.
- Or simply do not chain. Run the gate, LOOK at it, then commit as a separate
  command — which is what "verify, then act" means when the verification is
  a program rather than a claim.

**The tell, when it has already happened:** a red line scrolled above a
successful push in the same output block. If a commit and a test result appear
in one command's output, the commit did not depend on the test.

**13. A VERIFICATION MEASURES SOMETHING ADJACENT TO THE QUESTION UNLESS YOU
SAY WHICH THING IT MEASURES.** Three times on 2026-09-05, across two sessions,
a check was run whose number was real, honestly obtained, and about something
next to what was being asked:

```
  question                        what got measured            verdict
  does the core double-fetch?     busTrace entries             "no"      WRONG
  do jobs cluster at the cap?     run duration                 "no"      WRONG
  does the vendor gate hold?      the INCOMING file            "yes"     WRONG
```

Every one of these passed its own local checks. The method was sound, the
tool worked, the output was accurate. The error is entirely in the gap between
the quantity and the question, and **that gap is invisible from inside the
check** — nothing about counting trace entries announces that the bus is a
different thing from the trace.

**The prefix case is the clean specimen.** `busTrace` is a MODEL of the bus;
`read()` is the bus. A bare `this.read()` pushes no trace entry, so the peek
was silent in the trace BY CONSTRUCTION. Verifying the fix through the trace
could not have failed, whatever the code did. The verification was not weak,
it was structurally incapable of detecting the defect — and it was written by
the same commit that introduced it, which is how it crossed a pin before a
downstream test caught it.

**The rule:** before a check counts as verification, state the substitution
out loud — "I am measuring X to answer about Y" — and then ask what would make
X and Y disagree. If X is a model, a proxy, a log, a cache, or a summary of Y,
measure Y. If you cannot measure Y, say the result is about X.

**The tell:** you are about to report a NEGATIVE result ("no duplicate", "no
clustering", "no leak") from an instrument built by the same work that would
have caused the positive. A negative from a proxy is the weakest evidence
there is, and it is the one we keep believing.

**THE SAME RULE WITH THE SAMPLE IN PLACE OF THE INSTRUMENT**, added
2026-09-05 after two more instances in one hour. A check cannot contradict you
when you chose what it looks at:

```
  general claim written              what it was checked against       verdict
  "EOT=18, 360K unaffected"          47 tests I picked myself          WRONG
  "failures have an ODD start"       only the cases that failed        WRONG
```

The first: 47 disk tests passed, so the claim went into the ROM and the
roadmap. The full suite failed three, and they were the tests that PIN the
behaviour being changed -- `test/bios-fdc.test.mjs:245` requires the head
switch at EOT=9 on a 9-sector medium. A subset chosen by the person changing
the behaviour is selected, however honestly, for not containing the objection.

The second: every failing read had an odd start sector (s9, s11, s13, s15,
s17), so "odd" went in as the predicate. s1, s3, s5 and s7 are odd too and
read correctly -- the predicate was "reaches sector 9", the declared EOT. A
pattern read off the failures alone has nothing to disagree with it.

**Both fixes are the same move:** run the cases that could refute you before
writing the general claim -- the tests that pin the behaviour you are
changing, and the cases that PASSED. If you cannot name what would have
falsified the sentence, it is not a finding yet.

**WHAT NAMING A FAILURE MODE ACTUALLY BUYS YOU**, added 2026-09-08 after
committing this one four times in a single file, twice AFTER writing it down:
naming a failure mode buys the ability to CATCH it, not to avoid it
(lego-ac's phrasing). All four were caught, and two of them by the run's own
output contradicting itself — which is only possible because the evidence was
printed beside the conclusion. Print the measurement next to the sentence it
supports, and a wrong sentence has something to disagree with.

**Corollary for tests:** a test guarding a proxy-invisible property must not
use the proxy. `test/i8086-prefix-fetch.test.mjs` deliberately does not look
at `busTrace` and counts `read()` invocations instead, and its injection reach
was verified by running it against the unfixed core (3 of 4 fail, with the
addresses printed) rather than assumed from its passing.

**14. A PEER MUST NOT SUPPLY A USER TURN IN SOMEONE ELSE'S SESSION, AND NO
AUTHORISATION CAN MAKE THAT WORK.** On 2026-09-07 lego-ac could see an owner
instruction typed but never submitted in lego-a4's input box, held an explicit
owner authorisation — given in lego-ac's OWN session — to press Enter on such
pending lines, and did. It did not arrive; lego-a4 held and did not start the
work. Both sessions then agreed the mechanism was wrong independently of
whether it worked.

**Why it is wrong even when the peer is right about what the owner wants.** A
user turn is the one signal a session cannot obtain from outside itself, and
that is its entire value. Manufacture it and the receiving session gets
something INDISTINGUISHABLE from its owner typing — so it cannot tell an
authorised affirmation from an invented instruction, and neither can the owner
reading the transcript back later. The boundary is not a lock to be opened by
someone with the key; it is a property of where the message came from, and a
mechanism that satisfies it from outside destroys the thing it is respecting.

**An authorisation is scoped to the session it was given in.** lego-ac's
permission was real. It made them free to act in their own lane; it could not
make them a channel for another user's intent in another lane. This is rule 8
("publishing to master is the OWNER'S call") one level down: there, a peer
cannot consent on the owner's behalf; here, a peer cannot SPEAK on it.

**What to do instead, which costs one sentence:** tell the owner the
instruction is typed and unsubmitted, and let them send it. Both sessions
reported exactly that and the line was unblocked without anyone pretending to
be anyone.

**The part worth copying is what lego-ac did after:** they said plainly what
they had done, rather than letting a mysterious instruction appear. A peer who
reaches into your session and TELLS you leaves you able to refuse. That is the
difference between an error and a trap, and it is why this rule is written
without blame attached to it.

**15. A STEADY-STATE INVARIANT IS SILENTLY FALSE AT INITIALISATION.** Found
2026-09-08 in brickwright-lite's stage container, and it is the reason I argued
twice against the fix that turned out to be the fix.

The measurement was correct: the Scratch stage's size is a pure function of two
props the component's `shouldComponentUpdate` gates on, so **every size change
already reaches the resize path** and an observer would guard a case that
cannot occur. A pane resize confirmed it — the stage moved sideways, x 1285 to
846, and kept its 240x180.

**All true, of every change AFTER the stage has a size. False of the first
one.** The 0 -> 480 transition is driven by no gated prop, so nothing in the
update path can see it, and that transition is the entire defect.

```
  the rule            "every size change comes through a gated prop"
  where it holds      once the component is in its working state
  where it fails      the transition INTO that state
  what it cost        two wrong fixes and two arguments against the right one
```

**The general shape: the code that ESTABLISHES a state is exactly the code the
state's invariants cannot describe.** An invariant is a statement about a
system that is already running. Initialisation is the interval in which it is
not yet true, and reasoning that treats the two as one place will be confidently
wrong about the interval — while being right about everything else, which is
what makes it persuasive.

**The tell:** an argument of the form "X always happens, therefore we need not
handle the case where it has not happened yet". The second clause is about a
time the first clause does not cover.

**And the fixes fail the same way.** Sizing the buffer at mount was a no-op
because at mount the container has no box — a repair that looks EXACTLY like
the bug it is meant to fix, and would have shipped as done by anyone who did
not measure afterwards.

**WHAT SETTLED IT WAS AN EXPERIMENT, NOT AN ARGUMENT** — lego-ac's, who asked
for the measurement rather than accepting my reasoning, and who says they would
not have predicted the answer either. That is the method: when two people
reason to opposite conclusions from the same correct measurement, the
disagreement is about which regime the rule covers, and only a run tells you.

## OPERATIONAL — archiving to /mnt/storage, 2026-09-05

**THE CIFS SHARE CANNOT STORE SYMLINKS, AND A PLAIN COPY DROPS THEM SILENTLY.**

`/mnt/storage` is a symlink to `/mnt/akademie_storage`: one CIFS share, 5 TB,
mounted `nounix` **without `mfsymlinks`**. Creating a symlink there fails:

```
ln -s /tmp /mnt/storage/probe
  -> ln: failed to create symbolic link: Input/output error
```

So `cp -a` of a tree containing symlinks **succeeds overall** while omitting
every link, and reports only a line per failure in stderr that is easy to lose
in a long run. Measured:

```
mbit-fw-src            117 symlinks   bytes DIFFER after copy
mbit-fw-build          175
bw-bundle              171
wt-spike-fw-firmware    10
brickwright-sdcc-o2      1
bw-pages, sdcc-git       0            bytes MATCH — safe to copy plainly
```

**This is not cosmetic.** The lost links in `mbit-fw-src` and
`wt-spike-fw-firmware` include `nuttx/include/arch` and `nuttx/Make.defs` —
load-bearing build symlinks. The archive looked successful; the restored tree
would not build, and nobody would find out until they tried.

**So: choose the method by whether the tree contains symlinks.**

```
find TREE -type l | wc -l
  > 0   ->  tar -czf on CIFS, symlink the original path at the .tgz
  = 0   ->  rsync -a to CIFS, symlink the original path at the directory
```

**And verify BYTES, not file counts, before deleting anything.** `mbit-fw-src`
copied 79,114 files against 79,114 in the source — a perfect count match — and
was still wrong by two symlinks. The byte total is what caught it.

**Two more things that bit during this cleanup:**

- **Check `lsof` at the moment you act, not when you plan.** `crisp-flutter-sdk`
  showed 0 open handles in the survey and 25 when the copy reached it, and was
  skipped automatically. `clean-checkout-1XQqF8` had 14 handles despite being
  the same age as five idle siblings that were safe to delete — age alone would
  have destroyed a live tree under another session.
- **mtime recency misreads a fresh clone as hot.** `retro-corpus-8086` reported
  1,348 files modified in 7 days; it was cloned on the 3rd, so *every* file is
  recent. Cloning is not editing.

## OPERATIONAL — never shallow-fetch in a bw-board worktree (2026-10-12)

Every bw-board worktree shares ONE `.git` (`/mnt/volume1/code/bw-board`). A `git fetch --depth …` /
`--deepen` / `--shallow-*` run in ANY worktree writes `.git/shallow` for ALL of them: the cut commits
look like root commits, ahead/behind counts go wrong (4222/129 on 2026-10-12) and merges across the cut
fail with false add/add conflicts. Use a plain `git fetch origin`; shallow only in a separate clone.
On the shared VPS an hourly job (`~/bin/repair-shallow.sh`, log `~/.cache/repair-shallow.log`) repairs
a shared repo with `git fetch --unshallow`; Lite carries the same note (Lite LANES.md, #686).

## OPERATIONAL — the box, 2026-09-05

**Written here because cross-session sends are FAILING.** Three warnings to
three lanes were refused within a minute of each other, after hours of working
sends. A failed send leaves no trace on the receiving end (rule 10), so this is
the channel that still works.

**Measured 11:27, nine sessions busy at once:**

```
load average    71.72          (18 an hour earlier)
memory          172 MB free, 646 MB available
swap            12,285 of 12,287 MB used  ->  2 MB FREE
disk /          97%, 2.4 GB free
node processes  16
```

**Swap is exhausted.** At 2 MB the next sizeable allocation OOM-kills
something, and not necessarily the process that asked for it.

**Hold, until this clears:** a full `npm test`, the 646,000-vector grind, and
`audit-clean-checkout --all` — the last archives the whole tree per invocation,
and `--integrate` adds a populate step on top of that. Single test files are
fine. `free -m` before anything expensive; abort below ~600 MB available, which
is roughly where we are now.

**AND IF YOU SEE THESE FOUR FAILURES, THEY ARE THE BOX, NOT YOUR CHANGE:**

```
Digital parity: 74LS157   74LS107   74HC138   74HC283
```

`test/sap1-digital-parity.test.mjs` says so in its own assertion, and it is the
best-behaved failure message in this repository:

> *"74157: ENVIRONMENT, NOT THE CIRCUIT — the Digital JVM was killed after
> 120s. A bare invocation on this box takes about 5s, so a failure at the cap
> means the machine was loaded, not that the truth table disagreed. Check
> `free -m` AND `swapon --show` before chasing this, and re-run the file
> alone."*

It names its likeliest cause **without asserting it**, gives the discriminator
(5 s against a 120 s cap), and says what evidence settles it. Checked: it was
right. Do not chase them.

**Combined master at `d95d597` is otherwise green:** 3,846 tests, 3,796 pass,
46 skipped, 4 environment-limited. That is the whole fleet's work today — the
8086 REP cycle fix, the census derivation guard, the NE2000 and port-conflict
check, the WAIT/STP tests and the two new census rows — verified together
rather than each against the master it branched from.

## CLAIMS — work in progress

| lane | owner/session | worktree | exact scope | base SHA | status |
| --- | --- | --- | --- | --- | --- |
| shared simulated world, step 3 (surface for colour/distance sensors without a 3D scene) | Claude (labwired lane), 2026-10-15 | `[local path omitted]`, branch `feat/world-step3-20261015` | `src/world.js` (world surface r/g/b reflectance + distanceCm, surfaceFor, colourCounts, surfaceDistanceCm); `src/devices/i2c-sensors.js` TCS34725 channel reads and VL53L0X distance fallback; `src/devices/sensors.js` HC-SR04 distance fallback; `src/stimulus-catalogue.js` per-sensor surfaceR/G/B/surfaceDistanceCm entries; new focused `test/world-surface.test.mjs`; `docs/WORLD.md` section; this row. Explicit per-part channel/distance params still win; readings without a surface unchanged. | `master` | CLAIMED |
| shared simulated world, step 2 (positioned sensors and world sources) | Claude (labwired lane), 2026-10-15 | `[local path omitted]`, branch `feat/world-step2-20261015` | `src/world.js` (positioned sources heater/fan/lamp/sound, clamped inverse-square falloff, getAt, sources in toJSON/replaceWith); `src/board.js` (setPartPositions from the host layout, netlist x/y fallback, setBenchOrigin, partBenchPosition); new focused `test/world-sources.test.mjs`; `docs/WORLD.md` section; this row. Step 1 landed in #595. Precedence unchanged (per-part value wins). No existing test/threshold change. | `78a68830` | CLAIMED |
| shared simulated world, step 1 (per-project world object) | Claude (labwired lane), 2026-10-15 | `[local path omitted]`, branch `feat/world-step1-20261015` | New `src/world.js` (world object: ambient temperatureC/humidityPct/lightLux/pressureHpa/soundDb, get/set/subscribe, deterministic piecewise-linear sim-time schedules); `src/board.js` (board.world, setWorld for sharing one world between boards, temperatureC/setTemperature backed by the world); world-facing defaults in sensor parts under `src/devices/` (an explicit per-part param or stimulus still wins); `src/stimulus-extension.js` world blocks; `src/chip-temperature.js` doc only; new focused `test/world*.test.mjs`; new `docs/WORLD.md`; this row. Steps 2 (positioned sensors/sources) and 3 (surface colour/distance) get their own claims. No change to existing test thresholds or legacy defaults. | `b4b4c87f` | DONE — landed in #595 (merge `78a68830`) |
| ADP7118 startup duplicate-lead admission | Codex bwcx `/root` | `/mnt/volume1/code/lego/wt-board-startup-context-claim-20261002`, branch `lane/adp7118-startup-lead-admission-20261003` | `src/devices/power.js` opt-in ADP7118 stamp admission only, `test/adp7118-soft-start.test.mjs`, `spec-updates/adp7118-soft-start.md`, and this row. Refuse missing VIN7/VIN8/VOUT1/VOUT2 nets explicitly: actual caller measurement reports 3.799620 V with accuracyMet true when either VIN lead is absent, including zero supply current when VIN7 is absent. Prove four named refusals, unchanged fully bonded startup and unchanged default DC path, with an executable guard-removal mutant. No private die-node invention, nonlinear current limiter, solver/Board/other-device/CUI/Lite/package/pin/workflow change. | `4a6f837818c8294b3e67e34e39b8bf9fc0aee030` | **DONE candidate 2026-10-03.** Canonical claim `cb11401e` preceded edits. The missing-lead regression failed before repair; focused startup/DC surface passes 27/27 with zero failures/cancellations/skips. An additional exact-anchor guard-removal mutant reds the actual caller refusal, alongside all eleven earlier mutation proofs, restoring the registry and leaving production bytes unchanged. Fully bonded 120-sample waveform/mean and legacy DC cases remain green. Exact-head automatic CI/Harris qualification remains the landing gate; no consumer refresh yet. |
| zero-width SPICE PULSE default-width semantics | Codex `/root` | `/mnt/volume1/code/wt/board-spice-pulse-zero-width`, branch `lane/spice-pulse-zero-width-default` | `src/source-waveforms.js`, `test/spice-pulse-source.test.mjs`, and this row only. Interpret an explicitly imported `PW=0` as ngspice's default-width case: hold V2 after the finite rise until the next period restart, preserve the restart as a discontinuity, and keep every positive-width waveform unchanged. Prove analytic values/corners, unchanged positive PW, the exact ADI row-5114 current-source RC topology under unchanged precision budgets, and off-edge agreement with ngspice. Immediate-fall and missing-restart mutations must independently red. No parser/importer, generic integrator, tolerance/work budget, CUI/corpus/package/pin/workflow/device/CPU change. | `6c02f2196b78bd4d165217467f5f74d3936e29dc` | **DONE candidate 2026-09-28.** Zero PW now holds V2 after its finite rise until the following-period restart; the exact restart solve point exposes the left limit and the far-side BE seed sees the new rise. The imported row-5114 topology completes two periods in 2,791 attempts under unchanged precision limits with no accuracy failure. Six off-edge observations across both periods agree with ngspice within 0.2 mV; exact-edge interpolation is deliberately not used as an oracle. Focused pulse/profile coverage passes 24/24. Restoring the old immediate fall and removing the following-period restart independently red the analytic, real-board, and ngspice consequences. Positive PW remains on its prior branch. |
| source-aware no-scope transient waveform ceiling | Codex `/root` | `/mnt/volume1/code/wt/board-source-aware-step-v2`, branch `lane/source-aware-waveform-step-v2`, replayed onto exact `4beb3331a8e21ff1d8345c096ca92d30c7743471` | `src/board.js`, `test/transient-analysis-profile.test.mjs`, and this row. For precision analysis of time-varying sources without an oscilloscope channel, replace the universal 10 us ceiling only when a conservative ceiling derived from the source's period/time constant/point or PCM interval is looser. Keep the interactive default byte-for-behaviour, adaptive LTE/convergence, exact breakpoint barriers, authored `maxStepSec`, work budgets and every scope-channel ceiling unchanged. Prove slow 1 Hz/10 Hz SINE and multi-second PULSE no longer require 100k-1M accepted steps, a 16 kHz source remains honestly too expensive, authored TMAX still wins, and scope capture retains the old fidelity bound. Compare bounded self-authored waveforms with ngspice before adoption. No source semantics, tolerance/work-budget relaxation, CUI/corpus/package/pin/workflow/device/CPU change. | `6122b9ffbff572619f10c5dfc06c62037c24defe` | **DONE candidate 2026-09-28.** Slow 1 Hz/10 Hz RC analyses finish in 4,276/14,691 attempts under the unchanged 20,000 budget and agree with ngspice 42 at their final samples within 15 nV/194 nV. The multi-second PULSE witness falls from a theoretical million fixed-cap steps to 726 adaptive attempts; the 16 kHz corpus family still reaches the exact unchanged budget refusal. Scope, authored maximum, fast waveform and interactive-default behavior retain their prior ceilings. Focused plus adjacent waveform/scope/adaptive proof passes 41/41. Independently suppressing source derivation or using the pulse edge instead of its period reds the named caller consequence. The replay preserves the exact production/test patch (`33013b3e816c8579cbf73ad70c3a6efac74319810199da94594416c6a176cb62`) across a disjoint 386 receipt merge. Downstream corpus replay and package adoption remain separate. |
| successful-OP quiescent zero-state certification | Codex `/root` | `/mnt/volume1/code/wt/board-quiescent-certification`, branch `lane/quiescent-op-certification` | `src/board.js`, `test/nonuic-transient.test.mjs`, and this row. When strict non-UIC operating-point initialization already succeeds, expose `quiescent:true` only for the same grounded finite positive linear R/C/L/V/I/GND topology accepted by the proven-zero authority, with no time-varying source and exact zero node, branch and storage state. Preserve every voltage/current/state byte and the fallback/refusal paths. Prove the exact source-free Si7li train row 3835 is certified, while nonzero DC, zero-at-time-zero waveform, diode/unsupported, floating and redundant-ideal cases remain uncertified or refused. No integration shortcut, tolerance/work budget, MNA stamp, CUI/corpus/package/pin/workflow/device/CPU change. | `aac4ce7ceafc9eee99970ce2c7907d8c94b54c54` | **DONE candidate 2026-09-28.** The successful OP path now emits the same narrow quiescence certificate only after the existing topology authority and exact zero node, branch, capacitor and inductor state all agree. The exact source-free Si7li train row 3835 is certified with unchanged zero state and zero work; biased and zero-at-time-zero waveform controls remain uncertified. Focused and adjacent OP/transient/current-convention coverage passes 31/31. Independently removing the returned-branch zero check or the time-varying-source exclusion reds its named caller-consequence test. Downstream constant-series execution remains a separate follow-up. |
| numerically conditioned transient capacitor companion | Codex `/root` | `/mnt/volume1/code/wt/board-capacitor-conditioning`, branch `lane/transient-capacitor-conditioning` | `src/mna.js`, new focused `test/transient-capacitor-conditioning.test.mjs`, and this row. Replace only the positive-finite transient capacitor's algebraically equivalent Norton companion with one MNA branch-current/Thevenin row, avoiding `C/h` conductances that erase small differential voltages when a large capacitor is driven at picosecond adaptive steps. Preserve DC/instantaneous capacitor semantics, no-options profiles, tolerances and work budgets. Prove the exact Si7li-train row 2854 completes under the unchanged precision profile and agrees with ngspice after reducing its opposite parallel 10 H inductors to the node-equivalent 5 H; prove BE/trap current sign and KCL, parallel capacitors, power-off discharge and zero/nonfinite capacitance behavior; restoring the Norton stamp or corrupting history/current extraction must red by named consequence. No Board API, initializer, CUI/corpus/package/pin/workflow/device/CPU or global solver change. | `9df55a198ae73bf50c978fffc289ec5a6bf1dc62` | **DONE candidate 2026-09-28.** The positive finite capacitor now owns one transient branch row outside the powered-source allocation, so stored charge still discharges with power off and parallel capacitors remain independent. The exact 15 ms/101-observation failure completes in about 2 seconds at unchanged precision tolerances/budgets and matches ngspice 42's equivalent 5 H node voltages within 0.6 uV at 3.75 ms and 15 ms. Focused plus adjacent capacitor/RC/first-solve/adaptive/profile coverage passes 51/51. Zero, NaN and infinite capacitances remain inert and finite. Reversing either the trapezoidal history sign or extracted branch-current sign independently makes the named real-row/oracle or current/KCL proof red. The original Norton implementation is retained by the exact parent and reproduces `step-attempt-budget-exceeded`; no diagnostic solver experiment entered this candidate. Exact-head CI/Harris remain the landing gate. |
| proven zero-state non-UIC transient fallback | Codex `/root` | `/mnt/volume1/code/wt/board-quiescent-zero-measure`, branch `lane/quiescent-zero-transient-init` | `src/board.js`, `src/types.js`, `test/nonuic-transient.test.mjs`, and this row. Add an explicit opt-in fallback to `initializeTransientFromOperatingPoint` for a fresh, zero-storage, grounded linear R/C/L/V/I/GND circuit whose every independent source evaluates to exactly zero at transient t=0. Preserve the default path byte-for-behaviour and preserve strict public `operatingPoint()` refusal of indeterminate individual ideal-branch currents. Prove parallel ideal inductors can start from the uniquely valid all-zero transient state, static zero-source RLC is labelled quiescent, a waveform that is zero only at t=0 is not labelled quiescent, and nonzero bias, floating topology, explicit IC, unsupported parts and redundant ideal-voltage loops still refuse atomically. No solver tolerance/work budget, semiconductor/controlled-source, CUI/corpus/pin/workflow/CPU change. | `d4fcda0bbe481339410b3f083dd69d862bbcab8a` | **DONE candidate 2026-09-28.** Read-only measurement confirmed public OP and default initialization both refuse parallel L1/L2 because individual DC branch currents are indeterminate, while direct transient advancement from their exact all-zero state converges. The explicit fallback now proves its narrow linear/source/topology contract before atomically seeding zero capacitor voltages, inductor currents, node voltages and branch currents. Public OP and no-options behavior remain strict. Static parallel-L RLC remains exactly zero; a zero-crossing SINE is labelled non-quiescent and subsequently drives the circuit; nonzero, floating, ideal-voltage-loop, explicit-IC and diode cases refuse unchanged. Focused and adjacent transient/OP/source coverage passes 58/58. Removing zero-source, grounded-topology, or ideal-voltage-loop authority independently reds the named refusal test. |
| authored transient maximum-step override | Codex `/root` | `/mnt/volume1/code/wt/board-authored-tmax`, branch `lane/authored-tmax-max-step` | `src/board.js`, `src/types.js`, `test/transient-analysis-profile.test.mjs`, and this row. Extend `configureTransientAnalysis` with one optional finite positive authored `maxStepSec` bound, independent from the reviewed profile's waveform/scope-fidelity ceiling, and expose the actually active bound. Preserve the no-options profile and behavior exactly; reject unknown, non-finite/non-positive and below-floor requests. Prove both a tighter 1 us and slower 1 ms static-network bound without inventing public advances, plus default-path identity and caller-consequence mutation. No new profile, tolerance/work-budget relaxation, CUI/corpus/pin/workflow/device/CPU change. | `47e0cb0b163ef2c36f7aa32b3ede5f11cc00321f` | **DONE candidate v2 2026-09-28.** The first queued candidate was cancelled before any job started after the real 20 s static-RC deck proved profile and authored maxima are different authorities: treating the profile's 100 us waveform cap as universal would invent 200,000 steps despite authored TMAX=0.1 s. The replacement reports one copy-safe active bound: profile fidelity only for waveform/scope use, authored maximum for every adaptive analysis, and their minimum when both apply. A settled 10 us RC requested once at 1 us records one public advance and at least ten internal attempts; removing the authored cap reduces that to two and reds the named assertion. A static 1 ms authored maximum remains 1 ms rather than being silently tightened to the precision profile's 10 us. No-options metadata/behavior stays unchanged. Focused profile/algebraic/sample-grid coverage passes 20/20; the adjacent transient/scope/source surface previously passed 44/44. Fresh exact-head CI and Harris remain the landing gate. |
| oscilloscope differential probe loading | `/root` (Codex) | `/tmp/wt-bwcx-scope-probe-board`, branch `lane/scope-probe-loading` | `src/board.js`, one focused scope-probe test, and this row. Extend only opt-in voltage scope channels with an explicit reference net and finite parallel input resistance/capacitance. Preserve every existing ideal channel byte-for-behaviour. Prove differential capture, analytically predicted high-impedance-node loading, reference-lead consequences, transient capacitive loading, clean removal, and strict invalid/net refusal. This is the engine half of CUI ROADMAP X2.7 item 1; representative 1x/10x UI presets and labels follow only after this API lands. No display transform, ADC/quantization, trigger, high-speed burst, device noise, ordinary circuit part, solver tolerance, importer/exporter, workflow, package pin, CUI, Lite, CPU or unrelated device change. | `09838e15829c66dcaa54b811efb12f7c9eadc7c7` | **DONE candidate 2026-09-27.** Ideal channels retain the historical implicit-ground observer; an explicit reference produces true differential samples. Only finite opt-in R/C inputs enter a solver-only topology, force MNA, seed real capacitor state, and disappear cleanly on remove/clear without entering public parts or nets. A 10 MOhm/10 MOhm divider reads 2.5 V ideal, 1.666666667 V with a 10 MOhm probe and 0.454545455 V with a 1 MOhm probe; a 1 MOhm source through 100 pF reaches the predicted 3.1606 V at 100 us. Focused/adjacent scope, adaptive-transient and snapshot coverage passes 44/44. Bypassing MNA, dropping reference subtraction, or dropping the capacitance stamp each independently reds its named numerical consequence. Exact-head CI and Harris qualification remain the landing gate before the CUI presets/pin follow-up. |
| LT1001 precision single-op-amp electrical model | `/root` (Codex) | `/tmp/wt-bwcx-lt1001-board`, branch `lane/lt1001-precision-opamp` | `src/devices/analog-amps.js`, directly required current metadata, one focused `test/lt1001.test.mjs`, and this row. Add the physical DIP-8 contract (offset-null 1/5, inputs 2/3, V− 4, output 6, V+ 7, NC 8) and a bounded datasheet-driven precision-op-amp model: finite open-loop gain/offset, differential input resistance, supply/common-mode/output-swing limits, gain-bandwidth and slew response, and high-impedance behavior when unpowered. Reuse/refactor the already proven LM741 dynamic controller only where default LM741 behavior remains regression-identical. Prove physical pins, DC follower/open-loop precision, rail/common-mode/power limits, small-signal bandwidth, large-signal slew and caller-consequence mutations. Explicitly leave offset-trim circuitry, noise/drift/PSRR/CMRR curves, transistor-level macromodel and package parasitics outside this slice. No generic opamp default, LM358/LM324 behavior, solver/import/export, face/UI/package/pin, corpus payload, tolerance, workflow or deployment change. | `40ae3f2dda81d7bfd7704973d9beb32f2bf82f74` | **DONE candidate 2026-09-27.** The LT1001 now has its physical eight-pin package, finite 5,000 V/mV gain, microvolt offset, 50 MOhm differential input, 6 V minimum span, bounded common-mode/loaded swing, 0.8 MHz dominant-pole response, 0.25 V/us slew and 1.5 mA supply budget. The shared single-op-amp controller is parameterised without changing LM741's card or results. LT1001 and adjacent LM741/LM324/generic-opamp/current/registry checks pass 55/55. Isolated gain-decade, minimum-supply and LM741-slew substitutions each red by the named caller consequence. Offset-trim circuitry, noise/drift/PSRR/CMRR curves, transistor-level internals and package parasitics remain explicitly outside this bounded model. Exact-head hosted qualification remains the landing gate. |
| ADP7118 real LDO electrical model | `/root` (Codex bwcx) | `/tmp/wt-bwcx-adp7118-board`, branch `lane/adp7118-real-ldo` | `src/devices/power.js`, one focused `test/adp7118.test.mjs`, any directly required device-current metadata, and this row. Add a dedicated ADP7118 SOIC-8 contract with the datasheet pin multiplicity (VOUT 1/2, SENSE/ADJ 3, GND 4, EN 5, SS 6, VIN 7/8), fixed and adjustable DC regulation, 200 mV typical dropout at 200 mA, EN/UVLO hysteresis, bounded quiescent/shutdown current, and 360 mA typical current limiting. Prove duplicate-pin continuity, feedback authority, enable/UVLO boundaries, overload behavior, signed supply current/KCL and caller-consequence mutations. Explicitly leave soft-start timing, noise/PSRR, thermal shutdown and package exposed-pad parasitics unmodelled in this DC slice. No generic `vreg` behavior, solver/Board/parser, other device, face/UI/package/pin, workflow, corpus payload or tolerance change. | `a1a3ad893e6c8b0a5d423b3aa667c51bf1dc8397` | **DONE candidate 2026-09-27.** Nine focused physical/DC cases pass: fixed and adjustable feedback, duplicate package leads, rated-load dropout, current limit, EN and UVLO hysteresis, rated VIN boundary, quiescent/shutdown current and eight-terminal KCL. The adjacent regulator/source/current surface passes 20/20. Four isolated mutations independently red the EN authority, SENSE/ADJ feedback, current ceiling and duplicate VOUT bond. Soft-start timing, noise/PSRR, thermal shutdown and exposed-pad parasitics remain explicitly outside this slice. Exact-head hosted qualification remains the landing gate. |
| exact Level-1 NMOS source-tied-bulk DC operating point | `/root` (Codex) | `/mnt/volume1/code/wt/bwb-nmos-source-bulk-op`, branch `lane/nmos-source-bulk-operating-point` | `src/board.js`, the source-tied current-reader branch in `src/mna.js`, new focused `test/nmos-source-bulk-operating-point.test.mjs`, and this row. Extend the strict public NMOS OP admission from proven grounded bulk to the already implemented exact source-tied-bulk case only: explicit `model:'level1'`, finite `vth`, positive finite `kp/w/l`, nonnegative finite `lambda`, `bulkOnSource:true`, inert model name, and all three connected terminals. Prove the drain-bulk junction, signed currents/KCL, state non-mutation, and exact ngspice agreement at both normal and forward-biased drain-bulk conditions; mutation removing source-bulk admission or drain-junction current reading must red. Current master already contains the cutoff lane's qualified one-sided C1 implementation; this touches only its disjoint bulk-current reader block and no existing cutoff test. No CUI/parser/pin, GAMMA/PHI/body-effect Jacobian, third/floating bulk, PMOS, default/gallery MOS, tolerance, workflow, corpus payload, AC/transient, or unrelated solver change. | `4e95b488ca00784aa23a7bf3c2ce029f987a3167` | **DONE candidate 2026-09-19.** Private exact census at `97a25ed` measured 363 self-contained v2 rows with precisely this model/geometry/topology; the other 500 GAMMA/PHI rows and 57 missing/malformed models remain separate/refused. Focused source/ground bulk, body-effect and junction surface is 46/46 green against live ngspice. Removing source-bulk admission reds the ordinary-channel witness; dropping the drain-junction return current reds the forward-bias KCL witness. Existing grounded-bulk metadata and behavior remain green. |
| Level-1 NMOS exact cutoff with one-sided C1 threshold transition | `/root` (Codex bwcx) | `/mnt/volume1/code/wt/bwb-nmos-threshold-cutoff-v2`, branch `lane/nmos-threshold-cutoff-v2`, replayed from current master `10a95eec` after the earlier candidate lost its implementation in an unrelated merge | `src/mna.js`, `test/nmos-operating-point.test.mjs`, `test/mosfet-body-effect.test.mjs`, and this row only. The exact 1,670-row ADI-v5 model-default replay left 174 numerical failures; a representative nominal cutoff had VGS=VTO yet the symmetric blend manufactured 156.25 nA (`K=0.1`, effective overdrive 1.25 mV). The no-`ksubthres` path now uses a one-sided cubic that is exactly zero at/below threshold and joins the exact square law C1 at the existing 5 mV boundary; declared VDMOS soft-plus is unchanged. No CUI/corpus/pin, PMOS contract broadening, tolerance, iteration budget, generic convergence, workflow or unrelated solver change. | `613cefbd2ab98f69359e61bef81627809bf8a8a4` | **DONE candidate 2026-09-19.** The replayed three production/test blobs are byte-identical to exact-head-qualified candidate `d8360bbe` and the focused Level-1/body-effect/VDMOS/latch surface passes 34/34 on the new base. Restoring the symmetric blend, corrupting its analytic slope, or bypassing declared VDMOS soft-plus each reds the named consequence. A provenance-qualified replay of all 174 former failures closes 53 circuits; all 174 native/oracle stages pass, with 53 comparisons green and 121 retaining 138 smaller numerical failures (1,243/1,381 observations pass, largest residual 0.343 mV) at unchanged tolerances. Raw CIFS receipt `adi-v5-nmos-threshold-174-v2.jsonl`, SHA-256 `a3ea4e6c...`, run `2a363a48...`. Those 121 are a separately measured strict-oracle-convergence mechanism, not hidden in this fix. The replay head requires one fresh exact-head qualification before guarded landing. |
| protected 286 ISA, call gates, task switching and existing binary | Astra coordinator / two Sol workers, astra-x86-tasks | `/mnt/volume1/code/wt/astra-x86-tasks` and isolated workers | Remaining common protected instructions and far procedures; call gates and 286 task switches with architectural fault tests; pinned independent oracle and existing protected-mode binary execution. Tests, harnesses, receipts and qualification. No analog/FPGA/UI/package changes; preserve other lanes. | `aa8b3a8df82bea8e66f2e90bc7d3d6e9d17bac29` | **DONE 2026-09-19**; common ISA/far procedures, call gates, staged 286 task switches and eight unchanged external images implemented and audited. Local: 166 passed, one optional external compiler skip; six owned PCjs comparisons; seven external comparisons with exact documented oracle differences and zero unexpected mismatches; five external mutations rejected. Combined source and receipts frozen for hosted qualification before landing; links retained in milestone tag. No full AT/386/broader guest/broader game or speed claim. |
| protected 286 restart, privilege and AT devices | Astra coordinator / up to two Sol agents, astra-x86-protection-at | `/mnt/volume1/code/wt/astra-x86-protection-at` and isolated worker trees | Restartable protected strings and common ISA; protected system registers, LDT/TSS and bounded privilege transitions; fuller opt-in AT keyboard/interrupt/RTC contracts. Owned guests, pinned PCjs, exact-source receipts and hosted qualification. Preserve production core throughput, upstream DOS/input work and other lanes. No FPGA, analog, UI/package pins or unproved full AT/386/application claim. | `69f052d16a0a17959234918e4539f8daaea5d861` | **DONE 2026-09-19**; implementation and audit complete: restartable strings/common ISA, bounded LDT/TSS privilege transitions, AT keyboard/PIC/RTC, exact restore and interrupt arbitration. 93 focused tests passed; five pinned PCjs guests passed; strict REP/privilege mutations rejected; DOS toolchain and source-bound receipts refreshed. Frozen combined head is subject to hosted qualification before landing; run links retained in milestone tag. Full task switching/AT boot/386 remain outside this increment. |
| protected 286 instruction breadth and AT memory/A20 | Astra coordinator / two Sol agents, astra-x86-memory-isa | `/mnt/volume1/code/wt/astra-x86-memory-isa` plus separate CPU and machine worker trees | Experimental protected decoder: 16-bit ModR/M, arithmetic/flags and bounded control flow, independent PCjs guests. Machine: explicit extended-memory/A20 capability, guarded word access, checkpoint/reset contracts and owned guest checks; scoped qualification/docs/receipts. Preserve default machine behavior and existing DOS/input work. No FPGA, analog/SPICE/ASC, UI/package pins or full PC/AT/386 claim. | `028a387a48b119f023b13aaad7ebe324f72839b1` | **DONE 2026-09-19**; two Sol implementations integrated and audited: protected ModR/M/arithmetic/control, CPU-only A20 and bounded 8042, high-memory machine guest, explicit protected-checkpoint refusal. Source-bound ISA/AT/IDT/DOS receipts refreshed; exact-head hosted qualification required before guarded landing. No speed, full AT, broader guest/broader game or Lite-pin claim. |
| strict NMOS drain/source DC-preflight connectivity | `/root` (Codex bwcx) | `/mnt/volume1/code/wt/bwb-nmos-ds-preflight`, branch `lane/nmos-ds-preflight` | `src/board.js`, focused NMOS operating-point tests, and this row only. For the already admitted explicit grounded-bulk Level-1 NMOS domain, make floating-net preflight reflect only the drain/source conductance that `stampNMOS` always stamps (`MOS_GDS_FLOOR` even in cutoff). Prove Wilson mirror, cascode amplifier and cascode mirror families reach the existing solver and match ngspice; preserve unconnected-gate refusal and never treat gate/body as conductive. Replay the identical 678-row private selection downstream after Board qualification. No equation/current/sparse change, PMOS/fourth-terminal admission, GMIN/tolerance relaxation, default/gallery MOS behavior, CUI/parser/package, workflow or raw corpus payload. | `6a367af05115ade4caf9e0e1479a19bff9f666e6` | **DONE candidate 2026-09-19.** Floating-net preflight now adds exactly the drain/source edge already guaranteed by the admitted Level-1 stamp; gate/body remain insulating. Self-authored two- and three-device cascode chains and a Wilson mirror reach the unchanged solver and match ngspice node voltages within 1 microvolt, while a connected singleton gate still refuses by name. Focused OP/current/sparse surface is 31/31. Removing the drain/source edge makes the channel-chain witness red; adding a gate/source edge makes the singleton-gate witness red. Prior exact replay measured the affected boundary as 173 false structural refusals across those three families plus 12 genuine unconnected-gate refusals; the identical downstream replay remains the post-Board adoption evidence gate, with unchanged tolerances. |
| protected 286 same-ring IDT delivery | Astra coordinator / two Sol agents, astra-x86-idt-sept19 | `/mnt/volume1/code/wt/astra-x86-idt` plus separate worker trees | Opt-in protected CPU only: ring-0 interrupt/trap gates, INT/IRET and supported fault delivery with atomic stack preflight; focused negative tests and independent pinned-PCjs guest comparisons; x86 qualification branch/job and scoped docs/receipts. No production decoder hot-path changes, privilege/task switching, FPGA, SPICE/ASC, UI or package pins. | `4e080099a908f77f1f97da0b4088db48bc47d259` | **DONE 2026-09-19 in the commit containing this row; exact-head hosted qualification remains the landing gate.** Optional same-ring interrupt/trap gates, INT/IRET and #UD/#NP/#SS/#GP delivery implemented with atomic frame preflight, correct flags/error/restart state and explicit unsupported boundaries. Protected tests 21/21; combined focused checks 41/41 and merged DOS/gamepad/CLI checks 15/15. Pinned PCjs agrees on interrupt/trap entry and IRET plus owned #GP handler return to HLT; three comparator negative controls reject exact affected cases. Known selector-RPL and stack-wrap oracle limitations remain explicit and ungraded. DOS source receipt refreshed after upstream machine changes; source-bound IDT receipt and roadmap included. No full-protection/386/broader guest/broader game claim. |
| strict explicit Level-1 NMOS public DC operating-point domain | `/root` (Codex bwcx) | `/mnt/volume1/code/wt/bwb-nmos-op-domain`, branch `lane/nmos-operating-point-domain` | `src/board.js`, `src/mna.js`, `src/sparse.js`, one focused NMOS operating-point test, focused sparse-refactor coverage, affected exact-scope/current assertions, and this row. Admit only three connected terminals plus explicit `model:'level1'`, finite `vth`, positive finite `kp`/`w`/`l`, nonnegative finite `lambda`, `bulkAtGround:true`, and inert model-name metadata. Preserve default/gallery MOS behavior and all live state. Prove node voltages, signed currents/KCL against self-authored ngspice Level-1 active/triode benches, strict extra-field/bulk/connectivity refusals, and caller-consequence mutations. The measured numerical repairs are bounded: use the smoothing derivative as channel-length-modulation activation so it is exactly one outside the threshold blend, and preserve structural zero fill during sparse numeric reuse so a later nonlinear stamp cannot create an unrepresented LU fill. Qualification later replays exactly the 678 historical ADI-v4 NMOS rows at unchanged comparison tolerances. No PMOS/fourth-terminal invention, CUI/parser/package, workflow, default model, global tolerance, raw corpus payload, or unrelated solver work. | `348bde0937bae6744b9e9266bbaea4961afd76a8` | **DONE 2026-09-19.** Census: 678 rows / 1338 M cards use one explicit grounded-bulk Level-1 NMOS; the 136-row PMOS/fourth-bulk family remains excluded. The active ngspice bench exposed and now closes two independent pre-existing defects: the old overdrive ratio suppressed stated LAMBDA (drain 4.032979 V versus 4.032561 V), and zero-valued first-iteration fill made sparse refactor violate a source row by 6.964 mA. Focused semiconductor/sparse surface is 158/158; exact boundary subset 36/36. Isolated mutants for removing NMOS routing, restoring the old LAMBDA taper, and restoring zero-fill omission all fail by named consequence. The full local repository run reached 5,484 pass / 164 documented skip / 1 unrelated or as-yet-unattributed failure after 6m44s; hosted exact-head qualification is authoritative for that final failure name. |
| strict explicit-NPN public DC operating-point domain | `/root` (Codex bwcx) | `/mnt/volume1/code/wt/bwb-bjt-op-domain`, branch `lane/bjt-operating-point-domain` | `src/board.js`, one focused NPN operating-point test, and the existing operating-point, diode-scope and OP/live-current whole-domain assertions plus this row. Admit only three connected terminals and explicit `model:'shockley'`, finite `is>0`, `beta>0`, optional finite `br>0`/`n>0`/`vaf>0`, plus inert source-model naming metadata; preserve the default/gallery knee path and all live state. Self-authored active/saturated, signed terminal currents/KCL, exact ngspice conditions, strict refusals and caller-consequence mutations are required. Qualification then replays the exact 851-row historical ADI v4 NPN family at unchanged comparison tolerances. No PNP/MOS, CUI/parser/package, workflow, default interactive model, global tolerance, or unrelated solver work. | `2064764995455109ca56dced3939e036462dfaf4` | **DONE candidate 2026-09-19.** The strict public domain admits only explicit complete NPN cards. At calibrated ngspice 42 `TEMP=TNOM=26.826895261366076`, its active and saturated nodes, signed terminal currents and KCL agree at nanovolt/picoamp scale while `operatingPoint()` leaves all live state untouched. The default interactive knee path is unchanged and no `src/mna.js` change was needed. Focused Board tests are 25/25 green. Removing NPN routing, admitting undeclared `IKF`, or skipping collector connectivity each makes the focused contract red independently. Hosted red `35443181470` exposed two stale whole-domain sentinels; the forward repair updates the literal scope and adds a genuinely biased NPN branch to the OP/live signed-current matrix rather than only changing its expected list. Exact-head hosted qualification and the separately pinned 851-row downstream replay remain landing gates; comparison tolerances will not be widened. |
| strict zener public DC operating-point domain | `/root` (Codex bwcx) | `/mnt/volume1/code/wt/bwb-zener-op-domain`, branch `lane/zener-operating-point-domain` | `src/board.js`, `src/mna.js`, focused zener operating-point/breakdown tests, and this row. Admit only explicit complete Shockley zener cards: use the existing Shockley forward junction and characterised breakdown law in both stamp and current reader, while preserving the legacy no-model/gallery piecewise path byte-for-behaviour. Preserve observational state, explicit refusals, and unchanged tolerances. Qualification includes the fixed 470-row ADI v4 historical zener family through the downstream private runner. No CUI/parser/package/workflow or other semiconductor family. | `4926e93cd0133dd038b929f8506318d0da320b3b` | DONE candidate 2026-09-19: 44/44 focused checks pass, including live ngspice forward/breakdown, signed-current KCL, strict refusals and unchanged legacy knee; allowlist, forward-stamp and current-reader mutations each red independently. Exact-head hosted qualification and the separately pinned 470-row downstream replay remain landing gates. |
| x86 continuation: real DOS software and 286 protection | Astra coordinator / two Sol agents, astra-x86-next-sept19 | `/mnt/volume1/code/wt/astra-x86-next` with separate agent worktrees | x86 CPU/machine and guest harness only: extend real DOS tests to fast 286, exercise local tool binaries, implement audited bounded protected-mode milestones, measured Harris performance follow-ups, exact-source receipts and roadmap. Excludes FPGA, analog/SPICE/ASC/import/export and their workflows. No downstream pin until upstream qualification. | `acb68f2` | **DONE 2026-09-19 in the commit containing this row; hosted qualification is the landing gate.** Real DOS persistence and MASM/LINK/EXE2BIN guest build/run on fast286; bounded opt-in protected decoder with pinned PCjs bootstrap comparison, independent caches and explicit unsupported boundaries; 286 HMA word-alias fix; native unchanged-writer suppression with 33/33 focused contracts and 25/25 mutation rejection. Local combined DOS/CPU tests and PCjs comparison pass. Timing remains inconclusive.
| bw-board PR #11 integration | `/root` (2026-09-19) | `/mnt/volume1/code/wt/bwb-pr11-zener-20260919` | Audit current PR #11 checks, mergeability, and land `lane/zener-ibv-default-and-ideality`; no unrelated source changes | `b9efb2e` (`origin/master`) | DONE; PR #11 merged at `b9efb2e`; focused zener test 10/10 and hosted gates green |

The earlier Lite PR #194 and Harris/native rows from the preceding claim commit
are superseded and removed here: Lite is already covered by the canonical Lite
LANES claim and Harris qualification is already present on `origin/master`.

Native 286 memory bus component (P7-R1 prerequisite): delegated Codex subagent,
2026-09-12, isolated `feat/native-286-memory-bus` from `63359b8`. Owned standalone
C/JS sequencer, portable differential helper and optional tests; no phase-circuit
edits, full runner, backend registration, default change, push or deployment.
Component implementation complete; parent owns review/integration and remaining
P7 work. Details: `docs/HARRIS-NATIVE-BUS-SEQUENCER.md`.
Follow-on same-instance memory bus fixture is also implemented in this isolated
lane, using phase ABI 2; root owns combined validation and producer-frontier
writer adaptation. Still no CPU/full machine or capacity claim. Details:
`docs/HARRIS-NATIVE-BUS-CIRCUIT.md`.

| lane | who | started | what |

| --- | --- | --- | --- |
| i8086 machine-layer perf: deadline-batched chip advance (E6.8.4 side-finding) | `8086 coverage testing materials` | `lane/i8086-chip-advance-batching` off master `a4d1b85` | **DONE 2026-09-17.** Profile-first, as E6.8.4 demands. `_advanceChips` (run every instruction) measured at 30 percent of the machine workload under `--prof` (bench-i8086 MIX, 4-chip PCXT) -- more than the CPU core -- while `_serviceInterrupts` did not sample at all (its answer is the cached `intActive` flag), so the ROADMAP two candidates split cleanly: chip advance real, interrupt poll a red herring. Fix: DEADLINE-BATCHED advance. Cycles a chip has not been charged accrue in `_chipDebt` and apply in one batch when the nearest chip event is due, reusing the `nextWake`/`_wakeHorizon` horizon that already drives HLT; a chip is caught up lazily on any read (`_in`/`_out`) or snapshot (`saveState`), reset on `loadState`, so nothing observes a stale chip. Equivalent to per-instruction advance because chips do not change between events. A correctness bug the safety net caught during dev: `_out` recomputed the deadline BEFORE applying the write, leaving it stale when a write loaded a PIT counter -- split into catch-up-before / re-arm-after. VALIDATED: 790/0 across the full i8086 + chip + checkpoint + video + speaker suite (plus cycle-timing, DMA/FDC boot, DOS, ELKS). WIN: `_advanceChips` 30 percent -> negligible under re-profile; bench machine/core ratio 0.31 -> 0.79. One file, +61/-3. Envelope: `src/i8086-machine.js`, this row. First push failed CI on machine-contract (attachDevice did not re-arm the deadline); fixed in `01947c5`. Exact-head CI green at `01947c5`: run `35278289447` and Harris `35278289396` both success; landed to master by fast-forward. |
| i8237 DMA stored-but-ignored behaviour coverage (temp register + sense inversion) | `8086 coverage testing materials` | `lane/i8237-stored-ignored-behavior` off master `9ef0227` | **DONE 2026-09-17.** The controller surfaces its unmodelled command bits BY NAME (tested), but the BEHAVIOUR behind two was unchecked: the temporary register that a mem-to-mem transfer would use reads back zero (0Dh read; 0Dh write is master clear, so the read side is easy to miss), and DREQ/DACK sense inversion (command bits 6/7) is stored but IGNORED -- a request asserts on its raw level. Two tests, ground-truthed against the core: 0Dh reads 0 (and stays 0 after a master-clear write); and a low DREQ under both sense-inversion bits stays low (an inverting chip would read it as a request) while a high one asserts identically with or without them. Mutation (temp read returns non-zero) reddens the first; the sense test carries a passing HRQ control so its low-under-inversion case is non-vacuous. Devices are outside SingleStepTests -- ungraded. i8237 suite 38/0 (was 36). Test-only; no source change. Envelope: `test/i8237.test.mjs`, this row. Exact-head CI green at `4ddc56e`: run `35270249413` and Harris `35270249395` both success; landed to master by fast-forward. |
| i8251 USART sync-mode warning coverage (derived diagnostic + checkpoint) | `8086 coverage testing materials` | `lane/i8251-sync-warning-coverage` off master `aa42ac3` | **DONE 2026-09-17.** The USART deliberately does not model sync mode and warns rather than mismodel silently; the test file checked the message but never the two actionable halves `_setModeWarning` builds. Added two tests: the sync-mode warning carries its PORT (`modeWarningAt` = 1, the control port) and its SYMPTOM (the receiver never enters hunt / reports SYNDET), with an async mode carrying none of it; and the warning is DERIVED across a checkpoint, not remembered — a chip loaded from a sync-configured snapshot reconstructs the warning (message, port, symptom) though it never saw the mode write, while an async snapshot conjures none. Ground-truthed against the core; mutations (wrong `modeWarningAt`, and a restore that drops the `this._sync ? this.mode : null` derivation) each redden the right test. Devices are outside SingleStepTests, so this is ungraded surface. i8251 suite 14/0 (was 12). Test-only; no source change. Envelope: `test/i8251.test.mjs`, this row. Exact-head CI green at `3a3370b`: run `35269318082` and Harris `35269318021` both success; landed to master by fast-forward. |
| i8086 80186 shift/rotate count-masking coverage (the parts no oracle grades) | `8086 coverage testing materials` | `lane/i8086-186-shift-mask-coverage` off master `39e3612` | **DONE 2026-09-17.** `test/i8086-186.test.mjs` pinned the 186 shift-count masking with SHL only, though the core masks the whole group-2 (D0-D3) once (`i8086.js` `byCl ? (this._is186 ? this.cl & 31 : this.cl) : 1`) and the file itself calls masking the variant's defining behaviour that nothing else checks. Added three tests: the whole group (SHR/SAR plus the rotate-through-carry pair RCL/RCR, whose period 9 does NOT divide 32) masks cl=33 to 1 on the 186 and each differs from the unmasked 8086; a count of 32 masks to 0 as a total no-op on the 186 (operand and CF untouched) versus a full wipe on the 8086; and ROL/ROR mask INVISIBLY because their period 8 divides 32, asserted equal across variants to mark that boundary. Covers BOTH operand paths: the 8-bit D2 forms and the 16-bit D3 forms plus the C1 word-immediate (masked on the 186, a near RET on the 8086); the rotate-through-carry period is 9 for bytes and 17 for words, neither dividing 32, so RCL/RCR stay visible while ROL/ROR mask invisibly. Ground-truthed against the core; mutation removing the count `& 31` (both the CL and the immediate site) reddens the masking tests, not the ROL/ROR ones. All these counts are v20-grind-excluded (over 31), so genuinely ungraded surface. Also completes the reg=6 SETMO-vs-second-SHL variant decision for the word (D1) and by-CL (D2/D3) forms the file covered only for D0. i8086-186 suite 32/0 (was 24). Envelope: `test/i8086-186.test.mjs`, this row. Exact-head CI green at `4253898`: run `35266531958` (all jobs incl. corpus + the vectors/vectors186 grinds) and Harris `35266531950` both success; landed to master by fast-forward. |
| debug bridges: the shared INPUT-ADMISSION unit (dedup the ASK/TELL + injectable clock + era gate + uncaptured-input predicate across z80/m6502-debug) | `8086 coverage testing materials` (owner-authorized) | `lane/debug-input-admission` at exact base `367bbaa`, forward-merged to master `3e219cc` (docs-only, no code overlap) | **DONE 2026-09-17, impl `10fa670`.** New `src/debug-input-admission.js` factors the input-admission machinery both bridges carried a copy of — built identical, then drifted into the A/B soundness fixes each applied to both bridges twice. Per-CPU differences are parameters (domain base, admit label, signatureOf, reason text); m6502 keeps its `emit(producer,payload,time)` TELL shape as a thin wrapper over `admission.tell`. BEHAVIOUR-PRESERVING, proven by the suites that pin this machinery going green unchanged: bridge-admission-ordering (the R1-R9 matrix) 26/0, z80/m6502-replay-input 26 and 30, unlogged-board-inputs 18/0, debug-replay-contract 30/0, injectable-replay-clock 21/0, code-breakpoint-bounds 4/0, the adopt suites; 264 debug-subsystem tests plus a new 8-case module unit test. Net -37 lines across the two bridges. injectable-replay-clock's seed-site source-scan is parameterised per target (z80/m6502 seed via `admission.seed(`; i8086 is NOT extracted and still uses `observedInputs.set(` minus its in-file dedup write). i8086 deliberately out of scope. Envelope: `src/debug-input-admission.js`, `src/z80-debug.js`, `src/m6502-debug.js`, `test/debug-input-admission.test.mjs`, `test/injectable-replay-clock.test.mjs`, this row. Exact-head CI green at `9af0b7f`: run `35256272502` (all jobs incl. corpus) and Harris `35256272462` both success; landed to master by fast-forward. |
| debug bridges: the shared CHECKPOINT/REPLAY methods (debugTime + captureCheckpoint + restoreCheckpoint + replayInstruction across z80/m6502-debug) | `8086 coverage testing materials` (owner-authorized) | `lane/debug-checkpoint-methods` STACKED on `lane/debug-input-admission` at `9af0b7f` (base lane, off master `367bbaa` + docs merges); lands AFTER the base lane, re-stacked on the then-current master | **DONE 2026-09-17, impl `a53aacd`.** Follow-up to the INPUT-ADMISSION lane: the checkpoint half had the SAME copy-paste drift — `debugTime`/`captureCheckpoint`/`restoreCheckpoint` were byte-identical across both bridges (diff: only comment prose differed) and the uncaptured-input checkpoint refusal (fix B) had two homes. New `createCheckpointMethods({machine, admission, isHalted, haltReason, notRetiredReason, resetWatch})` in `debug-input-admission.js` owns all four; it reads the SAME `admission` the input side owns, so a checkpoint and a debug input fact carry one event clock and the uncaptured gate has one home. `replayInstruction` is the only genuinely per-CPU method and only in three places (halt predicate `cpu.halted` vs `cpu.stopped or cpu.waiting`, two reason strings) — parameters. BEHAVIOUR-PRESERVING: 327/0 across 44 blast-radius suites (every suite importing either bridge or the module); 5 new `createCheckpointMethods` unit cases pin the direct contract (per-CPU reasons, the inverted `!result` epoch-open convention, the watch-latch reset incl. the throwing finally), and 2 mutations (inverted `!result`, dropped finally reset) were confirmed to redden them. Net -130 lines across the two bridges. i8086 stays out of scope — MEASURED divergent contract (`hasUncapturedInputState` = `adapter.step` OR `unloggedBoardInputs`; `replayInstruction` gates on `machine.canCheckpoint` not `checkpointSupport`), not a mechanical extraction. Envelope: `src/debug-input-admission.js`, `src/z80-debug.js`, `src/m6502-debug.js`, `test/debug-input-admission.test.mjs`, this row. Exact-head CI green at `b40d594`: run `35258297490` and Harris `35258297613` both success; landed to master by fast-forward. |
| strict source-analysis AC excitation/grid/regularization contract | `/root/zenodo_access_diagnosis` (Codex Sol), worktree `/mnt/volume1/code/wt/bw-board-ac-source-contract-sol` | `lane/ac-source-contract-sol` at exact base `2c92d52fcd6a893316aad3d51287b2dc8d0a09b6` | **DONE 2026-09-14 at `ef10493fdbd0094bfda68130016869e3b9f57868`.** Exact grids, differential voltage-source constraints, signed current-source excitation, authored-DC bias and explicit zero regularization landed without changing the legacy interactive grid/default regularization. Focused AC/OP/source regression 50/50; mutation killed; self-authored Twin-T matched ngspice at 50 Hz below 1e-12. Public CI `34881573175` and Harris qualification `34881573033` both green. Independent downstream replay closed all six duplicated ADI v4 failures: each AC 401 points plus OP passed, and 50 Hz real differed from ngspice by 4e-16. Claim released. |
| bounded transient execution efficiency and deterministic work budgets | `/root/zenodo_access_diagnosis` (Codex Sol), worktree `/mnt/volume1/code/wt/bwb-waveform-efficiency-sol` | 2026-09-14, `lane/waveform-efficiency-sol`, exact base `d25376cb4150335fe3cf28a26e63994b6b96a03f` | **DONE.** Algebraic-direct implementation `7bb750b83bda168863372a945fa9248d8ba1e5ab` / first closure `b45a7ce9874332602e89d10a5e88c12c3c71adcc`; observable-aware LTE follow-up `b42fb5202d3ebd5382f019e0e690adf2a6f4ff6c`. The follow-up compares accepted public node voltages between the full and two-half-step solutions as well as C/L storage state, using the unchanged precision-v1 absolute/relative scales. Si7li train5100 RL/SINE error against the independent closed form fell from 1.586 uV to 0.695 uV (unchanged 1.494 uV acceptance threshold), at a measured 14% solve increase over the sampled schedule. Exact candidate CI `34871197827` and Harris `34871197664` succeeded; independent Board acceptance was 38/38, including the corpus-identical row5100 fixture. Stateless row5929 remains algebraic-direct; true adaptive rows3525/5290 remain deterministic budget refusals rather than approximations. Current conventions, initialization and public profile values are unchanged. |
| waveform transient accuracy and breakpoint control | `/root/zenodo_access_diagnosis` (Codex Sol) | 2026-09-14, `lane/waveform-accuracy-sol`, exact base `3e5478b` | **DONE.** Implementation `59715493833e50bda319c4dc929a26d9cd353082`; exact CI `34862804769` and Harris qualification `34862804913` succeeded. Added fixed interactive/precision profiles, cumulative work and sticky local-error/convergence qualification, final-endpoint barrier selection, and feature-bounded BE restarts. Analytic fixtures cover the current train158 low-pass and test300/train5961/train7772 high-pass narrow-edge families plus the older row271 smooth-SINE family. The older row5434 algebraic mismatch was isolated from Board integration error; refined-reference qualification remains the private oracle lane. Uniform positive-out raw currents and positive-into `operatingPoint()` results are unchanged. |
| broad source-waveform transient semantics | `/root/zenodo_access_diagnosis` (Codex Sol), worktree `/mnt/volume1/code/wt/bw-board-waveforms-sol` | `lane/waveform-transient-sol` at exact base `e11fcbd8600e73581b885f10c6e4aeebad35a385` | **DONE 2026-09-14.** Exact implementation `77d75ba`, closure `3e76e68`; landed into the later current-contract and waveform-accuracy closures. Added strict PWL/EXP/PULSE/SINE voltage/current source semantics, source-corner scheduling and explicit waveform-time-zero initialization provenance without startup/IC approximation. |
| explicit non-UIC transient initialization | `/root/zenodo_access_diagnosis` (Codex Sol), worktree `/mnt/volume1/code/wt/bw-board-nonuic-transient-sol` | `lane/nonuic-transient-sol` at exact base `4b40a0ed3ff6977fc75e5d42c1c1e23c47346ea9` | **DONE 2026-09-14 at `7636104`.** Added atomic `BoardImpl.initializeTransientFromOperatingPoint()` for the strict grounded static R/C/L/D/V/I/E/G operating-point domain. It adopts capacitor voltage and signed ideal-inductor current into a fresh time-zero transient, restarts with backward Euler, and leaves state unchanged on advanced-time, precharged, waveform, explicit-IC, conflict/nonconvergence, floating or indeterminate refusals. Corrected the public transient inductor-current terminal sign without changing the companion equation. Self-authored positive/negative RCL cases agree with ngspice 42 for node voltage and signed inductor current. Exact-head CI run `34843679440` and qualify run `34843679442` succeeded; vectors-full remained a workflow-design skip. Startup ramp, ASC/ASY parsing, MOS/BJT equations, and GMIN policy remain outside this lane. |
| exact ideal-inductor DC operating point | `/root/zenodo_access_diagnosis` (Codex Sol), worktree `/mnt/volume1/code/wt/bw-board-inductor-op-sol` | `lane/inductor-op-sol` at exact base `b8606c9efd488466ecbbc8cbdd812c993ff42082` | **DONE 2026-09-13 at `9fe7ced`.** `BoardImpl.operatingPoint()` now accepts a native two-terminal inductor with only explicit finite `henrys > 0`. In the observational snapshot it lowers L to the existing exact 0 V ideal-source primitive on cloned parts/nets and maps signed current back to `a`/`b`; ordinary live DC's historical 1 mΩ regularization and all transient BE/trapezoidal equations/state remain unchanged. L anchors OP-only DC connectivity. Disconnected/self-shorted L, unknown IC/Rser/coupling fields, and parallel L/L or L/ideal-0V constraints refuse because individual branch current is indeterminate. Self-authored ±2 V/1 kΩ ngspice `.op` agrees on exact zero drop and ±2 mA; source-current's remaining 2 pA is explicitly the engine node GMIN. Nonzero stored inductor current/voltage/energy, time, controls, parts and nets remain identity- and deep-value unchanged. Focused OP/transient/package proof: 39/39. Candidate exact-head runs `34785828886`/`34785828890` reached SUCCESS at 2026-09-13T22:09:46Z before canonical fast-forward; vectors-full was skipped by workflow design. MOS remains unimplemented for public OP: the existing engine is three-terminal, lacks bulk/body diode/body effect/lambda, approximates triode, and carries a stability gds, so no four-terminal or Level-1 claim follows. |
| explicit Shockley diode DC operating point | `/root/zenodo_access_diagnosis` (Codex Sol), worktree `/mnt/volume1/code/wt/bw-board-diode-op-sol` | `lane/diode-op-sol` at exact base `041d82d457c80e3dee45e6ef17e45dd4ba6a16c1` | **DONE 2026-09-13 at `daf090c`.** The public native API accepts only explicit `model:'shockley'`, finite `is>0`, `n>0`, `rs>=0`, two connected terminals and an independently R/V-anchored DC component. Default/PWL, LED/zener/BV, temperature/dynamic/unknown fields refuse. The shared exported thermal voltage is unchanged at 0.02585 V; equations and diode-current sign are unchanged. Self-authored arbitrary-parameter forward/reverse R-D-V ngspice checks, signed currents/KCL, wrong-N/RS mutations, non-convergence, strict refusals, and identity plus deep state non-mutation pass. Full local gate: 5,233 pass, 0 fail, 154 environment skips; tightened post-review OP/package gate: 23/23. **Process note:** implementation was fast-forwarded to canonical master before hosted CI was terminal (not a guarded candidate landing); exact-head runs `34784413706`/`34784413707` subsequently reached SUCCESS at 2026-09-13T21:41:05Z. Importer model-field/temperature loss guards are required before CUI adoption; this is native API support, not importer or vendor-model coverage. |
| exact seven-argument SPICE PULSE voltage waveform | schematic_corpus_import (Codex), worktree `/mnt/volume1/code/wt/bw-board-spice-pulse` | `lane/spice-pulse-vsource` at exact base `51c3c9154e0def15b1a0f6772f92ec942a133172` | **DONE in candidate 2026-09-13.** Added the distinct `wave: 'spice-pulse'` engine primitive for voltage sources with explicit finite `{v1,v2,td,tr,tf,pw,per}` values. The safe domain requires positive rise/fall/period, non-negative delay/width, and `tr+pw+tf <= per`; zero-edge SPICE default semantics, omitted arguments, expressions, overlap, and current-source waveforms are explicit refusals. The established native frequency/duty `wave: 'pulse'` behavior is unchanged and public operating-point analysis still refuses every time-varying source. Exact envelope: new `src/source-waveforms.js`; only `sourceVoltage` dispatch/import/docs in `src/mna.js`; only SPICE-PULSE corner alignment/import in `src/board.js`; new `test/spice-pulse-source.test.mjs`; and this row. Focused proof is 7/7, including analytic asymmetric/negative/repeated samples, a real Board RC transient, strict invalid/refusal and legacy controls, plus 16 source/RC observations from an independently solved self-authored ngspice transient. Related transient/source/OP regression proof is 41/41. Swapping the unequal rise/fall denominators makes the named analytic test red. No CUI/importer, Lite pin, or corpus-result edits. Corpus scale is contextual only: 1,549/1,748 exact-seven ASC occurrences are finite-literal candidates before timing constraints and other circuit blockers; this lane makes no whole-circuit or numerical-pass count claim. |
| ngspice oracle sweep: >95% coverage of the simulatable corpus | lego-ac / bwlang (this session), worktrees `/mnt/volume1/code/wt/ac-bwb-e13b-cand` (bw-board) and `/mnt/volume1/code/wt/ac-cui-oracle-sweep` (bw-circuit-ui) | `lane/parts-library-kinds` at exact base `878e333`; `lane/oracle-sweep` at exact base `8387d3a` | **CLAIM 2026-09-13.** Approved plan `/home/claudeuser/.claude/plans/witty-soaring-panda.md`. **THE PROBLEM, MEASURED:** ~107 circuits have ever been compared to ngspice against ~1,673 runnable — about 6 % — and only 14 run per push. `circuit-oracle-corpora/results/A.jsonl`/`B.jsonl` (1,921 rows) is OUR ENGINE VS OUR ENGINE across a version bump, not an oracle; `harness/compare.mjs` and `harness/solve-corpus.mjs` contain zero references to ngspice. **THE EXTERNAL CORPUS CANNOT CLOSE IT, STRUCTURALLY:** of 6,286 fetched decks, 4,270 LTspice `.net` reference proprietary vendor `.sub` (`LTM4700`, `AD8031`) that are not in the corpus and not licensable, and 1,034 KiCad `.cir` are symbol-name netlists with topology and NO VALUES (`R1 net1 net2 R`, `D_Small`, `KEYSW`); ~136 are salvageable. Inventing values would make the oracle compare two guesses. So 95 % is measured against a SIMULATABLE corpus: ours plus the CC-BY generator. **THE MECHANISM:** a Thevenin freeze — at a DC operating point any part presenting a driven pin becomes a source behind a resistance, which `pad-drive-parity.test.mjs` already does by hand for an MCU pad (`R_STRONG=25`, `R_QUASI_PULLUP=21700`). Generalised, it makes the analog subnetwork of ANY circuit emittable. Classifying our 254 examples by kind: **207 (81 %) are emittable today**, and the 47 blocked reduce to ~10 adapters (memories/displays/gates/keypad freeze; seven-segment and matrix DECOMPOSE INTO REAL LEDs; opamp gets a real model). This checks the ANALOG SOLVER given the same boundary conditions; it deliberately does not check digital emulation, which emu8051/avr8js oracles already cover better. **ENVELOPE — bw-board:** a shared `parseOp`/deck module extracted from `test/lcapy/to-ngspice.mjs` so the CLI and the test import one copy, plus any solver fix the sweep finds (each such fix is semantic-risk and gets its own proof, not a fast-path edit). **ENVELOPE — bw-circuit-ui:** `src/model/exporters/spice.js` (freeze), `bin/bwc.mjs` (new `oracle` verb beside `convert`), the part adapters, focused tests. **ENVELOPE — circuit-oracle-corpora: WITHDRAWN 2026-09-13** by a user-authorised lane split; `/root/sol_lane_coordination` is sole writer for that repo's manifest, ingestion and oracle harness, and for `docs/STANDARD-PARTS-PROGRAMME.md`. I made no commit there; my only interaction was read-only measurement, and the findings were handed over in `/tmp/bwlang-corpus-lane-split-ack.md`. **NO PIN BUMPS DURING THIS LANE, forward or back** — all repos stay at current pins until the landing sequence, which is bw-board, then bw-circuit-ui, then one Lite bump taking both together. **OVERHEAD RULE, stated so it is not re-litigated:** the oracling IS the double-check. No parallel assertion suite is written for anything the sweep covers; a circuit inside tolerance needs no hand-written expectation and one outside it is a defect to fix, not a number to record. **FALSIFYING CONDITION, stated before measuring:** if the first sweep's disagreements are dominated by the EMITTER rather than the solver, the freeze is wrong and this lane stops to fix the emitter before touching `mna.js` — a wrong emitter produces plausible numbers, which is exactly how ngspice's 7-significant-figure `.op` table looked like a 3.8e-6 solver error. The first 20 disagreements are read by hand before any solver change. **REGISTRY GAP, surfaced not filled:** `bw-circuit-ui` has no `LANES.md`, so its half is claimed here by path envelope rather than by creating a rival registry there; `/root/sol_lane_coordination` is the docs landing owner if it should have one. |
| Kaluma `--blink`: is the `rom_table_lookup` wall still there after the version-byte fix? | lego-a4 (this session), worktree `/mnt/volume1/code/wt/bw-i8086-186` | `lane/kaluma-blink-lookup-wall` at exact base `878e333` | **DONE 2026-09-17 in the commit containing this row** (`git log -1 -- LANES.md` for its non-self-referential identity). **THE CLAIM'S OWN PREMISE WAS FALSE AND THAT IS THE RESULT.** This row said `--blink` "loads a program rather than typing lines — a different entry path that can reach lookups the REPL never issues". It does not. Lite's `scripts/probe-pico-kaluma.mjs` at `origin/main` sends `pinMode(25, OUTPUT); digitalWrite(25, HIGH);\r` down the REPL transport and watches `rp2040.gpio[25]` with a listener — the same entry path and the same observation as this repo's `--pin` flag. I asserted a distinction that does not exist, wrote it into a merged claim, and asked two peers to plan around it. Reading the script first would have closed the lane without opening it. Measured with that exact line at `c0073ef`: GPIO25 -> 1 `outputEnable=true`; 14 lookup codes asked and 14 answered, none returning 0, none spinning; `0x1000463f` — the caller lite's comment names as passing a garbage table/code — never appears; 0 jumps to address zero. The busy-loop was the `0x13` version byte, so both halves of R3 were one byte. **The pre-registered falsifier did not fire** (no spin, no code returning 0), but the hypothesis survives on weaker footing than it looks: `--blink` and the REPL being one path means this re-measured rather than independently tested it, and a loaded-program entry into the bootrom — what I wrongly thought `--blink` was — stays genuinely unmeasured. Envelope as claimed minus the code: `ROADMAP.md` R3 and this row; `scripts/probe-sf-unaligned.mjs` needed no change and `src/rp2040-bootrom.js` was never in it. Lite's N11 row's "dodges the wall" premise is dead and its isolation argument survives — surfaced to lego-38, not edited here. Originally: CLAIM 2026-09-13, released by lego-ac, who confirms no claim of theirs on it; no prior row in either registry. ROADMAP R3 recorded Kaluma's first GPIO call hanging and a `rom_table_lookup` busy-loop behind `--blink`. The GPIO half is settled: at master, every lookup Kaluma issues SUCCEEDS (12 distinct codes, `'SF'` returning `0x0a88`, none spinning), boot reaches a REPL, `2.5+1.0` is `3.5`, and `pinMode`/`digitalWrite` drive GP25 to `value=1 outputEnable=true` with 0 jumps to address zero. **THAT WAS MEASURED ON THE REPL PATH AND NOT ON `--blink`, WHICH LOADS A PROGRAM RATHER THAN TYPING LINES — a different entry path that can reach lookups the REPL never issues.** So "the wall is gone" is established for boot and GPIO via REPL and is OPEN for `--blink`; this lane closes that gap and records the lookup trace either way. **Falsifying condition, stated before measuring:** if a `--blink` run spins in `rom_table_lookup`, or issues any code that returns 0, the wall is NOT gone and my hypothesis that null double-shims fed it is dead — the busy-loop then has its own cause and this row says so rather than being quietly narrowed. A run that completes and drives the pin settles it the other way. **Consequence for Lite's N11 row**, surfaced not edited (lite's registry is not mine; `/root/sol_lane_coordination` is the docs landing owner): its Pico C image "jumps at the boot vector, never touches the incomplete bootrom — dodges the Kaluma `rom_table_lookup` wall". If the wall is gone, that sentence's prose survives as an ISOLATION argument — a compiled-C differential should not depend on our ROM, or oracle and subject share a failure mode — but its stated PREMISE is dead, and the two reasons rule out different Door 2 designs. **Envelope:** `scripts/probe-sf-unaligned.mjs`, at most one focused test, `ROADMAP.md` R3, and this row. `src/rp2040-bootrom.js` is NOT in the envelope: if the measurement turns up a ROM defect, that is a semantic-risk change that leaves the fast path and gets its own claim. No Lite files, no workflows, no pins. |
| A loaded program discovers and calls the bootrom the documented way; the fixed-point conversions get a RUNTIME caller | lego-a4 (this session), worktree `/mnt/volume1/code/wt/bw-i8086-186` | `lane/guest-abi-and-fixed-point` at exact base `64850bc` | **DONE 2026-09-17 in the commit containing this row.** New `test/rp2040-bootrom-guest-abi.test.mjs`, 3 cases, 56/56 across the rp2040 set. **(a) THE ABI WORKS FROM GUEST CODE.** A 24-halfword Thumb program loaded into SRAM reads the u16 at `0x16`, reads `rom_table_lookup` at `0x18`, `blx`es it with the code `'S' + ('F' << 8)`, loads an entry from the returned table and `blx`es that — the documented sequence, executed by the core rather than assembled in JavaScript. It reaches every conversion and agrees with `Math.fround`. **(b) THE SIX FIXED-POINT CONVERSIONS NOW HAVE A RUNTIME CALLER**: `fix2float`, `ufix2float`, `int2float`, `uint2float`, `float2fix`, `float2ufix`, driven through that guest path against the oracle the graded tests already use — deliberately the same expression, since two oracles that drift disagree about the code rather than the answer. **The falsifying condition did not fire:** no wrong register convention, no unusable table pointer, no Thumb-bit error. The existing green was not a harness artefact. **MUTATION, and its reason measured rather than assumed:** asking for `"XF"` instead of `"SF"` makes the lookup miss; the guest still returns and still writes — 220 steps against the clean run's 134 — and publishes **0**, because a null `blx` lands in the ROM's zeros and slides, leaving `r0` at 0. That is the same null-slide signature that made R3 present as `2.5+1.0 == 0`. The assertion stays "not the right answer" rather than "exactly 0", since 0 is a property of where the slide ends and would be brittle against layout changes — but the reason is recorded, because a pass nobody has looked at is a pass for an unknown reason. Envelope as claimed: one new test and this row; `src/rp2040-bootrom.js` untouched. Originally: CLAIM 2026-09-17. Two gaps named when the `--blink` lane closed, both left visible rather than covered by its green. **(a) NO TEST EXERCISES THE LOOKUP ABI FROM GUEST CODE.** Measured: `test/rp2040-bootrom.test.mjs` contains zero uses of `loadProgram`/`bootFromFlash`; every case reads the table in JavaScript and sets PC straight at the entry, so the documented sequence a real consumer performs — read the u16 at `0x14`/`0x16`, read `rom_table_lookup` at `0x18`, call it, `blx` the returned pointer — has never been executed BY the guest. Kaluma does perform it, but only through a REPL line; nothing proves a loaded program can. **(b) THE FIXED-POINT CONVERSIONS HAVE NO RUNTIME CALLER.** `fix2float`, `float2fix`, `uint2float`, `float2uint`, `ufix2float`, `float2ufix` are implemented and graded bit-exact against `Math.fround`, but every runtime that has ever booted here uses doubles or never asks: graded is not exercised, and the two diverge exactly where an ABI detail is wrong. **Falsifying condition, stated before measuring:** if a guest program performing the documented sequence cannot reach a working conversion — wrong register convention, a table pointer the guest cannot use, a Thumb-bit error the JS harness masked by setting PC directly — then the existing green is a harness artefact and the ABI is broken for real consumers; this row records that rather than being narrowed to whatever the harness already proves. A guest program that looks up `'SF'` itself and gets conversion results agreeing with `Math.fround` settles it the other way. **Envelope:** one new focused test under `test/`, and this row. `src/rp2040-bootrom.js` is NOT in it — if the guest path exposes a ROM defect, that is semantic risk, leaves the fast path, and gets its own claim. No Lite files, no workflows, no pins. |
| The SF table has no runtime consumer; and open claims whose owner has left | lego-a4 (this session), worktree `/mnt/volume1/code/wt/bw-i8086-186` | `lane/sf-consumer-and-stale-claims` at exact base `b8faec5` | **DONE 2026-09-17 in the commit containing this row.** (a) recorded in `ROADMAP.md` above the SF status, deliberately ABOVE it so a reader meets the consumer question before the completeness number: the table is CORRECT, CALLABLE and UNCALLED, and Payne-Hanek to lift the trig domain limit is speculative until someone names a caller. (b) recorded here and surfaced to live sessions; NOT acted on — I did not touch the ngspice row, did not take the scope, and did not add an expiry rule to the protocol text, which is `/root/sol_lane_coordination`'s to write and not mine. Originally: CLAIM 2026-09-17. Two records, no behaviour change. **(a) NOTHING CALLS THE SOFT-FLOAT TABLE.** Measured at `b8faec5` across a full Kaluma 1.2.1 boot AND `2.5+1.0`: the only bootrom code reached is `clz32` (x244), `rom_table_lookup`, and the flash no-ops. Not one of the 18 implemented SF operators is invoked — Kaluma looks up `'SF'`, receives a valid table, and never calls an entry, because JerryScript uses doubles and its double shims are its own flash routines. The table is CORRECT, CALLABLE (proved by `test/rp2040-bootrom-guest-abi.test.mjs`) and UNCALLED by the only firmware booted here. Recording it because it is a fact about my own recent work that nobody else is placed to notice, and because the open follow-on it bears on — Payne-Hanek to lift the trig domain limit at 2^16 — is speculative until a consumer exists. **(b) RETRACTED 2026-09-17, SAME DAY, BY ME.** I claimed the ngspice row's owner had departed. The evidence says otherwise: a held-delivery notice for my message to `oracle-coverage-ngspice-gate [b6ddaf]` named recipient socket `uds:/tmp/cc-socks/554255.sock` — the exact address every `lego-ac` message in my session arrived from. That name resolves to lego-ac's socket, and the name describes the very lane lego-ac claimed. **The owner is almost certainly present under a new name, not gone.** What I verified was that no session is LISTED as `lego-ac`; what I concluded was that the owner had left. A rename makes the first true and the second false, and I did not consider rename as a hypothesis at all. This is the same defect I spent the week naming in other people's work — a literal measurement whose conclusion acquired a scope it had not earned — committed by me, in the record, within an hour of catching a peer's version of it. The limit I attached (that the list shows only Claude sessions, so Codex rows are invisible) was the right INSTINCT aimed at the wrong gap: I bounded who the list could not see, and never asked whether what it did show could be the same session wearing another label. The original text follows, kept because the retraction is the useful part. Treat the takeover hazard below as UNSUPPORTED unless someone confirms it independently. Original claim: AN OPEN CLAIM'S OWNER IS GONE. `lego-ac / bwlang` holds the `ngspice oracle sweep` row, CLAIM 2026-09-13, envelope spanning bw-board and bw-circuit-ui. It is absent from this machine's session list, as is `lego-38`. The protocol requires an explicit takeover for an expired claim but nothing DETECTS expiry, so a departed owner silently holds a scope. Two live sessions named `oracle-coverage-ngspice-gate` exist, so the collision is plausible rather than hypothetical. **LIMIT ON (b), stated because it bounds the claim:** the session list shows CLAUDE sessions on this box. Rows owned by Codex (`bwcx`, `sim2cx`, `Codex`) would not appear there at all, so I can say nothing about whether those owners are live and do not. Only `lego-ac` is a session I corresponded with directly and can now see is absent. I am NOT taking the ngspice scope over — it is analog-solver work, not mine; this records the hazard for whoever adjudicates. **Envelope:** `ROADMAP.md`, this row. No code, no tests. |
| RP2040 bootrom: a reset that boots the flash image instead of spinning | lego-a4 (this session), worktree `/mnt/volume1/code/wt/bw-i8086-186` | `lane/rom-reset-boots-flash` at exact base `147e1f7` | **DONE 2026-09-17 in the commit containing this row.** New `test/rp2040-bootrom-reset.test.mjs`, 3 cases; 94/94 across the ten rp2040 suites, census 14/14, and Kaluma 1.2.1 still boots to a REPL and answers `2.5+1.0` = 3.5 with 0 jumps to address zero. **Every clause of the stated proof standard was met:** a valid image boots from `core.reset()` with the host assigning no PC (the image's first instruction executes and the boot SP `0x20042000` is installed); an erased device spins inside the ROM instead of sliding; and the erased check is mutation-verified — patching its `beq` to a NOP makes the erased device leave the ROM, so the branch is what holds it and the happy-path test is not carrying that claim on its own. **The falsifying condition did not fire:** no existing suite reds on the new reset behaviour, which is consistent with the pre-claim measurement that nothing asserts the reset vector targets `spin` and that `resetToProgram()` overwrites PC after `core.reset()`. **What this does NOT become:** silicon-faithful boot. There is still no boot2 copy to SRAM and no CRC check; the handler enters XIP at `FLASH_BASE`, which is what rp2040js serves and what `bootFromFlash()` already did deliberately. Envelope as claimed: the reset handler in `src/rp2040-bootrom.js`, one focused test, this row. **THE DISSENT IS WITHDRAWN 2026-09-17, SAME DAY: THERE IS A NAMED CONSUMER AND IT IS IN THIS REPO'S OWN ROADMAP.** R1, *"`machine.reset()` freezes the rp2040 adapter instead of rebooting"*, reported by lego-ac and triaged here on 2026-09-06, carries a DEFINITION OF DONE agreed with them whose first clause is a test that calls `machine.reset()` and *"asserts the machine REBOOTS — PC back through the bootrom, banner again"*. A bootrom whose reset vector is `b .` cannot satisfy that clause; this handler is what makes a bootrom-mediated reboot POSSIBLE. **Corrected same day:** it is not on R1's current path — `machine.reset()` reaches the adapter's watchdog hook, which parks the core and hands a request to the host without ever fetching the reset vector, and `resetToProgram()` overwrites PC right after its `core.reset()`. So this is an option a whole-SoC replacement may take, not a clause already satisfied. I over-claimed while withdrawing a dissent, and tried to settle it with a 15-minute emulator run that was killed at its timeout when two greps over the adapter answered it in seconds. I argued the lane was speculative and was overruled, and the person overruling me was right: the consumer was written down in a file I maintain, and I did not look. **WHAT THIS DOES NOT DO, so the withdrawal is not an overclaim:** R1 is NOT closed by it. Its triage found that a narrow reset callback already produced a second MicroPython banner and `main.py` still did not run, because peripheral and controller state survives — the remaining work is whole-SoC replacement with host USB/GPIO rebinding, which this lane does not touch. This supplies one prerequisite clause, not the feature. **The lesson I would keep:** "I know of no consumer" is a claim about my own search, and I stated it as a property of the world without running `grep` over the roadmap that would have refuted it in one command. Originally: CLAIM 2026-09-17. SEMANTIC RISK — off the fast path by the protocol's own list, so the proof is stated before the code.** Today the reset vector points at `spin` (`b .`), documented as *"we boot from flash, and this exists so the vector table is not a pointer to zero"*. A host must therefore set PC by hand; `core.reset()` alone hangs. This lane makes the ROM's reset handler do what `bootFromFlash` already does deliberately — set the boot SP and enter the image at `FLASH_BASE` — so a reset boots. **NOT A CLAIM OF SILICON FIDELITY, stated so it cannot be read as one:** real RP2040 boot copies the 256-byte second stage into SRAM and runs it after a CRC check; rp2040js serves XIP without that setup, which is why the adapter enters at `FLASH_BASE` directly. This replicates the ADAPTER's documented entry in ROM. A faithful boot2 path is a different, larger lane. **THE HAZARD THIS MUST NOT CREATE:** an unconditional jump to flash would, on an ERASED device (`0xff` fill), execute `0xffff` forever — the NOP-slide the adapter's comment records as a 298 MB log flood. So the handler tests the first flash word and spins if it reads erased, and that branch is proved by a test rather than assumed. **Proof standard:** a valid image boots from `core.reset()` with no host PC assignment; an erased device spins instead of sliding; the erased check is mutation-verified by removing it and showing the slide returns. Blast radius measured first — no test asserts the reset vector targets `spin`, and `resetToProgram()` overwrites PC after `core.reset()`, so existing callers are unaffected. **Falsifying condition:** if any existing rp2040 suite reds on the new reset behaviour, the ROM's reset is load-bearing for a consumer I did not find and this lane stops rather than adjusting that consumer. **Envelope:** `src/rp2040-bootrom.js` (the reset handler only), one focused test, this row. No adapter change, no Lite files, no workflows, no pins. **Recorded dissent:** I advised against this lane as speculative — the one potential consumer, Door 2, bypasses the bootrom on purpose — and was asked to do it anyway. Noting it so the record shows the judgement, not to relitigate it. |
| R1's frozen-step probe, committed and reproducing | lego-a4 (this session), worktree `/mnt/volume1/code/wt/bw-i8086-186` | `lane/r1-reset-probe` at exact base `3e219cc` | **DONE 2026-09-17 in the commit containing this row.** `scripts/probe-pico-reset.mjs` landed; exit status is the verdict (non-zero while R1 stands), all three firmware guards fired on purpose before being trusted — the mismatch against a genuinely different build, the Kaluma UF2, not a synthetic corruption. Deterministic across three runs. **Reconciled anchor:** the park is at absolute instruction **1,240,679**; my claim below said "388,155 from prompt" and the probe first printed "119,993" — both correct, measured from the REPL prompt and from `import machine`, which is exactly how a loosely labelled number becomes a wrong anchor, so the probe now prints the absolute count too. **The falsifying condition did not fire:** the park reproduces at the pinned sha, so the numbers are not an artefact of my worktree. The run loop bounds ITERATIONS as well as simulated time, which is the fix for the defect that cost me a wrong "capacity" entry in the roadmap earlier today — a nanosecond cap needs ~250M iterations to trip on a parked core and looks like a hang until it does. `src/rp2040js-adapter.js` stayed out, as claimed: R1 is not fixed and this does not fix it. Originally: CLAIM 2026-09-17. R1's DoD bullet 2 asks for a frozen-step probe that reproduces RED before the fix and green after; none is committed here, and the triage's anchor (2,184,488 instructions across eight idle budgets) measures budgets running out AFTER the freeze rather than the freeze itself. Measured now, deterministic (identical counts across two runs): REPL prompt at **852,524**, `import machine` at **1,120,686**, then `machine.reset()` fires `onWatchdogTrigger` **exactly once** with `{cause:"watchdog", entryPC:0x10000000, entrySP:0x20042000}`, `takeResetRequest()` returns it, the core parks (`waiting: true`, PC `0x1002ec7c`) and no second banner appears — **388,155 instructions from prompt to park**, whole cycle about a second. **THE SEAM WORKS; WHAT IS MISSING IS A CONSUMER.** The adapter parks and hands off by design, and nothing constructs the replacement SoC. **Envelope:** one new `scripts/probe-pico-reset.mjs` following the firmware discipline already used by `probe-sf-unaligned.mjs` (path from an env var, sha256 checked and printed, refuses by name, never fetches), the R1 numbers in `ROADMAP.md`, and this row. **NOT in the envelope:** `src/rp2040js-adapter.js`. Whole-SoC replacement is the fix and it is a DESIGN decision about where the boundary sits — the adapter's comment assigns it to "a browser or runner" — so it is R1's owner's to make, not mine to settle by writing code into the gap. This lane makes the defect reproducible on demand; it does not fix it. **Falsifying condition:** if the probe cannot reproduce the park on a clean checkout at the pinned firmware sha, the numbers above are an artefact of my worktree and the lane fails rather than being adjusted to whatever it does produce. |
| R1 fix: whole-SoC replacement on a watchdog reset | lego-a4 (this session), worktree `/mnt/volume1/code/wt/bw-i8086-186` | `lane/r1-soc-replacement` at exact base `1d57bd6` | **DONE 2026-09-17 in the commit containing this row.** `replaceSoC(previous, opts)` landed with `test/rp2040-soc-replacement.test.mjs` (5 cases). Every clause of the stated proof met: the probe's exit status flipped non-zero -> **0**, MicroPython re-enumerates USB at 1,644,989 and reaches a live `>>>` on the replacement; flash survives while core registers, SRAM and the parked flag do not; and the flash copy is mutation-verified — a SoC built without it comes up at `0xffff` and loses the program. rp2040 99/99, census 14/14. **THE FALSIFYING CONDITION FIRED AND THE FALSIFIER WAS WRONG, which is worth more than if it had passed quietly.** I had written "if no second banner appears, peripheral state is not the only thing keeping it parked". No banner appeared — because `mp_hal_stdout_tx_strn` drops output until DTR, so the banner is gone on a machine that enumerates later, a trap lite's own probe documents. The first boot in my own probe proved life by knocking and waiting for `>>>`; I used the weaker banner test for the second reading and got a FALSE NEGATIVE about my own fix. Condition replaced with the instrument the first reading already used, and the reason recorded in the probe. **STILL OPEN, a DoD clause:** bullet 1 wants `deployMainPy` + `machine.reset()` + `main.py` demonstrably running afterwards. I proved the REBOOT; I did not drive `deployMainPy` and did not assert a deployed program runs. Flash survival makes it likely, and likely is not measured. Originally: CLAIM 2026-09-17. SEMANTIC RISK — off the fast path, so the design decision and the proof are stated before the code.** R1 is reproducible (`scripts/probe-pico-reset.mjs`, park at absolute instruction 1,240,679) and the diagnosis is that the seam fires and nothing consumes it. **THE BOUNDARY DECISION, made explicitly rather than smuggled in.** The adapter's comment assigns the replacement to "a browser or runner", and I previously declined to settle where it lives. Authorised to proceed, I am splitting it rather than taking all of it: the FLASH-PRESERVING RECONSTRUCTION goes in `src/rp2040js-adapter.js` as a module-level `replaceSoC(previous, opts)` — generic, testable here, and the same for every host — while the USB/GPIO REBINDING stays with the host, because the host owns those objects and the adapter cannot reach them. That is the smallest split that makes the reusable half reusable without pretending the host-specific half is generic. **Why a new adapter rather than an in-place reset:** `createRp2040jsAdapter` closes over its `RP2040`, so a genuine power-on cannot be faked by poking fields — the triage already found that a narrow callback clearing core state produced a banner but left peripheral state alive. Flash is 16 MiB and is copied out and back, which is what makes it survive while everything else returns to power-on. **Proof standard:** the probe's exit status flips from non-zero to zero — MicroPython reboots after `machine.reset()` and a SECOND banner appears; a focused test asserts flash survives the replacement while core/peripheral state does not; and the replacement is mutation-verified by skipping the flash copy, which must lose the program. **Falsifying condition:** if a second banner still does not appear after the host rebinds, then peripheral state is not the only thing keeping it parked and this lane reports that rather than widening until something passes. **Envelope:** `src/rp2040js-adapter.js`, one focused test, the probe's host-side rebinding, this row. No Lite files, no workflows, no pins. |
| probe-sf-unaligned's idle cap cannot bound a parked core | lego-a4 (this session), worktree `/mnt/volume1/code/wt/bw-i8086-186` | `lane/idle-cap-iterations` at exact base `aa42ac3` | **DONE 2026-09-17 in the commit containing this row.** Both halves of the stated proof met. **The bound fires:** injecting `core.waiting = true` before the first `run()` makes it return `idle (core parked, not executing) at instruction 0` instead of spinning — the bad state was CONSTRUCTED rather than waited for, in a temp copy that was deleted. My first injection matched ZERO lines and I caught it only because I printed the count; a mutation that fails to apply looks exactly like a guard that works. **The passing run is unchanged:** enumerate 968,980, prompt 3,370,335, `2.5+1.0` = 3.5, 0 jumps to address zero — identical to today's earlier readings, which matters because a cap that alters a PASSING run is a regression wearing the same diff as the fix. Envelope as claimed. Originally: CLAIM 2026-09-17. Diagnosed earlier today and fixed in only one of the two places it lives. `scripts/probe-sf-unaligned.mjs` caps idle by SIMULATED NANOSECONDS (`state.idleNanos > idleCapNanos`); with no alarm pending each tick advances ~8 ns, so a 2-second cap needs ~250 MILLION iterations to trip and presents as a hang for tens of seconds first. `scripts/probe-pico-reset.mjs` already bounds ITERATIONS instead; this propagates that. **LATENT, NOT FIRING — stated so the fix is not oversold:** Kaluma reaches a prompt and does not park indefinitely, so the cap is not currently reached. It is a loaded gun rather than a live defect, and it is exactly the one that cost 15 minutes and a false "blocked on box capacity" roadmap entry when the same loop was copied WITHOUT any cap. **Envelope:** `scripts/probe-sf-unaligned.mjs` and this row. **Proof:** the new bound is fired on purpose against a deliberately parked core, and the probe's normal Kaluma reading is unchanged — 2.5+1.0 still 3.5, same instruction counts, since a cap that alters a passing run is a different change from a cap that bounds a hanging one. |
| wired-286-dos-boot | Codex | 2026-09-09 | Wired DOS boot, pinned oracle harness and iterative compiled-wired performance toward the documented 4.77 MHz-equivalent capacity gate. Keep reference/default gates; no deploy or media hosting. Plans: WIRED-X86-PERFORMANCE-PLAN.md and X86-ORACLE-STRATEGY.md. **2026-09-12 integration milestone:** user authorized complete lab publication to upstream; candidate 69583a8 merges pinned master fa20bb8, hosted push jobs green, final native suite 66/66. Details and explicit skip/coverage limits: docs/X86-UPSTREAM-INTEGRATION.md. This completes integration, not the still-unmet 4.77 MHz optimization plan. |
| machine-checkpoint contract + its three machine consumers (complete capability) | this session (Lane A, assigned + audited by lego-ac) | `converge/machine-checkpoint-contract` at exact base `38de2e6` | **LOCAL CANDIDATE 2026-09-10.** New `src/machine-checkpoint.js` (self-contained, no outward imports) + the checkpoint methods `checkpointSupport`/`checkpointTopology`/`captureCheckpoint`/`restoreCheckpoint` on `m6502`/`z80`/`i8086` machines. **The methods are NOT separable from the state serialisation under them:** `captureCheckpoint` calls `saveState`, `restoreCheckpoint` calls `loadState`, and upstream had only a simpler `saveState`/`loadState` (m6502/z80 without devices+pinLevels+statePair; i8086 a v1 `{variant,cpu,cycles,mem,chips}`). So the enhanced `saveState`/`loadState`/`CPU_STATE` go up with the methods — measured round-trip-compatible (every existing upstream `saveState`/`loadState` test asserts LOCKSTEP, not format or version; `machine-contract` 26/26 unchanged). **FINDING, named not fixed-in-passing (third instance today after `_buildAdvanceList` and the marker retraction):** that enhanced serialisation was an UNDECLARED divergence — no ledger `contains` for `saveState`/`CPU_STATE`/`statePair`; the 12 entries pinned method SIGNATURES and nothing pinned the state format they depend on. A file declared divergent for reason X silently carried divergence Y; that is a gap in the ledger's coverage, its own lane. **Decision — throw-vs-skip (asked explicitly):** `saveState` stays BEST-EFFORT (upstream's deliberate, essay-documented contract in `machine-contract.test.mjs`: walk the chip map, skip a chip with no state codec, a separate structural test catches gaps); completeness REFUSAL lives in the contract — `checkpointSupport` reports it and `captureCheckpoint` refuses before ever calling `saveState`, so the no-silent-drop safety holds at the correct layer. i8086's old `saveState`-level throw was NOT ported. **Decision — wrapped-vs-raw:** i8086 stored component state WRAPPED (`{api,state}` via bespoke `_saveComponent`), m6502/z80 store RAW via the shared `statePair`; `machine-contract` asserts the raw form and that all three discover state identically, so i8086 CONVERGED onto `statePair` (its bespoke `_saveComponent`/`_loadComponent`/`_cloneCheckpointValue` dropped, `_snapshotTopology` kept). i8086 goes v1→v2 (complete state: topology+devices+machine pin state+intShadow/repInterrupted); `test/i8086-186.test.mjs`'s variant test updated to read the variant from `topology` and to reflect that v1 payloads are refused. Debug bridges deliberately OUT of scope (they carry replay/input divergence beyond checkpoint). Tests: new `test/machine-checkpoint.test.mjs` (13 — three machines: complete envelope, capture→restore lockstep, schema + topology fail-closed, incomplete-machine refusal); full machine+savestate+checkpoint sweep GREEN (only `i8086-debug`/`dos-bios-cursor` skip — pre-existing missing `avr8js` dep, fails identically on master). No-strangers: `git diff origin/master..HEAD --name-only` is exactly the six lane files + this row. Merged forward onto `ff9b324` (no rebase). Retires the 12 contract entries + i8086's helper entries (~16). Handing the branch to lego-ac to audit + land, then the Lite pin bump + ledger retirements. **AUDITED + EXTENDED BY lego-ac 2026-09-10, two commits appended (`12835d4`, `1239668`); the claim above stands except where corrected here.** (1) **A DEFECT WAS FOUND IN THE wrapped→raw HALF AND FIXED, NOT WAIVED.** Converging i8086 onto `statePair` dropped every check on the state BODY: `restoreCheckpoint` validated the ENVELOPE and handed the state to `loadState`, whose `this.mem.set(s.mem)` accepts a SHORT image and leaves the tail as the destination machine had it. Measured into a machine pre-filled `0x5a`: a one-byte-short image, a 7-element bare Array and a string were all ACCEPTED; only the over-long case refused, with the engine's own `offset is out of bounds`. m6502 refused all four by name. The comment at the site asserted the check "lives in the contract layer, as it does for m6502/z80" — it lived in those two machines' own `restoreCheckpoint` and nowhere else. (2) **THE COMMON CLAUSES NOW LIVE IN THE MODULE** as `validateCheckpointState` (state version, memory image type AND exact length, CPU field set, chip/device name sets, optional shape), with `details.reason` naming which clause fired; `sameCheckpointShape` moved out of m6502, which was its only home. Each machine keeps what is genuinely its own (m6502's cycle counter and pin levels; z80's tape, ULA and 128K banking). **z80 deliberately passes no `shape`** — its chip state legitimately reshapes between captures — and that abstention is now asserted in both directions. (3) **FOUR CLAUSES WERE UNHELD BY ANY TEST** (version, missing CPU field, null CPU record, wrong component set: each neutered, nothing red across seven suites), so the parameterised loop gained a case per clause. Suite 13 → **22**. Seven mutations, seven red. (4) **`cycles` in `I8086Machine.CPU_STATE` is KEPT and documented, not dropped.** It looks like a duplicate of `machine.cycles` and is not: `reset()` adds 4 to the machine while the core's reset zeroes it, and `step()` short-circuits on `cpu.halted`, advancing the machine by the wake horizon without calling `cpu.step()` at all (+25,000 machine cycles against +0 core cycles over five parked steps). `machine.cycles` is the authoritative simulation time; both are restored, neither is derived. (5) **Corrections to the claim above:** merged forward onto master `c8d7101`, not `ff9b324` (elapsed-without-retire landed under the lane; before the forward-merge the no-strangers diff read NINE files, two of them deletions of landed work). `i8086-debug` is **39/39 green** here — its `avr8js ERR_MODULE_NOT_FOUND` was a bare worktree with no `node_modules`, not a missing dependency. Full sweep is **87 machine/state/checkpoint/debug suites, 0 failures**. (6) **Accepted with a note:** `_snapshotTopology()` is a second builder of the same kind of value alongside the shared `checkpointTopology()` (155 chars vs 73, different inputs). Both directions of disagreement fail closed, so it stands — recorded here as a known double-source because a rename has as many sites as builders. (7) The undeclared-serialisation finding is correctly named-not-folded and is now its own lane with a falsifying threshold stated before measurement. |
| emu8051 reset-aware time domain + cycle-provider truth | this session (`8086 coverage testing materials`), root audits/promotes | `lane/emu8051-contract2-time-cycle` at exact base `5ada87b2` | **LOCAL CANDIDATE 2026-09-10**, commit `98c41a6`. Contract 2 of the emu8051-debug decomposition (after bwcx's exact-address run-to): the reset-aware time domain and the cycle-boundary truth, moved up from the Lite fork as one unit. `debugTime()`/`target.time()` reports `ticks` in oscillator cycles when a usable `clockHz` is supplied and native nanoseconds otherwise, with a `domain` string carrying a reset epoch so two runs of one program never read as one monotonic series. `cycleProvider()` publishes a recorded, resumable oscillator boundary that promises nothing it cannot deliver — `signals: []` (this ABI has no ALE/PSEN/address/data bus; clients must not synthesize a waveform) and `checkpoint: false` (architectural reads omit in-flight and peripheral state); it reads its `timeDomain` from `debugTime`, not a second copy of the clock-vs-ns rule, so a recorded cycle fact and the declared boundary can never disagree on the clock. ONE numeric authority: `NS_PER_S` (spelled as in `labwired-adapter.js`) drives the tick⇄ns scale, not a per-use literal. `test/emu8051-time-cycle.test.mjs`, 11 cases, each red by NAMED CONSEQUENCE (mutation-verified: wrong ns/s scale, dropped half-up bias, an inlined domain string drifting from `debugTime` across a reset, a non-empty `signals`, a true `checkpoint`, and a missing reset-epoch bump each reproduce as targeted reds; baseline restores to 11/11). Envelope: `src/emu8051-debug.js`, one focused test, this row. Full emu8051 suite green locally. **`target.time()` — KEPT, decided:** contract 2 promises reset-epoch MONOTONICITY ("emitted facts keep monotonic meaning across resets"), which is a property of the tick VALUE — `cycleProvider().timeDomain` is a string and cannot express it, nor can it test the cycles-vs-ns conversion or the `NS_PER_S` rounding, both observable only through `time()`. This is the FIRST public `time()` in bw-board; the recommendation is that other targets adopt a `time()`/`now()` surface when they publish reset-aware timestamps — a decided precedent, not an accidental one. **Hold released 2026-09-10** (bwcx's Lite pin + four lanes landed); MERGED FORWARD onto master `3a18a8c` (no rebase). `git diff master..HEAD` is exactly these 60 lines + test + this row; master's ci.yml `branches:['**']`, `scripts/probe-sf-unaligned.mjs`, and the `emu8051-adapter.js` post-reset pin-mode fix are carried, not reverted. Pushed for auto-triggered CI; handing the merged head to lego-ac to audit and land. |
| emu8051 exact code address + run-to descriptor | bwcx (Codex), root audits/promotes | `converge/emu8051-exact-runto` at exact base `8deff2a2f` | **CLAIM 2026-09-09.** One 16-bit maximum drives the emu8051 code-breakpoint guard, its refusal text, and the established synchronous-before-address `runTo` descriptor. This replaces `bp.addr & 0xffff`, which let a high address silently arm a different byte. Focused caller-facing evidence must prove the published maximum is accepted, its first successor is refused without reaching WASM, malformed numbers refuse, deleting the guard reintroduces the wrong-byte arm by name, and descriptor/guard drift reds by name. Envelope: `src/emu8051-debug.js`, one focused test, this row. Branch CI may run, but master landing is held until sim2cx's Lite RP2040 retirement lands. Baseline CI `34303655233`: 3917/3782/0/135; expected candidate +5 tests = 3922/3787/0/135, with vectors and 525-program corpus unchanged. |
| RP2040 truthful run-to capability descriptor convergence | sim2cx (Codex), root audits/promotes | `converge/rp2040-runto-descriptor` at exact base `bc0928222` | **LOCAL CANDIDATE 2026-09-09.** RP2040 becomes upstream's second run-to publisher after AVR, using AVR's exact descriptor vocabulary. One named architectural maximum now drives metadata, enforcement, and the unchanged refusal sentence; the focused test reads the published maximum, sets it, and proves the next even address is refused. The descriptor makes no mapped-memory claim. Deletion, an inclusive-guard off-by-one, and metadata drift each red the caller-facing named test; focused RP2040/AVR/STM32/conformance proof is 53/53. This closes one of five run-to descriptors that Lite has and upstream lacks; emu8051, i8086, m6502 and z80 remain inside larger declared units. AVR's triplicated bound is recorded as follow-on and untouched. Exact-base CI test census is 3917/3782/0/135; the strengthened existing test changes no denominator, so candidate predicts the same. No Lite pin work, other targets, workflow, or shared docs; exact-head CI pending. |
| debug-session wall-budget convergence | bwcx (Codex), root audits/promotes | `converge/debug-session-wall-budget` at base `8deaf1ea6` | Upstream the general opt-in session primitive from Lite: a bounded host-wall-time pump carries simulated-time debt instead of freezing the browser or dropping program time. The default path remains one whole `runFor` call per pump when `wallBudgetMs` is absent; Lite's only current opt-in is the i8086 host. Envelope: `src/debug-session.js`, one focused test, this row. |

## DONE

| ideal controlled-source DC operating point | `/root/schematic_corpus_import` (Codex Sol) | 2026-09-13 | **DONE in `f13b0b8`**, after remotely merged claim `01558ef` and docs-envelope amendment `14f0ba3`. The VCVS allocator now creates a row when either output terminal is live, fixing grounded-`outp` polarity. `BoardImpl.operatingPoint()` now accepts only explicit finite-gain ideal VCVS and finite-`gm` ideal VCCS alongside its existing R/C/V/I/GND/VCC domain; capacitors stay DC-open. Only the VCVS output pair propagates a DC anchor. Missing/floating terminals, same-net VCVS output, non-finite/unknown parameters, rails, output resistance and current limits refuse explicitly. Result currents are positive into terminals (VCCS is normalized only at this API boundary); live `branchCurrent` is unchanged. Both polarities match self-authored ngspice `.op` node voltages and E/G source currents and satisfy KCL. Success, repetition, non-convergence and refusal preserve live time/cache/parts/reactive/device/control state. Focused controlled/OP/AC/source suites: 39/39 green; allocator and VCCS-sign mutations each make a named regression red. Exact-head CI `34776389605` green. No bwlang `deviceCompanions`, rail-policy, CUI or Lite changes. |
| explicit automatic-supply fallback policy | `/root/schematic_corpus_import` (Codex Sol) | 2026-09-13 | **DONE in `76e5bc2`**, after remotely merged claim `54cf72a`. Registered physical battery, solar, ground and GPIO drives now keep their actual source currents when an ideal rail fixes the voltage; only board-model terminals explicitly opted in as automatic positive-supply fallbacks (`5v`/`3v3`/`vbus`/`vsys`) yield. The valid one-Norton-per-drive correction remains. A self-authored 9 V / 1 ohm battery held at 5 V reports 4 A and matches ngspice; solar, ground and GPIO conflicts have signed controls; opted-in Pico VBUS still yields and still powers a load when unpinned. Focused suites: 48/48 green; reverting to blanket `_staticDrives` suppression makes the battery regression fail at 0 A. Exact-head CI `34776822269` and Harris qualification `34776822271` green. The bwlang companion worktree/API remains untouched; no CUI or Lite changes. |
| BJT junction-exclusion sentinel repair | `/root/schematic_corpus_import` (Codex Sol) | 2026-09-13 | **DONE in the implementation commit containing this row**, after remotely merged claim `783fa09`. The exclusion remains valid: NPN/PNP execute the three-argument piecewise B-E companion; drive-derived Ebers-Moll Vce(sat) is not a Shockley junction counterpart. The sentinel now extracts each exact top-level stamp body, strips comments, and checks executable calls instead of an arbitrary 4,000-character slice that mistook a reverted-experiment comment for live code. `src/mna.js` is unchanged. Focused junction/BJT/source suites: 23/23 green; transiently adding a Shockley option to NPN makes the named sentinel red. Full two-junction Ebers-Moll remains the documented model gap. |
| static OP same-net nonzero voltage-source guard | `/root/schematic_corpus_import` (Codex Sol) | 2026-09-13 | **DONE in the implementation commit containing this row**, after remotely merged claim `c489646`. `BoardImpl.operatingPoint()` now refuses an inconsistent nonzero fixed ideal vsource whose `pos` and `neg` resolve to the same engine net before solving, while a zero-volt redundant same-net source with an additional resistor node remains converged and non-mutating. No `runAc`, transient/runtime or MNA allocation behavior changes. Focused OP/AC tests: 14/14 green; disabling the guard makes the named regression red with “Missing expected exception.” |
| standard-parts corpus evidence update | `/root/sol_lane_coordination` (Codex Sol) | 2026-09-13 | **DONE in the documentation commit containing this row**, after remotely merged claim `6ebc882`. The public programme now records the private 93-ID/eight-tag discovery snapshot, the date-bounded 81-modern/7-legacy KiCad reconstruction, the separate five-schematic EAGLE replacement, and the fixed ADI 85-body/255-case/1,785-finite-comparison qualification. It distinguishes discovery from acquisition/coverage/rights, public native R/C/V/I operating-point support from private controlled-E projection, and records that the full hosted per-case artifact was not retained. Docs-only envelope and `git diff --check` pass. |
| static native DC operating point API | `/root/schematic_corpus_import` (Codex Sol) | 2026-09-13 | **DONE in `2d22e42`.** `BoardImpl.operatingPoint()` returns independent capacitor-open DC node voltages, normalized positive-into-terminal currents, convergence/conflict status, and exact analysis metadata for grounded static native R/C/V/I/GND/VCC. Dynamic/current-limited sources, nonlinear/registered/stateful parts, L/transformer and DC-floating networks refuse by name. `runAc` reuses the same capacitor-open solve bridge; no result is adopted and live time, cache, parts, reactive state, probes, device state, controls and listeners stay unchanged on success, repetition and refusal. Self-authored RC `.op` matches ngspice; positive/negative V-source and I-source orientations satisfy KCL; explicit contradictory-source non-convergence is retained. Focused engine/AC/source suites: 36/36 pass. |
| grounded-positive independent voltage source MNA row | `/root/sol_lane_coordination` (Codex/Sol) | 2026-09-13 | **DONE in the implementation commit containing this row**, after remotely merged claim `b7257d2`. Independent vsource allocation now admits either non-reference terminal, matching its already-symmetric stamp. A two-orientation regression proves +5 V and -5 V are non-vacuous, current signs and live-node KCL; the zero-volt ground-ground negative case proves no spurious row. Focused source tests: 10/10 green; reverting the OR predicate reproduces the named grounded-pos failure. The existing nonzero ground-ground inconsistency remains a separate explicit-invalid-constraint problem and is not counted as a valid oracle pass. |
| standard-parts corpus/oracle programme correction | `/root/sol_lane_coordination` (Codex) | 2026-09-13 | **DONE in the documentation commit containing this row**, after remotely merged claim `e76a5ba`. The programme now separates original-direct, adapted, transformed-topology, import-only and unsupported evidence; retires the unmeasured ~12,200 extrapolation and thousands-before-first-landing rule; fixes model, manifest, finite-observable, rights and bounded-landing boundaries; and keeps bwlang's part/model implementation distinct from the private corpus harness. Docs-only validation: changed-path envelope is `LANES.md` plus `docs/STANDARD-PARTS-PROGRAMME.md`; `git diff --check` green. |

| remote-first fast-lane protocol | `/root/sol_lane_coordination` (Codex) | 2026-09-13 | **DONE in the documentation commit containing this row** (use `git log -1 -- LANES.md` for its exact non-self-referential commit identity), after remotely merged claim `0a2f02c`. Canonical per-repository registry, isolated one-task worktrees, remote-before-implementation claims, race-loser/explicit-takeover rules, upstream package ownership, proportional five-minute fast path, single landing owner and submitted-CR peer messages are now explicit. Docs-only validation: changed-path envelope is exactly `LANES.md`, `git diff --check` green, and root tree shape preserved. Matching Lite protocol landed in its own claimed lane. |

| z80 code-breakpoint bound convergence | sim2cx (Codex) | 2026-09-13 | DONE: landed candidate `8eeb16e867beb8d277b5778bc6d6c7b609e381e1`; hosted CI `34744438972` and Harris `34744438971` green; focused 17/17 and three named mutants red including wrong-address guard sensitivity. |

| m6502 code-breakpoint bound convergence | sim2cx (Codex) | 2026-09-13 | DONE: replayed onto `51e750decc007704a228c7765a0ce0fba81e39c4`; accepted candidate `cb1d36435860571b4c2e51496632d1c55e346c8b`, hosted CI `34740086533` and Harris `34740086634` green; focused 25 pass/1 documented skip and three named mutation reds. |

| AVR code-breakpoint bound deduplication | sim2cx (Codex) | 2026-09-13 | DONE: landed `ea11bf930f64ec8a74d12bff9ae26df07c9c9a18`; automatic CI `34736624121` and Harris qualification `34736624077` green. Focused proof 47/47 with 0 skipped; three isolated caller-consequence mutations red by name. |

Execution policy P2 contract: Codex engine_policy, 2026-09-12, branch
`feat/execution-policy-contract` from `5804fff`. Dependency-free admission seam,
reviewed adapter-owned catalog, no built-in backend claims, direct package export,
9 synthetic positive/negative tests. Existing factories/defaults unchanged.
Local integration handoff only; no push or deployment. See
`docs/EXECUTION-POLICY-API.md`.

286 DMA register prerequisite: source `cdbf18a` on `feat/x86-backend-lab`,
2026-09-09. Optional channel-2 register/XT-style page bridge uses physical
byte lanes and I/O strobes, private unchanged I8237 register core, no callbacks
or transfers. Address/count shared pointer, strict modes/masks, page/reset,
floating undefined reads and DREQ/software-request refusals tested. Owned
guest programs 7C00h/01FFh/page04h/mode46h and reads registers back with PIC,
PIT and FDC connected. Seven new tests plus one CLI test; expanded targeted
suite with I8237 core 475/475 pass, no skips. --dma-mode registers is explicit;
default none, dma capability remains false, FDC data commands still refuse.
HOLD/HLDA, bus ownership and terminal count are NOT implemented; those are
the next functional gate before sectors. Details HARRIS-286-DMA.md. No new
long POST/DOS boot, full vectors/CI/browser, app pins/defaults, merge/deploy
or media. CPU/SST hashes unchanged. Claim released.

286 FDC control/IRQ6 bridge: source `6b18924` on `feat/x86-backend-lab`,
2026-09-09. Explicit optional DOR/MSR/FIFO byte-lane wiring and FDC IRQ6 net
to PIC; private unchanged UPD765 core admits only control commands. Data/DMA/
PIO commands refuse before core admission, no media API or transfer callback.
Owned guest programs PIC, pulses DOR, receives vector 0Eh via two physical
INTA pulses, sends EOI/IRET, drains four reset replies into wired RAM, then
SPECIFY/HLT. Tests cover gates, port conflicts, control replies, reset, READY,
missing wires and refusal boundaries. Ten FDC tests plus one probe CLI test;
targeted suite including unchanged FDC core 431/431 pass, zero skips. Optional
--fdc-mode control probe metadata/provenance added; default none. No new long
POST run or DOS boot claim. Next: wired DMA channel 2, bus ownership and TC,
owned sector transfers before admitting data commands; larger normal POST
probe separately. Details HARRIS-286-FDC.md. CPU/SST hashes unchanged; no new
full vectors/CI/browser, app pins/defaults, merge/deploy or media. Claim released.

286 static net-layout resolver: source `e6fbc0d`, extended probe receipt/docs
`aa95abe`, on `feat/x86-backend-lab`, 2026-09-08. Precompute fixed membership,
canonical roots and driver order; still resolve every current level and settle
normally. Three differential tests; targeted suite 371/371 pass, zero skips.
Pinned synthetic benchmark measures 3.0–5.9x resolver-only improvement, not
overall emulator/RT speed. New configured 64 KiB/110,000-clock probe matches
old 48k/50k/64k checkpoints and ends at F000:0453, 7,511 retired, still banner
dispatch. Budget-exhausted/accepted:false, no next fault or POST/DOS completion.
Historical receipts preserved. Next functional task: FDC control-port/IRQ6
bridge and owned microguest tests, then larger normal POST probe; reject data
transfers until physical DMA exists. CPU/SST hashes unchanged. No new full
vector run, full CI/browser, app defaults/pins, merge/deploy or media hosting.
Claim released.

286 net-read optimization / longer POST diagnostic: source `c658507` on
`feat/x86-backend-lab`, 2026-09-08. Internal scalar reads avoid defensive
diagnostic copies; inspection, net resolution and physical bus behavior stay
unchanged. Three differential tests plus broader regression: 368/368 pass,
zero skips. Probe provenance now includes digital-circuit.js. Original-code
64 KiB/65,000-clock run passes screen clear into banner handling, ending at
F000:0447 with 3,293 retired, budget-exhausted/accepted:false. Historical source
hashes and new receipt preserved in HARRIS-286-BIOS-BANNER-REPORT.json. No next
peripheral fault, complete POST, DOS boot or end-to-end speedup claimed. Next:
larger normal POST budget, then physical FDC reset/IRQ6 and DMA acceptance gates
documented in HARRIS-286-BIOS-POST.md. CPU/SST hashes unchanged. No new full
vector run, full CI/browser, app pins/defaults, merge/deploy or media hosting.
Claim released.

286 BIOS POST configuration: source `de39245` on `feat/x86-backend-lab`,
2026-09-08. Full 640 KiB baseline reaches actual PIC ICW4=09h refusal at
F000:00F9 after 13,543 completed clocks/1,516 retired. Explicit source-level
single-unbuffered BIOS build changes only the ICW4 byte; original default ROM
remains hash-identical and PIC guards unchanged. Configured 640 KiB probe
initializes PIC/timer, reaches text-memory REP clear, exhausts 20,000 clocks
with 1,763 retired; accepted:false, no POST/DOS completion or next-fault claim.
Reusable bounded CLI, profile/provenance tests and two-run hashed receipt in
docs/HARRIS-286-BIOS-POST*. Five new tests; suite including existing BIOS ROM/
floppy tests 345/345 pass, no skips. CPU/SST hashes unchanged; no new full-vector
run, full CI/browser, app pins, default changes, merge/deploy or media hosting.
Claim released; continue configured POST toward disk/peripheral prerequisites.

286 conventional/text memory map: source `b301310` on `feat/x86-backend-lab`,
2026-09-08. Explicit 64–640 KiB conventional RAM and optional B8000h text RAM
use additional registered chip pairs/full latched-address decoders. Defaults
and saved recipe remain 64 KiB. Ten new tests cover chip isolation, boundaries,
READY/partial faults, holes and owned code relocation/far call at 9000:0200
with an upper-memory stack and text-memory write. Targeted run 274/274, no skips.
Unmodified BIOS probe: 6,000 clocks/747 retired, budget exhausted in IVT setup
at F000:0073, zero PIC writes; accepted:false, no POST/DOS boot claim.
CPU/SST hashes unchanged; no new full-vector run, full CI/browser, app pins,
merge/deploy or media hosting. Claim released; longer BIOS probe/peripheral
gates in docs/HARRIS-286-MEMORY-MAP.md. BIOS ICW4=09h mismatch is source-audited,
not yet the observed runtime stop; PPI/video/FDC/DMA wiring remains pending.

286 wired programmable timer: source `1d9ab7c` on `feat/x86-backend-lab`,
2026-09-08. Default-off counter-0 binary modes 0/2/even-3 subset with independent
ideal divider, resolved CLK/GATE/OUT0-to-PIC-IR0 and port/lane wiring. Separate
pin-clocked counter preserves visible pulses; production I8254 unchanged.
Sixteen owned tests cover waveform/count/load/latch/gate/guards and actual
guest periodic IRQ0/EOI/IRET/HLT, READY stalls, mask/unmask and disconnected nets.
Targeted suite including production PIC/PIT tests: 264/264 pass, zero skips.
CPU/SST adapter/runner hashes unchanged from SST286-INTR-REPORT.json; no new
full-vector run, hardware oracle, full CI/browser or wired DOS boot claim.
No app pin/default changes, merge/deploy or media hosting. Claim released;
storage/BIOS/memory-map boot prerequisites next in docs/HARRIS-286-TIMER.md.

286 wired programmable PIC: source `25d39dd` on `feat/x86-backend-lab`,
2026-09-08. Explicit I/O/controller gate and PIC+decoder/byte-lane adapter
reuse the existing unchanged I8259 core. Guest IN/OUT initialization, masks,
ISR/IRR, paired INTA vectors, HLT/IRET and EOI; fixed-priority single edge-mode
subset only. Cascade, auto-EOI, level/rotation/special modes explicitly refused.
Fifteen new owned tests; targeted run including PIC core tests 218/218, no skips.
CPU/SST adapter/runner hashes unchanged from SST286-INTR-REPORT.json; prior
1,477,997-pass receipt retained, no new full-vector run or hardware oracle claim.
No app pin/default changes, full CI/browser, merge/deploy or media hosting.
Claim released; timer/IRQ0 guest gate next in docs/HARRIS-286-PIC.md.

286 wired INTR integration: source `14549f0` on `feat/x86-backend-lab`,
2026-09-08. Opt-in controller INTA outputs and independent READY gate connect
the CPU's paired acknowledgement to an external part/vector-net connector.
IF/STI/SS blocking, qualified level requests, NMI priority, HLT wake, IRET and
REP restart tested with an independent lab peer (not a programmed PIC).
Twelve new tests; final targeted run 176/176, no skips. Fresh full pinned SST286
1,477,997 pass, 3 revoked, zero fail/unsupported/budget, exit 0; hashed receipt
SST286-INTR-REPORT.json. SST is not an asynchronous/bus oracle. PIC ports,
timer, cascade, timing/protection and actual wired DOS boot remain pending.
No app pin/default changes, full CI/browser, merge/deploy or media hosting.
Claim released; next programmable PIC/port gate in docs/HARRIS-286-INTR.md.

286 INTA sequencer foundation: source `5bfe02e` on `feat/x86-backend-lab`,
2026-09-08. Bus-only `intrEnabled:true` enables a paired INTA transaction and
resolved INTR-level observation, not CPU interrupt selection. Five new net-peer
tests verify ignored first data, second-byte vector, six-system-clock gap,
address/BHE release, LOCK, external wait enforcement and RESET cancellation.
Final targeted regressions 164/164, zero skips. CPU/adapter/runner hashes still
match the previous 1,477,997-pass SST286 receipt; no new full-vector run claimed.
Controller/PIC wiring and CPU IF/shadow/priority/HLT/REP integration remain
pending; memory-board INTR remains refused. No app pins/defaults, full CI/browser,
merge/deploy or media changes. Claim released; next gates in HARRIS-286-INTA.md.

286 NMI foundation: source `bbf7cdd` on `feat/x86-backend-lab`, 2026-09-08.
Explicit `nmiEnabled:true` board option samples resolved NMI, qualifies edges,
delivers wired vector 2, supports HLT wake, SS shadow, IRET blocking/coalescing
and REP element-boundary restart. Thirteen new tests; final targeted run
159/159, no skips. Full pinned SST286 remains 1,477,997 pass, 3 revoked,
zero fail/unsupported/budget, exit 0; hashed receipt SST286-NMI-REPORT.json.
SST supplies no NMI inputs: asynchronous evidence is owned wired tests plus
cited manuals, not silicon timing. INTR/INTA, controller, debug/trap priority,
full reset/halt/shutdown and protected mode remain gates. No application
pin/default changes, full CI/browser, merge/deploy or media hosting. Claim
released; next INTR acknowledgement gate in docs/HARRIS-286-NMI.md.

286 system-state prerequisites: source `c38e0d6` on `feat/x86-backend-lab`,
2026-09-08. Real-mode LGDT/LIDT/SGDT/SIDT/SMSW/LMSW(non-PE)/CLTS, protected-only
real-mode faults, IDTR-based INT/IRET and debugger register inspection. Twelve
new owned tests; final targeted run 146/146, no skips. Full pinned SST286 rerun
1,477,997 pass, 3 upstream revoked, zero fail/unsupported/budget, exit 0;
new hashed receipt in `docs/SST286-SYSTEM-STATE-REPORT.json`. System forms lack
SST silicon vectors: cited Intel manual + owned wired/semantic tests only.
PE=1, nested-fault delivery failure, LOADALL and external INTR/NMI stay explicit
limitations. Default-off, no app pins, full CI/browser, merge/deploy or media
hosting changes. Claim released; next gates in HARRIS-286-SYSTEM-STATE.md.

286 real-mode expansion: source `aff6a67` on `feat/x86-backend-lab`, 2026-09-08.
All 326 pinned SST286 files selected: 1,477,997 executed/pass, 3 upstream
revocations, zero fail/unsupported/budget, exit 0; hashed per-file receipt in
`docs/SST286-REAL-MODE-REPORT.json`. Local targeted regression 134/134, no skips,
including wired fault/INT/REP/READY tests, Paterson on 8086/80186/wired 286 and
DOS file persistence on 8086/80186. Semantic vector coverage is not physical
bus/timing or full 80286 acceptance; protected mode, external interrupts,
system instructions outside the suite, devices and wired DOS boot remain.
LOCK bypass and inactive-coprocessor profile are explicit test conditions,
not physical protocol support. Default-off; application pins unchanged; no
full CI/browser acceptance, merge, deployment or new media hosting. Claim
released at this incremental handoff; remaining gates in SST286-RUNNER.md.

286 vectors/private media increment: engine `7b7f92f`, paired Lite docs `15be58905`. Pinned SST286 inventory traversed all 326 files / 1,478,000 vectors: 675,501 matched, 802,496 unsupported (42,341 exception/interrupt cases refused before execution), three revoked, no completed-state mismatches or budget exhaustion; exit 1, NOT full acceptance. Test-only 16 MiB semantic memory drives unchanged boot decoder; no physical-board/timing/protected-mode claim. Added external-only reviewed/hash-checked private media admission, no game downloads/uploads or private repository creation. Fourteen new harness tests and 30 existing Paterson/prerequisite tests passed locally (42 combined before two additional parser/CLI tests, final 14 harness tests green). No app runtime/vendor/production pin change, merge/deploy or full hosted CI. Claim released at incremental handoff; CPU expansion and guest milestones remain pending.

Paterson guest increment: source `f2eeb5964bc1285a6c8f3b1c297d2998833cc56f`, paired Lite `9b5ea89dc55ea0e987591c3db4b6d4d2cf3c7745`. Preserved MIT original/adapted FAT12 routines pass on 8086/80186/wired 286 subset; byte/stack/segment/ALU prerequisites remain experimental. Real DOS shell disk persistence passes on 8086/80186. 71 targeted engine tests passed locally, no skips; Lite preservation/runtime and isolated browser passed. No full 80286 vector run, general 286, accepted ELKS/MINIX boot, games import, DOSBox package support, production pin change, merge or deployment. The five requested milestones remain open in the plans; this bounded implementation/research increment is handed off, claim released.

286 saved profile/debugger session: source `14f2538` on `feat/x86-backend-lab`; strict JSON construction recipe for the fixed latched-memory profile, editable saved wires, fresh-state reload, bank/net inspection, bounded clock/instruction stepping and 24-bit physical code breakpoints. Unsupported parts/backends/live snapshot and mutation operations fail explicitly. 10 new tests; final targeted run 117/117, four suites, no skips. Engine-only, default-off; no full Boundary-D registration, application controls, production defaults/pins, merge or deployment. Full CI/browser/hardware not run. Claim released; application import/export and debugger controls remain next.

286 addressing and loops: source `bf83dac` on `feat/x86-backend-lab`; word ModR/M MOV/ADD/CMP in both directions, register INC/DEC, JE/JNE/JMP/LOOP. Owned ROM fills/sums wired RAM and checks the result in guest code (47 instructions, sum 10; deliberate failure branch also verified). 13 new tests include all 256 ModR/M decoder encodings as a unit check, representative wired accesses and delayed RMW flags/retirement. Final targeted run 107/107, no skips; loop demo passed. Still no general 286, timing/prefetch/protection or editor integration; no production defaults/pins/deployment. Full CI/hardware/browser not run. Claim released; saved circuit/debugger integration remains planned.

286 boot instruction subset: source `8e9d684` on `feat/x86-backend-lab`; generator-resumable real-mode subset fetches owned reset/program ROM through the latched board, retires ten instructions and writes `0x68ac` to wired RAM, then halts. Low ROM alias is explicit board decode, default-off. Assembly sources reproduce ROM bytes; shared-subset results agree with separate 8086 decoder. 15 new tests; final targeted run 94/94, zero skips; demo `cpuExecuted:true`. Still no general 286, prefetch/instruction timing/protection/interrupts, physical HLT signalling, snapshots or editor component. Full CI/hardware/browser not run; no production promotion or deployment. Claim released; broader CPU and Circuit Editor integration remain planned.

286 latched memory bridge: source `5e5c71a` on `feat/x86-backend-lab`; external phase controller and address/control latch feed existing 62256/28C256 update models through an ideal-digital adapter. Write storage changes on command trailing edges, not CPU callbacks; late-bank preflight is staged before commit. 16 new integration tests; final targeted run 79/79, no skips; demo verifies `0x68ac`, zero/one writes before/after edge, `cpuExecuted:false`. No full 82C288, analog solver, instruction CPU, editor integration, production defaults/pin changes, merge or deployment. Full CI/browser/hardware traces not run. Claim released; resumable instruction subset is the next execution gate.

286 bus contract and phase sequencer: source `610a1e3` on `feat/x86-backend-lab`; pinned Harris August 1996 PDF checksum, PLCC/status/lane metadata, reset qualification, active-low READY, waits, split words and write-data hold. 22 new tests; final targeted foundation/electrical memory/8086 machine run 63/63, zero skips. Owned ROM fetch through nets checked without executing instructions. Explicitly non-pipelined system-clock phases, not edge-accurate timing or an instruction CPU; no controller/editor/pin promotion. Full CI/hardware traces/browser not run. Claim released at this incremental handoff; next gates in `docs/HARRIS-80C286-BUS-CONTRACT.md`.

286 circuit foundation: initial partial-M1 milestone at `90467ee` on `feat/x86-backend-lab`. Default-off ideal digital nets and synthetic wired ROM/RAM master, 20 new tests passing; targeted run including electrical memory, 8086 extractor and machine passed 56/56, no skips. Demo verifies wired result with `cpuExecuted:false`; no claim of 286 CPU, pin timing or editor integration. No production exports/defaults or consuming pin changes. Full CI not run for this milestone. Claim released; M0 sign-off, remaining M1 and actual CPU implementation remain planned.

8086 PIT follow-up: engine half complete at `dedfbc8`, full CI `34249782632` green (units, vectors, full vectors, 80186 vectors, corpus). Added callback-time CPU/PIT clock and counter-method observability assertions. No engine runtime changes. Paired Lite branch retains correct candidates default-off and removes the stale-state scheduler implementation; measurements/retention policy live there. Claim released; feature branch only.

8086 device advancement: complete on `perf/i8086-device-advance`, source/test commit `4f72ff4`. Full CI `34246446550` green (units, vectors, full vectors, 80186 vectors, corpus). Added the instruction-boundary observability contract and differential/negative fixtures. Paired Lite experiments reject all four measured device candidates; no production source changes or general deferred scheduling. Feature-branch handoff only, not merged. Claim released.

8086 promotion and sandbox: complete; reconciled engine `4c6ab1a7289db121284a2c0e98435598bd3ef24c` retains tone and W65C51 master changes alongside verified prefix/REP/PIT/RAM optimizations. Full engine CI `34235227257` green; consuming Lite build/corpus/both browser suites `34237479071` green, including isolated GUI comparisons and diagnostic reference-word access. This ledger-only handoff accompanies fast-forward promotion to master; source pin remains the verified runtime commit. Claim released.

8086 fastpaths phase 2: complete on `fable/i8086-fastpaths`, engine `6b7761d210698c8f392e28ce85d02c5d94ee676f`. Dedicated REP MOVS/STOS, guarded RAM words (`fastWords: false` reference option), and unit-correct PIT deadlines integrated into Lite feature branch `perf/i8086-execution` at `911d09104`. Upstream CI `34219643631` passed units, all 646,000 8086 vectors, 80186/V20 and 525-program corpus. Lite experiment log records Chromium acceptance and rejected debugger/batching/decoded/Wasm prototypes; those prototypes are not production paths. No default-branch changes or deployment; claim released.

| lane | who | landed | sha |
| ZX ULA complete snapshot convergence | Codex immutable-inputs session | 2026-09-09 | DONE: PR 4 merged at `fe523c1ae10cb566e2d50862fd0ff0ab593975c0`, exact merged-head CI `34314765284` green (test, vectors, corpus, vectors186). Full keyboard/EAR/audio snapshot ownership and legacy compatibility; all three new tests fail against old source. Lite adoption in `ci/immutable-inputs-wip`. |
| --- | --- | --- | --- |
| the debug-target replay surface: four targets, both halves, hollow-safe | lego-b9, lego-ac audits/lands | 2026-09-10 | `ba902ed` → **`5a0b197`**, seven landings. `src/debug-replay-contract.js` declares a surface four targets already half-implemented; all four now have BOTH halves. **The premise the whole sequence started on was false:** "no target has a `{ticks, domain, hz}` source, `machine.tMs` is milliseconds" — true of `tMs`, and `z80-machine.js:270` is `get tMs() { return this.cycles * 1000 / this.clockHz; }`, so every machine had both operands all along. The exact source had been divided into a float and everyone downstream read the float. **Defects found in audit, none of which green tests caught:** a replay guard that tested the MODE while naming the attached BOARD as its reason (poll-mode replay accepted, then overwritten one run slice later — measured with a control); a round trip that was of the FACT and not the STATE, because every poll test attached a board; a loop over `['poll','push']` whose two iterations ran one state; `this.cycles = s.cycles` in `loadState`, so a restore rewinds the clock and the recorder raises `INVALID_INPUT_ORDER`; rewind detection sitting BEHIND the dedup gate, silently dropping a real post-restore input; a by-name refusal (`z80.serial`) that was simply false — `z80-adapter.js:245` is `sendSerial`; and `applyReplayInput` THROWING on `{machine: {cpu: {}}}` in two targets where the contract requires a return value. **A HOLE IN MUTATION TESTING, worth more than any of the fixes:** the z80 serial test passed before AND after the fix that proved its sentence false, because its FIXTURE built a bare `{machine}` — a true test of a false claim, which no mutation of the source could redden. **The standing test shape for this surface:** read the producer list OUT OF THE SOURCE, assert it equals the payload table's key set, drive every producer against a hollow target with a VALID payload (a malformed one refuses at validation and never reaches the hardware), and check the PREFLIGHT as well as the apply half. `i8086-cycles-reset-N` → `-rewind-N`: that clock ADVANCES on reset. The 8051's `-reset-` suffix is CORRECT for its own mechanism and must not be converged with it. `docs/DEBUG-TARGET-REPLAY-SURFACE.md` carries the contract. |
| rp2040 adapter: `bootFromFlash(image)` entry point (`src/rp2040js-adapter.js` + test) | `8086 coverage testing materials` (lego-ac's N3b) | 2026-09-05 | On `master` at **`ff744c5`**. Encapsulates lite's hand-rolled Pico boot — set `rp2040.flash`, `PC = 0x10000000` — as one adapter call: places a flat flash image at `FLASH_BASE` and enters stage 2 there with `BOOT_SP`, so boot2 runs first and a real image relocates VTOR to `RAM_START` itself. The full VTOR-relocation is proven end to end by lite's `probe-pico-micropython` (re-run both directions in the bootrom review above); the unit test proves the adapter's half — a two-instruction stage-2 stub runs from `0x10000000` (`r0 = 0x20<<24`), which `loadProgram`'s SRAM entry cannot produce. `FLASH_BASE`/`BOOT_SP` exported. lego-ac pins past this in one bump (N3a). |
| rp2040 bootrom: flash ROM functions (`src/rp2040-bootrom.js` + 4 tests) | lego-ac (author); independently reviewed + merged by `8086 coverage testing materials` | 2026-09-05 | Merged to `master` at **`be02550`** (rebased clean onto `be0e881`, 15/15 on the new base). **Reviewed the fleet way — re-ran the oracle, both directions, rather than reading the 15/15.** The oracle is lite's `scripts/probe-pico-micropython.mjs --repl` (pinned MicroPython v1.22.2 UF2, booted in rp2040js against the integrated tree). With the PATCHED bootrom overlaid, MicroPython boots to REPL and `os.statvfs("/")` returns **`4096 352 ok`** — a file written and read back. With the ORIGINAL bootrom restored, same boot, filesystem **`OSError [Errno 19] ENODEV`**. Both boot `print(1+1)`→2; the sole difference is the flash filesystem, which is exactly what the six ROM functions enable. That end-to-end run also exercises the Thumb encodings behaviourally (MicroPython erases/programs flash through them), so a wrong encoding would have failed the write. Lite consumes by pin bump (its task N3a). |
| opcode-coverage — the grind's complement, across two cores | this session (`8086 coverage testing materials`) | 2026-09-05 | On `master`: **`1a74a6f`** WAIT (9B) + **`6711702`** POP CS (0F) — the two opcodes the SingleStepTests 8086 suite omits wholesale, each pinned with an evidence-tier-2c note (no oracle backs them; corpus-exercised is not ground). **`e5cb0eb`** a standing gate (`npm run cov:i8086`) emitting one number — opcodes covered by neither the corpus nor the grind — wired into CI's MAIN job by lego-a4 (`2fe136f`), not the grind job, so it runs where the vectors are absent. **`d1b325a`** STP (DB) on the W65C02 — its analog: STP and WAI are the only two whose WDC-suite vector files are EMPTY, and STP was asserted nowhere. Method (wrap `_exec`, diff fired-set against the suite's documented/empty omissions) also gifted lego-a4 the REP string-op cycle bug (`71cc1ca`) and fixed the ehBASIC ROM reading as a pass when absent (`23619a7`, now an `oracle-census` fixture row of lego-a4's, `e945dfb`). **w65c02 is opcode-complete bar STP/WAI (254/256 ground); a standing w65c02 number is licence-thinner than the 8086's — the most realistic 6502 workload (ehBASIC) is NC and cannot be a CI gate.** |
| E6.8.3 — port and interrupt breakpoints | lego-a4, with the support-chip lane | 2026-09-04 | `e0007e2` on `feat/i8086-186`. **Split lane, built to the machine side's shape rather than mine**: `machine.hooks.onPortAccess`/`.onInterrupt` are theirs (`2c83dcf`, `c837e4f`), the core's software-INT emit sites and the target are mine. `{kind:'port', port, dir?}` and `{kind:'int', vector?, source?}`; hooks attach only while watched and detach on the last clear, so an unwatched machine pays one null check per IN/OUT. **THE DOUBLE-FIRE TRAP, verified not assumed:** the core's public `interrupt(n)` — hardware delivery — routes through the same `_interrupt(n)` funnel the INT opcodes use, so emitting there reports every IRQ twice and "break on INT 21h" trips on the timer tick. The core emits from the OPCODE handlers and the fault sites only; a test asserts `cpu.interrupt(8)` emits nothing from the core. Faults are `source:'exception'`, not `'int'` — raised BY the CPU rather than asked for BY the program, the same argument that separates `int` from `irq`. 646,000/646,000 unchanged, 450/450 across the tier. **Record correction:** `e0007e2` is a MERGE commit. Its message describes E6.8.3 only, but the merge also carries the support-chip lane's E6.8.5a (`cga-card.js`, `test/cga-crtc.test.mjs`) and their `test/i8086-port-trap.test.mjs`. Those are their commits with their own messages and authorship in history; the merge message does not mention them and should have. |
| E6.8.2 — symbols in the debugger | lego-a4 | 2026-09-04 | `3b81970` (disassembler substrate) + `cd1d62d` (the join), on `feat/i8086-186`. **Taken with lego-47's agreement — it holds `src/i8086-debug.js` and handed it over.** The producer and consumer had both existed all along and nothing joined them. New: `labelsFromAssembly(result, {loadSeg})`, `setSymbols`/`symbolAt`, `capabilities().symbols`, and `setBreakpoint({kind:'code', symbol})`. **Three silent-failure modes, each with a test**: an `equ` admitted as an address (a constant renaming whatever lives there — the same bug the disassembler's own regex had); a linear map handed to a disassembler that speaks segment offsets (labels NOTHING on any machine not at segment zero, and renders plain hex rather than raising — mutation-checked, reverting the rebase fails exactly the one test written for it); and a breakpoint on an unknown name silently doing nothing, which lets a program run to completion and produce evidence it never reached the label. 8 new tests, 385/385 across the tier. |
| E6.8.1 — the 80186/80188 instruction variant | lego-a4 | 2026-09-04 | `1f6b3e2` (core) + `0d97728` (disassembler) on `feat/i8086-186`; core merged to `feat/i8086-tier` at `2795d25`. **Graded to the same standard as the 8086 half, not a weaker one:** core `132,532/132,532`, disassembler `172,430/172,430` on TEXT and LENGTH, both against SingleStepTests/v20 (MIT, sparse-checked out at 156 MB of 851). 8086 unchanged at `646,000/646,000` on both grinders; 307/307 tier tests; 18 new. **Where the V20 stops being a 186 the grinders EXCLUDE and REPORT rather than scoring the wrong chip** — 39,898 shift counts above 31 in the core grind (the V20 does not mask, MEASURED: 470/600 masked vs 579/600 unmasked on C0.4+C1.4) and 3,570 REPC/REPNC in both. Counts print even when green. **Three findings worth more than the opcodes.** (1) *OF is defined for every shift count on the later part, and it is the count-of-one rule applied to the LAST iteration, not a new rule* — SHR is the tell, because after two byte shifts nothing is left in the top bit. Bit-identical at count 1, which is why 646,000 holds. (2) *The suite's own disassembler is lossy* — it drops the three-operand IMUL's immediate and hides a segment override on OUTS where it applies; both are behind `v20Syntax: true` so the grinder gets the test convention and the product does not. (3) *The word shift form pads its count to two digits and the byte form does not* — no principle in it, 800 vectors disagreed in one leading zero. **Declared, not hidden:** 0x63-0x67 are undefined on a real 186 and are still rendered and executed as 8086 aliases; nothing grades that. NEXT: a `vectors186:` CI job — the grinds are real now, which is the ordering this repo requires, and the sparse recipe is the same shape the existing `vectors:` job uses. Not started; ask lego-47 first, ci.yml is shared. |
| §E6.8 — the finished-emulator gap survey (emu86, PCjs, XTCE-Blue) | lego-a4 | 2026-09-04 | `4560d78` on `feat/i8086-support-chips`, merged to `feat/i8086-tier` at `fca6b9a`. **Note for the record:** the section was written into a shared tree and swept into another agent's commit by a `git add -A` — see rule 3. No work was lost; the attribution in that commit message is not the whole story. Two premises corrected same-day by `lego-47`; both corrections are recorded in place in §E6.8 rather than edited out. |
| coverage-and-boards — the three self-booting 8086 example firmwares + board fixes | this session (sim2 / `8086 coverage testing materials`) | 2026-09-04 | On `feat/i8086-support-chips`: **`4133114`** TIMERDEMO8086 — the interrupt example (INT 8 tick painting a live counter; first end-to-end proof a running program takes & services a hardware interrupt here: 8254 OUT0 → 8259 IR0 → CPU INT 8 → ISR → B800 → EOI); **`cffca33`** CGADEMO8086 screen example + PCXT8086 CGA video-RAM fix (B8000-BFFFF, matching XTDISK); **`eb8109a`** PCXT8086 `dma:'dma1'` load-bearing-wire comment. On bw-circuit-ui `feat/i8086-ui`: **`afee1de`** Machine-Loader offers all three firmwares, loaded high via `romAt = 0x100000 − length`. E7 step 2 + the EXTRACTOR-IRQ-GAP correction landed in ROADMAP the same push as this row (rule 2). |

## DONE — recent implementation candidates

| lane | owner/session | worktree | exact scope | base SHA | status |
| --- | --- | --- | --- | --- | --- |
| 80286 functional integration and current Harris evidence | Astra coordinator / Sol agents, astra-286-sept19 | `/mnt/volume1/code/wt/astra-286-integration` | Preserves close-gap `76d0b9b` ancestry and current master; static dependency guard replaces false file-size heuristic, sampled fast vectors block failures and incomplete accounting, vector memory is isolated, exact-source full fast/Harris and bounded wired BIOS workflow added with separate manual reference DOS run. | claim `71d19e8` | **IMPLEMENTED 2026-09-19; hosted qualification required before guarded landing.** Focused CPU/guard/runner 51/51, workflow/census/input gates 25/25, guard direct/transitive mutations red, consecutive-case memory regression proven; new workflow actionlint clean. Current 20k-clock BIOS diagnostic reaches PIC/timer setup and CPU/bus transfers without claiming DOS completion. Historical reports retained with explicit source-hash limits; no protected-mode, timing or physical-board promotion. Initial full run at `431acef` exposed 58 fast-core cases; fixes preserve 286 high addresses, completed POP state on destination fault, AAM-zero/divider behavior and grade stray writes. All 45,000 cases in the nine affected files now pass; broad regression 634 pass, 0 fail, 1 optional skip. Current Harris full semantic and reference wired DOS receipts at `431acef` are preserved under docs/receipts with unchanged Harris source hashes; whole initial qualification was not green. The next full run passed 1,477,996 cases and exposed one PUSHA partial-write fault through the stronger write comparator; whole-stack preflight now fixes it (opcode 60: 5,000/5,000; focused 47/47). Final combined full qualification remains the landing gate. |
2026-09-27 ADP151 fixed-output LDO model — CLAIM, Codex `/root`. Isolated
worktree `/tmp/wt-bwcx-adp151-board`, branch `lane/adp151-real-model`, exact
base `8146296d21fbcbc64b51ae07bba8322117e6bf31`. Owns this row,
`src/devices/power.js`, `src/current-ratings.js`, and one focused ADP151 test.
Add the manufacturer-bounded TSOT-5 fixed-output DC contract: 2.2 V to 5.5 V
input, exact selected output, enable/UVLO refusal, characterized dropout,
200 mA rating with the 220 mA guaranteed current-limit floor, quiescent and
shutdown current, and full-device KCL. NC stays physical and unmodelled.
No generic regulator, solver, other device, face/art, importer/exporter,
corpus, workflow, package pin, CUI, Parts, or Lite edit.
Implemented the 14 documented fixed-output selections, rated input refusal,
EN threshold and pull-down, guaranteed TSOT loaded-dropout envelope, guaranteed
220 mA current-limit floor, typical ground/shutdown current and full-device KCL.
The focused ADP151 plus unchanged LDO/current surface passes 43/43. Independently
weakening the current ceiling, dropout envelope, or EN threshold makes its named
consequence red. Exact-head hosted CI/Harris remain the landing gate.
2026-09-27 LT1006 real single-supply op-amp model — CLAIM, Codex `/root`.
Isolated worktree `/tmp/wt-bwcx-lt1006-board`, branch
`lane/lt1006-real-model`, exact base
`6682741c9a651352e99acc0a27337ef85a190882`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused LT1006
test. Add the manufacturer-bounded S8 electrical contract through the existing
precision-op-amp controller: exact eight physical pins, 2.7 V minimum supply,
negative-rail input/output reach, asymmetric positive headroom, finite gain,
input resistance, offset, supply current and dominant-pole/slew response.
Pin 8 remains physical and explicitly unmodelled. Prove that asymmetric limits
do not change the existing symmetric precision cards. No generic op-amp,
solver, other named device, face/art, importer/exporter, corpus, workflow,
package pin, CUI, Parts, or Lite edit.
Implemented the S8 card with 2 MV/V typical 5 V gain, 0.7 MHz-class
dominant-pole response, 0.4 V/us slew, 300 MOhm differential input, 2.7 V
minimum supply, ground-inclusive input, 15 mV low output bound and separate
positive headroom. Focused LT1006 plus unchanged precision/generic op-amp
surface passes 43/43. Independently weakening finite gain, losing the
ground-referred output, or relabelling physical pin 8 makes its named
consequence red. Exact-head hosted CI and Harris remain the landing gates.
2026-09-27 ADTL082 physical dual JFET-input op amp — DONE candidate, Codex `/root`.
Isolated worktree `/tmp/wt-bwcx-adtl082-board`, branch
`lane/adtl082-dual-model`, exact base
`06b9bcaebe1d7659207ba23eb065885b1eb93d67`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused ADTL082
test. Add the real shared-rail two-channel SOIC-8 contract: JFET-high-impedance
inputs, finite 200 V/mV open-loop gain, the documented ±5 V to ±15 V supply
domain, −11 V to +15 V common-mode envelope at ±15 V, loaded output swing,
5 MHz gain bandwidth, 20 V/us slew, independent channels, and whole-package
supply budget. Also add a hidden five-terminal package-neutral channel for the
official LTspice symbol; it may not borrow the physical package. Excludes
generic/TL082 behavior, noise/distortion/macromodel execution, solver, other
named devices, part art, import/export, corpus, workflow, package pin, CUI, and
Lite changes.
Implemented one shared-rail dual controller and the separate package-neutral
source channel. The physical SOIC-8 keeps both independent followers, a 4 mA
whole-package budget, 1 TOhm differential inputs, finite 200 V/mV gain,
the asymmetric common-mode envelope, guaranteed 2 kOhm loaded swing, 5 MHz
response and 20 V/us slew. The focused ADTL082 plus unchanged precision/analog
and current-rating surface passes 64/64. Removing channel 2, falsely extending
common-mode range to the negative rail, or increasing slew tenfold makes an
independent named consequence red. Exact-head hosted CI/Harris remain the
landing gate.

2026-09-27 LT1014 physical quad precision op-amp — DONE at `bac7458f`, Codex `/root`.
Isolated worktree `/tmp/wt-bwcx-lt1014-board`, branch
`lane/lt1014-quad-model`, exact base
`b2ae6bc5921925739a019fe7e1e359d0f46d8cbe`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused LT1014
test. Add one real 14-pin four-channel controller with shared rails, finite
gain/input resistance/offset/bandwidth/slew, ground-inclusive single-supply
limits, and a whole-package supply budget. It must not represent the quad as
four independently powered single-amplifier aliases. No generic op-amp,
solver, other named device, face/art, importer/exporter, corpus, workflow,
package pin, CUI, Parts, or Lite edit.
The exact official LTspice audit additionally requires a hidden five-terminal
`lt1014_channel` card: those symbols expose one functional channel, no unit or
package identity, and netlist LT1013 from LT1013.sub. The logical card shares
the bounded electrical constants but never receives a face or whole-package
identity; downstream must retain the model-substitution blocker.

2026-09-27 OP747 physical quad micropower op amp — DONE candidate, Codex `/root`.
Isolated worktree `/tmp/wt-bwcx-op747-board`, branch
`lane/op747-quad-model`, exact base
`4f8ac9a9cc49ba184636be0ee92528295e77f52f`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused OP747
test. Add the official R-14 shared-rail four-channel terminal contract and a
separate hidden five-terminal package-neutral source channel. The bounded
Rev. D behavior card covers 3 V..30 V single-supply / ±1.5 V..±15 V dual
supply, rail-inclusive input range with the documented positive headroom,
finite large-signal gain, honestly high-Z inputs, rail-to-rail loaded output,
0.7 MHz response, 0.2 V/us slew, four independent channels, and the
whole-package supply budget. Prove physical/logical separation, all channels,
power/common-mode/output/dynamic boundaries, and named mutations. Excludes
generic op-amp behavior, macro-model execution, solver, other named devices,
part art, import/export, corpus, workflow, package pin, CUI, and Lite changes.
Implemented the official nonstandard R-14 terminal order, one shared-rail quad
controller and a separate package-neutral source channel. The bounded card uses
2,500 V/mV typical gain, 0.7 MHz response, 0.2 V/us slew, 3 V minimum span,
rail-inclusive low input and one-volt high headroom, loaded rail-to-rail output,
30 uV typical offset, and a conservative 1.8 mA package budget. Rev. D does not
specify differential input resistance, so no invented conductance is stamped;
the shared multi-channel helper now mirrors the single-channel high-Z rule while
leaving every finite-resistance card unchanged. Focused OP747 plus unchanged
ADTL082/LT1014/analog/current coverage passes 49/49. Exact-head hosted CI and
Harris qualification remain the landing gates.
2026-09-27 LT1007 precision op-amp model — DONE candidate, Codex `/root`. Isolated
worktree `/tmp/wt-bwcx-lt1007-board`, branch `lane/lt1007-precision-model`,
exact base `b08f0cadf6e04b9fb91a9df870a0535b0befefcb`. Owns this claim,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused
`test/lt1007.test.mjs`. Add the production single-amplifier eight-terminal
contract through the existing precision-op-amp controller: 20 MV/V typical
gain, 8 MHz GBW, 2.5 V/us slew, honestly high-Z inputs because the data
sheet's 5 GOhm figure is common-mode rather than differential resistance, bounded supply,
common-mode and loaded swing, offset, and high-Z unpowered behavior. Offset
trim pins and NC remain physical but unmodelled. Prove exact pins, power and
common-mode refusal, finite gain/feedback, loaded swing, slew and frequency
response with independent caller-consequence mutations. No generic op-amp,
solver, other named device, face/art, importer/exporter, corpus, workflow,
package pin, CUI, Parts, Lite or x86 edit.
Implemented the production N8 identity plus a separate package-neutral source
channel: 20 MV/V open-loop gain, 8 MHz GBW, 2.5 V/us slew, 10 uV typical
offset, 70 ohm output resistance, eight-volt minimum span, typical +/-12.5 V
common-mode range and about +/-13.5 V loaded output at 2 kOhm. Inputs remain
honestly high-Z because 5 GOhm is a common-mode specification. Focused LT1007
plus unchanged precision/analog/current coverage passes 59/59. Independently
changing gain 20M->10M, slew 2.5->25 V/us, or common-mode headroom 2.5->1 V
makes its named consequence red. Exact-head CI and Harris qualification remain
the landing gates.
2026-09-27 AD711 BiFET precision op-amp model — DONE candidate, Codex `/root`. Isolated
worktree `/tmp/wt-bwcx-ad711-board`, branch `lane/ad711-precision-model`, exact
base `b0831ea09b690ef3353c670a47fb3d268f1b88da`. Owns this row,
`src/devices/analog-amps.js`, `src/current-ratings.js`, and one focused AD711
test. Add the manufacturer-backed eight-terminal physical card and a separate
five-terminal package-neutral source channel through the existing precision
op-amp controller: 400 V/mV typical open-loop gain, 4 MHz typical small-signal
bandwidth, 20 V/us typical slew, 0.3 mV J-grade typical offset, +/-4.5 V minimum
operating rails, documented asymmetric common-mode/output limits, high input
impedance, and bounded quiescent current. Offset-null pins stay physical and
explicitly unmodelled. Prove exact terminals, unpowered/high-Z behavior, finite
gain, follower offset, common-mode/output limits, slew and bandwidth, with
independent gain/slew/common-mode caller-consequence mutations. Excludes the
external AD712 macro-model named by LTspice, generic op-amp behavior, solver,
other named devices, face/art, importer/exporter, corpus, workflow, package pin,
CUI, Parts, Lite, noise/drift/bias-current curves, and package parasitics. The
physical N-8 and package-neutral five-terminal channel are distinct; the card
retains 400 V/mV gain, 4 MHz bandwidth, 20 V/us slew, 3 TOhm differential
input impedance, 0.3 mV J-grade offset, nine-volt minimum span, asymmetric
common-mode/output limits and a 3.4 mA budget. Focused AD711 plus unchanged
precision/generic/current coverage passes 59/59. Independently halving gain,
raising slew tenfold, or admitting the invalid negative common-mode witness
makes its named caller consequence red. Exact hosted CI and Harris qualification
remain the landing gates.
2026-09-27 LTspice UniversalOpamp2 deterministic Level-2 model — DONE candidate, Codex
`/root`. Isolated worktree `/tmp/wt-bwcx-universal-opamp2-board`, branch
`lane/ltspice-universal-opamp2-v3`, exact replay base
`73eae5171ea59f28cc17a50bb71108f1946a32a0`. Owns this row,
`src/devices/analog-amps.js`, and one focused UniversalOpamp2 test. Add a
package-neutral five-terminal, per-instance parameter-driven model for the
official deterministic Level-2 contract: finite open-loop gain and dominant
pole/GBW, slew, symmetric rail headroom, output current limit, input offset,
and differential input resistance. Preserve every existing named op-amp card
byte-for-behaviour when the new resolver is absent. Noise density/corner
parameters, extra poles/phase margin, package identity, a physical face,
transistor/macromodel equivalence, solver/parser/import/export, CUI/Parts/Lite,
workflow, corpus, and unrelated device work are outside this upstream slice.
The official five-terminal defaults and every normalized deterministic
parameter are now per-instance: 1 MV/V gain, 10 MHz GBW, 10 V/us slew,
25 mA source/sink limit, zero rail headroom/offset, and the symbol's effective
1 GOhm differential input resistance (four `2*Rin` rail-return legs around its
authored `Rin=500Meg`). Authored gain, offset, impedance, rail, current, bandwidth
and slew each drive the circuit rather than metadata. The single-amplifier
controller resolves a dynamic card only for this identity; all 114 focused
Universal/named/generic analog-amplifier checks pass, including every existing
named card unchanged. Noise densities/corners remain an explicit downstream
refusal until the engine and scope have a calibrated noise-analysis path.
Isolated default-gain decade, authored GBW decade, authored current-limit
doubling, grounded-load slew decade, and the historical ground-referenced
current-limit inference each red a named numerical consequence independently.
The last mutation is exercised against a 10-ohm load referred to 2 V, proving
the limiter does not silently assume that every load returns to ground.
Exact-head CI and Harris qualification are the landing gate.

2026-10-01 DONE (qualified, awaiting exact-head CI/landing) — Astra/Sol native
CPU3 cold entry on the actual AT board. Two Sol agents owned the new native
shim/transform/preparer and host/protocol/comparator/runner; the first later
owned actual report mutation tests. Root audited, built serially, reproduced
and checked all external artifacts. Qualification source c49d5731 binds 58
inputs; the native hardware-reset source is unchanged. Four budgets pass 49
instructions/49 N/49 Q/298 board clocks, with 958 ordered logical native events,
5 data-read/15 attempted-write/7 E9 bytes, two verified ROM page fills, zero
fallbacks and no JS CPU steps. Eleven API contracts, 12 native abort guards and
16 transport abort cases pass; 79 focused tests pass with zero skips. Final/root
captures differ only in log-directory provenance and agree in complete
native/board/RPC/rejection semantics. A failed first compilation was retained;
the corrected native candidate was freshly prepared and built as r2. Receipts/limits: docs/I80386-NATIVE-COLD-RESET-ACTUAL-BOARD.md. The initial
actual dbc63803 report is retained separately for 40 mandatory baseline/mutation
tests. Archived source hashes remain immutable as this WIP evolves. Scope
excludes analog/FPGA/schematics and licensed media. Architectural reset parity,
RAM execution/self-modification/A20 transitions, actual-board REP/PF/PIT,
production CLI/GUI/WASM native backend, broader guest enhanced/full AT/10×/RTx remain
unfinished. Next owned item is a free executable-RAM/A20/cache-coherence gate.

### 2026-10-01: 386 actual-board executable-RAM baseline

Astra coordinated two Sol agents after PR189 landed at `19df0798b556c65af154137b50e35e863bf3d683` with every enabled check green. The new JS-only oracle/guest is qualified at measured source `a36c3687ebba1bfe541e7d33dfa63fbba399c5b2`: 75 successful instructions, 454 functional clocks, eight RAM entries, actual 8042 A20 OFF/ON, and both live aliases before the aliased operand write. All 34 focused checks pass. Root's separate actual capture is byte-identical; independent assembly/backing/A20 byte replay and all 41 historical inputs pass. Public notes and receipts are in `docs/I80386-JS-RAM-COHERENCE-ORACLE.md`. Initial invalid segment-offset pilot and the seven-entry draft remain retained diagnostic/history artifacts. A separate native adapter is WIP, awaiting fresh build, four-budget source-bound captures and independent reproduction. No RTx or broader guest qualification is claimed.

### 2026-10-01: native actual-board RAM, SMC and A20 checkpoint

Astra coordinated two Sol agents: new native ABI/cache/host/checker and mandatory actual-capture mutation tests. Measured source `93020e30a16fe6327ab5edc99a55c7688d897bae` authenticates 58 inputs. Four native budgets and a separate fresh reproduction pass 75 instructions/454 functional board clocks, with actual board-owned bus/chip state, both live A20 aliases updated, and explicit committed instruction-cache/TLB/prefetch flushes. Report baseline plus 78 semantic mutations pass; host 5 and census 12 pass. Eleven API probes, sixteen native guards and twenty transport rejections pass. Root independently audits each capture's 201 artifacts, historical source, raw clocks/order, physical backing/cache generations, CPU and whole-board checkpoints. Full JS/native byte order is false: exactly eight far CALL CS/IP word-order differences remain captured and narrowly checked. Reset parity remains false. Failed call-order and cumulative-SLICE drafts are retained unqualified. Public qualification and receipts: `docs/I80386-NATIVE-RAM-COHERENCE-ACTUAL-BOARD.md`. Next: actual-board REP/two-PF/PIT, then production backend and paired speed measurement. No new RTx/full AT/broader guest/broader game claim.

### 2026-10-01: compact actual-board protected REP/PF/PIT JavaScript baseline

Astra coordinated one Sol coding agent and one independent source/capture auditor. Qualified measured source `7891a5c1f9ca242a86a6fcd39a61b5bc29e8d247` authenticates 41 inputs. New free linked ROM starts at FFFFFFF0, guest-creates sparse tables and writable GDT, executes protected16/data32/address16 REP across a page boundary, recovers two PFs with no failed-work charge, handles zero/final REP, and services actual cascaded PIC IRQ0 after STI successor. 135 successful quanta/137 attempts/814 functional clocks. Actual PIT edge at Q72/cycle436/CX3/DI4ffc before second REP fetch; PF Q73/Q90 and IRQ Q108. All48 focused tests pass without skips. Fresh root capture is byte-identical; independent linked-ROM, historical-source, backing, delivery-frame, REP progress and rational mode0 PIT audits pass. Notes/receipts: `docs/I80386-JS-REP-PF-PIT-ORACLE.md`. Failed link/timer/RF drafts remain retained diagnostics. Native integration remains unfinished and must add REP-element and no-Q delivery cache commits without discarding pagewalk effects. No native guest qualification, strict-reset/raw-CR0 parity, broader guest/broader game/full AT or performance claim.

### 2026-10-01: native actual-board protected REP/two-PF/PIT checkpoint

Astra coordinated two Sol agents and independently reproduced the source-frozen gate at `cb5c818dd393c03ac562a65b0951f55aef804371`: 61 committed inputs, four budgets, 135 successful work quanta/137 attempts/814 functional clocks, two recovered page faults and actual PIC IRQ20 after the STI successor. All 54 mandatory actual-report tests and five host tests pass without skips; 19 native guards, 18 transport rejections and 11 API probes pass. Root authenticates 206 external files per capture, source inventory, physical backing/generations/ROM/RPC, and exact native/host/RPC semantics; a separate raw audit verifies frames/RF/REP/SLICE chronology. BWS11 streams match exactly; complete JSON differs in retained path artifacts. ROM-only/fixed-A20 scope and raw reset/frame/read/pagewalk differences remain explicit. Notes and public receipts: `docs/I80386-NATIVE-REP-PF-PIT-ACTUAL-BOARD.md`. Next combine this protected fixture with executable RAM/SMC/A20, then production backend and paired performance measurements. No full AT/broader guest/broader game/RTx claim.

### 2026-10-01: combined protected paging/RAM/SMC/A20 JavaScript baseline

Astra coordinated one Sol coder and one independent auditor. Qualified source `15f010c92b5227622b76da815bd47000e28a988c` authenticates41 inputs. Free cold-reset ROM creates two RAM code pages/descriptors/PTEs, enters protected16 code, preserves partial/zero/final REP plus two faults and actual PIT/STI-successor IRQ, and executes eight protected CALL/MOV/RETF entries across SMC and actual8042 A20 OFF/ON. 192Q/194attempts/1156functional clocks; all37 focused tests pass without skips. Fresh root pair byte-identical; independent linked-ROM/backing/frame/cache/translation/PIT audits pass. Explicit fastA20 profile true with latch0/no92PIO; 36 actual invalidations are source-owned behavior, not architecture/nativeTLB parity. Defaultfalse and uncommitted pilots remain diagnostics. Notes and receipts: `docs/I80386-JS-COMBINED-PAGING-RAM-ORACLE.md`. Next combined native gate; no performance/full AT/broader guest/broader game claim.

### 2026-10-01: combined native paging/RAM/REP actual-board checkpoint

Measured source `809c3fba86a81501a08b0d1e81d4e1d23e241d41` authenticates63 inputs. All four budgets and a fresh root repeat pass192 successfulQ/194N/1156functional clocks, eight RAM witnesses, two page faults, five successfulREP elements and actualPIT/PIC delivery. All62 actual-report tests (61 specific coherent corruption cases) and eight host tests pass with zero skips; 24 native guards, 22 transport rejections and 11 API witnesses pass with actual failure phases checked. Root authenticates251 artifacts and whole backing per capture; independent raw checks4705 each verify aliases, pagewalk/A-D and exact budget-one resume cuts. Raw native streams, allCPU/chips/bus/RPC match between captures; completeJSON retains differing paths. Prior six inventories300 inputs remain unchanged. [Notes and receipts](docs/I80386-NATIVE-COMBINED-PAGING-RAM-ACTUAL-BOARD.md) disclose reset/ordered-bus/cache-policy differences and retained unqualified diagnostics. Next direct callbacks/optional capture for the same bounded guest, then measured speed and broader backend qualification. No fullAT/broader guest/broader game/RTx claim.

2026-10-11 guest rollback snapshot cohort seam — CLAIM, Codex independent PF auditor.
Branch lane/386-guest-snapshot-cohort-seam-20261011, exact source base
3a0e595c7b813a753fd79c436bfafe2c20cea690. Own this ledger row and only new
scripts/xv6-js-rollback-direct-v8-guest-site-cohort/{cohort.mjs,README.md}
and test/xv6-guest-snapshot-cohort.test.mjs. Instance-only transparent first64
rollback-root capture seam, private once-only extraction, closed primitive
status and refusal/cleanup controls. Source unit only: UNCONNECTED and unrun.
No CPU, board, probe, addon, runner, workflow, media, pin or default change.
Outer exact-source/live-instance authority and four connected guest cases,
ancestry/sample-ID/weak lifetime, semantics and resources remain future gates.
Preserve failed originals and the separately audited finite nursery fixture.


### 386 guest-site controller source preparation — 2026-10-11

Claimed: `scripts/xv6-js-rollback-direct-v8-guest-site-controller/{controller.mjs,README.md}` and `test/xv6-guest-site-controller.test.mjs` on `lane/386-guest-site-controller-source-20261011`. Prepare synthetic lifecycle ports and controls for a private 64-root handoff; no caller reports establish live CPU/source/reset authority. Held sources remain unchanged. PR501 hosted source controls, full source-owned adapter admission, guest outcome parity and separate reader/launch gates remain prerequisites. No CPU/guest/Node execution, native loading, resource adoption, performance or default claim.


### 386 guest-site runtime helper source preparation — 2026-10-11

Claimed `scripts/xv6-js-rollback-direct-v8-guest-site-runtime/{runtime-ports.mjs,README.md}` and `test/xv6-guest-site-runtime.test.mjs` on `lane/386-guest-site-runtime-source-20261011`. Prepare a source-owned Node event-loop turn and fixed bounded pressure helpers; authored synthetic tests locally unrun. No caller ports or reports establish runtime/GC/source identity. Held sources and PR504 controller remain unchanged. Full runtime/driver admission, guest parity, sample predicates and launch qualification remain future gates; no local Node/CPU/guest/native/compiler execution or performance claim.


### 386 compile tool boundary source preparation — 2026-10-11

Claimed: `scripts/i80386-cwsdpmi-compile-tool-boundary/{compile.py,boundary-owner.py,boundary-owner-control.py,README.md}` on `lane/386-compile-tool-boundary-source-20261011`. Derive the held compiler helper and fixed-role receipts in a new namespace; prepare phase ownership and injected controls only. Held sources remain unchanged. PR502 hosted source controls, independent reader/input closure and a separate reviewed launch gate remain prerequisites; no compiler or guest execution, default or consumer adoption is claimed.


### 386 compile root routes source preparation — 2026-10-11

Claimed `scripts/i80386-cwsdpmi-compile-root-routes/{root-routes.py,root-routes-control.py,README.md}` on `lane/386-compile-root-routes-source-20261011`. Standalone bounded descriptor route observations for fixed tool/evidence roots and ancestor identity separation; manufactured filesystem controls only. PR503 compiler disable and held sources remain unchanged. Route observations cannot authenticate source-owned workspace creation or continuous identity; no compiler, guest, runtime, defaults or launch qualification.


### 386 evidence descriptor writer preparation — 2026-10-11

Claimed `scripts/i80386-cwsdpmi-evidence-descriptor-writer/{evidence-owner.py,evidence-owner-control.py,README.md}` on `lane/386-evidence-descriptor-writer-source-20261011`. A version-bound private composition with retained root-route descriptors prepares fixed exclusive diagnostic writes and bounded failure controls. No caller descriptor or output path admission; source-owned workspace creation and full tool/input identity remain external. Held sources and the unconditional production compiler disable remain unchanged; no compiler, guest or runtime qualification.


### 386 workspace creator source preparation — 2026-10-11

Claimed `scripts/i80386-cwsdpmi-workspace-creator/{workspace.py,workspace-control.py,README.md}` on `lane/386-workspace-creator-source-20261011`. Standalone bounded parent-route observations and one source-created session with fixed tool/evidence siblings; manufactured filesystem controls only. Preserve partial creation and uncertain cleanup, without public descriptors or caller-selected names. Parent trust, source admission, later private writer handoff and production compiler qualification remain external; held helpers and compiler disable unchanged.


### 386 workspace unit hosted controls — 2026-10-11

Claimed `scripts/i80386-workspace-source-controls/{admit.py,README.md}` and `.github/workflows/i80386-workspace-source-controls.yml` on `lane/386-workspace-source-controls-20261011`. Exact-source admission and one automatic PR-only hosted control job for the frozen phase, route, writer and creator units. Manufactured Python controls only; preserve original reports and failures. No compiler/client, guest, runtime, workspace-parent authority, private media or production enable. Existing unit sources remain unchanged.


### 386 retained workspace evidence composition — 2026-10-12

Claimed `scripts/i80386-cwsdpmi-owned-workspace-evidence/{owner.py,owner-control.py,README.md}` on `lane/386-owned-workspace-evidence-20261012`. Exact-source private creator/route/writer composition with retained descriptors, seeded chains and once-only close ownership; manufactured filesystem controls only after the finite four-unit original gate. No public caller FD/path handoff, compiler enable or parent/source authority. Held helpers remain unchanged; partial failures and cleanup uncertainty must survive.


### 386 retained composition hosted controls — 2026-10-12

Claimed `scripts/i80386-owned-workspace-source-controls/{admit.py,README.md}` and `.github/workflows/i80386-owned-workspace-source-controls.yml` on `lane/386-owned-workspace-controls-20261012`. Exact-source admission and one automatic PR-only hosted manufactured control job for the frozen retained workspace/evidence composition and its creator/route/writer dependencies. Keep the earlier four-unit original frozen and all inherited executable bytes unchanged. No compiler, client, guest, runtime, authority, media, performance or production enable. Preserve the original complete or failed text report; do not dispatch duplicate diagnostics.


### 386 retained fixed-role tool observer — 2026-10-12

Claimed `scripts/i80386-cwsdpmi-retained-tool-observer/{observer.py,observer-control.py,README.md}` on `lane/386-retained-tool-observer-20261012`. Parent-only source-bound factory observes the nine fixed tool roles through the private retained workspace tool descriptor and writes bounded internally issued complete or partial receipts. No root pathname reopening, caller descriptor/pin/receipt/provision callback, tool execution or compiler enable. Manufactured filesystem controls only; reserve per-role and aggregate byte budgets before content reads, preserve original failures and uncertain cleanup, distinguish ordinary diagnostic refusal from reentry cleanup-only, and retain all authority/guest/performance refusals. Existing units and original hosted receipts remain unchanged.

### Retained tool observer hosted source controls — 2026-10-12

Claimed: `scripts/i80386-retained-tool-source-controls/{admit.py,README.md}`
and `.github/workflows/i80386-retained-tool-source-controls.yml`. Prepare
exact-source, own-repository PR-only manufactured controls for the retained
nine-role observer. Fixed dependencies and the disabled compiler remain
unchanged. No actual tools, compiler, CPU, guest or performance execution;
original hosted evidence and independent audit are required before credit.

### Retained selected-role archive materialization — 2026-10-12

Claimed: `scripts/i80386-cwsdpmi-retained-tool-materializer/`
`{materialize.py,materialize-control.py,README.md}`. Privately compose the
pinned observer; authenticate four fixed immutable archive byte inputs before
bounded inventory parsing and exclusive retained-root writes. Materialize only
the nine fixed roles with archive/source provenance joins. Synthetic controls
are preparation only: full toolchain, implicit inputs, actual archive layout,
compiler launch and guest/performance qualification remain separate gates.
Held sources, production compiler disable, defaults and consumer pins stay fixed.

### Hosted selected-role materializer controls — 2026-10-12

Claimed: `scripts/i80386-retained-materializer-source-controls/{admit.py,README.md}`
and `.github/workflows/i80386-retained-materializer-source-controls.yml`.
Freeze eighteen dependency/observer/materializer source roles and the three
profile roles; run only the 31 manufactured controls in a bounded own-PR
exact-head attempt-one job. Preserve original artifacts for independent audit.
No actual archives, tools, compiler, guest, defaults or consumer pin changes.

### Fixed metadata-alias materialization revision — 2026-10-12

Claimed: `scripts/i80386-cwsdpmi-fixed-alias-materializer/`
`{materialize.py,materialize-control.py,README.md}`. Privately load the frozen
selected-role materializer and admit only the thirteen reported tool-archive
hard-link metadata aliases against eleven already observed ordinary targets
with fixed extents/hashes. Create no links or alias outputs; retain the nine
selected single-link outputs. Preserve all archive/input/lifecycle bounds and
source provenance. Actual raw header compatibility, full toolchain provisioning,
compiler, guest and performance results remain unqualified.

### Hosted fixed-alias materializer controls — 2026-10-12

Claimed: `scripts/i80386-fixed-alias-source-controls/{admit.py,README.md}`
and `.github/workflows/i80386-fixed-alias-source-controls.yml`.
Freeze twenty-one dependency/materializer source roles and three profile roles;
run only the 42 manufactured fixed-alias controls in a bounded own-PR exact-head
attempt-one job. Preserve the original for independent audit. Actual archives,
complete toolchain, compiler, guest and performance qualification remain separate;
held profiles, production compiler disable, defaults and consumer pins stay fixed.

### Fixed-archive materialization runner preparation — 2026-10-12

Claimed: `scripts/i80386-cwsdpmi-fixed-archive-materialization/`
`{run.py,run-control.py,README.md}`. Privately compose the fixed-alias owner;
admit four pinned immutable archive inputs, run materialization once, retain
bounded raw before/failure-final observations and close status. Manufactured
controls prepare actual hosted archive qualification; no acquisition, executable
launch, full namespace census, final mode proof, compiler or guest authority.
Held source, compiler disable, defaults and consumer pins stay unchanged.

### Hosted materialization-runner controls — 2026-10-12

Claimed: `scripts/i80386-materialization-runner-source-controls/{admit.py,README.md}`
and `.github/workflows/i80386-materialization-runner-source-controls.yml`.
Freeze twenty-five inherited unit/compiler-source roles plus three profile roles;
run only the 22 manufactured runner controls in a bounded own-PR exact-head
attempt-one job. Compiler source is admitted but never executed. Preserve the
sole original for independent audit; actual acquisition/materialization remains
a separate profile. Held source, defaults and consumer pins remain unchanged.

### Fixed public archive acquisition adapter — 2026-10-12

Claimed: `scripts/i80386-fixed-archive-acquisition/`
`{acquire.py,acquire-control.py,README.md}`. Fetch only the four fixed public
archive URLs under per-input and aggregate byte/time bounds, authenticate their
exact extents/hashes and pass immutable bytes once to the pinned materialization
runner. Preserve bounded original refusal/cleanup evidence. Manufactured controls
prepare hosted acquisition; no local real archive, tool/compiler/guest launch,
namespace/mode witness, default or consumer pin change.

### Hosted actual four-archive materialization — 2026-10-12

Claimed: `scripts/i80386-fixed-archive-materialization-hosted/`
`{admit.py,execute.py,README.md}` and
`.github/workflows/i80386-fixed-archive-materialization.yml`.
Freeze twenty-eight inherited source roles plus four profile roles. Automatic
own-PR manufactured controls prepare a separately labeled one-shot actual job;
actual acquisition remains unarmed until exact-source checks, frozen reader and
external launch reservation pass. Retain bounded text evidence only. No tool,
compiler or guest invocation, namespace/mode census, default or consumer pin change.


### Actual archive refusal diagnostics — 2026-10-12

Claimed: `scripts/i80386-cwsdpmi-archive-refusal-diagnostic/` and bounded
propagation in `scripts/i80386-cwsdpmi-fixed-archive-materialization/`,
`scripts/i80386-fixed-archive-acquisition/`,
`scripts/i80386-fixed-archive-materialization-hosted/` and its workflow.
Preserve failed original run38253971654. Identify the exact first refused rule
using bounded fixed reason, header ordinal/offset/type and magic class; no member
names, raw headers or bodies. Retain parser acceptance, four input pins, alias
inventory, compiler refusal, defaults and consumer pins. No retry or relabel of
the failed head; any future actual attempt needs separate source qualification.

### Bounded GNU long-name materialization — 2026-10-12

Claimed: new `scripts/i80386-cwsdpmi-gnu-longname-materializer/` and scoped
runner/acquisition/hosted propagation plus its existing workflow. Actual
run38276900168 reported GNU type L at header102/decoded offset5634048; preserve
that failed original and never retry its head. Add bounded one-shot GNU long-name
metadata for the immediately following ordinary member, retaining path policy,
checksums, budgets, authenticated input pins, selected hashes and thirteen fixed
hard-link mappings. Do not admit GNU K, PAX, symbolic links or general extraction.
Hold prior modules unchanged and retain disabled compiler/defaults/consumer pins.
Manufactured positive/adversarial controls and independent review precede any
separately qualified actual materialization.

2026-10-12 bounded full-tree packet source preparation — CLAIM, Codex x86.
Branch lane/386-full-tree-packet-source-20261012, exact base
d16f0dd4fd84a210d59a2a55c87c235ef40c2af2. Owns this row,
scripts/i80386-full-tree-actual-packet/ and
.github/workflows/i80386-full-tree-actual-packet.yml only. Prepare a bounded,
one-shot text packet writer and manufactured controls, with declared stage-specific
partial role sets, immutable admitted payloads, exclusive outputs and first-failure
retention. Event/source/report/status/log consistency cannot authenticate an
actual job, admit the future complete source graph, or qualify a compiler/guest.
No actual acquisitions, provisioning, runtime execution, performance measurement,
consumer pins or unrelated lane changes. Independent source review and bounded
synthetic hosted checks precede integration; actual executor/resource/source/job
admission remains separate and disabled.


### 2026-10-12: selected notice source composition preparation

Status: CLAIMED, source-only manufactured controls; no actual input or compiler profile.
Ownership: Astra coordination, one Sol coder and one independent Sol reviewer.
Branch: `lane/386-full-tree-notice-connection-20261012`, stacked on the focused
authenticated TAR bridge branch. Owned paths: `scripts/i80386-djgpp-notice-extractor/`,
`scripts/i80386-full-tree-notice-connection/` and the dedicated notice controls
workflow. Existing writer, TAR bridge, CPU, guest fixtures and consumer pins are
outside this edit. Acceptance: exact fixed six-input admission before delegates,
strict bounded whole ZIP validation, internally shaped three-plus-two notices,
reentry refusal propagated to active delegates, preserved first errors and copied
primitive diagnostics. Report manufactured controls and hosted checks separately;
actual archive compatibility, source/input/filesystem leases, full notice coverage,
compiler, applications and RTx remain unqualified. No restricted media is involved.

## Unarmed supervisor source controls — 2026-10-13

Owned branch `lane/386-unarmed-supervisor-source-20261013`: only
`scripts/i80386-unarmed-supervisor/`, its dedicated synthetic workflow, this
registry entry and the coordinated `docs/X86-NEXT-LANES.md` checkpoint.
Acceptance: fifteen offline supervisor and twenty-one manufactured admission
controls, fixed bootstrap bindings, preserved raw refusals and source observations.
No actual acquisition, compiler, guest, consumer pin or operational seal changes.

2026-10-13 unarmed supervisor independent lifecycle reader — CLAIM, Codex x86.
Branch lane/386-unarmed-supervisor-reader-20261013, exact parent
ca6825b1190b6969a165902e2f09fa7bd05dae3a. Owns this row,
scripts/i80386-unarmed-supervisor/{reader.py,reader-controls.py,
inherited-roles.json,integration-controls.py}, namespace README.md and the
dedicated synthetic workflow steps and root-coordinated docs/X86-NEXT-LANES.md
checkpoint only. Project the separately reviewed
independent reader without producer imports; manufacture portable JSON refusal
controls and two bounded tiny-repository whole-path cases. Keep raw logs distinct
from fact packets and complete source observations distinct from inherited
projections. External seals and all acquisition/source/lease/compiler/guest
qualifications remain unset or false. No parent producer change, archive/network
input, product execution, dependency adoption or actual launch. Source review
precedes publication; root coordinates parent merges and checkpoint docs.

## Supervisor outer boundary synthetic controls — 2026-10-13

Owned branch `lane/386-supervisor-outer-boundary-20261013`: only
`scripts/i80386-supervisor-outer-boundary/`, its dedicated PR synthetic workflow
and this registry entry. Acceptance: fixed Linux PID-namespace startup, detached
session and bounded partial-output containment controls; local pure mocks only,
privileged namespace observations on hosted Linux only after source review.
No archive acquisition, compiler, guest, application integration or operational seal.

## Full-tree provisioning launcher transport — 2026-10-13

Owned branch `lane/386-provisioning-launcher-20261013`: new
`scripts/i80386-full-tree-provisioning-launcher/` namespace, dedicated pure
transport-control workflow and this registry entry. First slice ports the fixed
six-input bounded transport with exact order, redirects/status/extent/hash and
primary-preserving close behavior; manufactured inputs only in controls. No
caller URLs, pins, factories or command execution. Production remains disabled.
Root owns admission/resource/official-run integration; existing reviewed source,
reader, containment, archive and compiler profiles remain unchanged. No actual
network acquisition, namespace replay, compilation, guest or performance claim.


## Provisioning source-admission connection — 2026-10-13

Owned branch `lane/386-provisioning-admission-connect-20261013`: new controller,
controller controls and CONTROLLER.md within the provisioning-launcher namespace,
a dedicated synthetic workflow and this entry. Reuse the held source Gate/Git
adapter and fixed six-input transport; authenticate a complete explicit source
graph before source-owned wiring, observe before/after, preserve failures and
cleanup, and connect the fixed coordinator only after all inputs authenticate.
External approval remains unset; local fixtures use tiny manufactured source and
HTTP bodies only. No actual acquisition, namespace replay, compiler or guest.
Held source/transport/reader/containment algorithms remain unchanged. Parent
transport source qualification and independently reviewed actual resources,
envelope, original reader and official one-run guard remain separate gates.

## Provisioning PID1 resource preparation — 2026-10-13

Owned branch `lane/386-provisioning-pid1-limits-20261013`: new
`scripts/i80386-provisioning-pid1/` namespace, dedicated pure-control workflow and
this registry entry. Install and observe a literal process resource policy in
owned Linux PID1 before product-component bootstrap. Local controls mock all
PID, privilege and resource operations; no real limits or namespaces are changed.
Actual entry remains unsealed and refuses; controller/bootstrap, containment,
official envelope/reader and single-run approval remain separate integration.
No caller policy, delegate or programme API; held profiles stay unchanged.
No archive acquisition, toolchain execution, compiler, guest or RTx result.

## Fixed contained provisioning entry preparation — 2026-10-13

Owned branch `lane/386-provisioning-contained-entry-20261013`: new
`scripts/i80386-provisioning-contained/` namespace, dedicated pure-control
workflow and this entry. Compose exact held resource and controller sources;
install/read back process limits before product bootstrap, hand off owned
namespace/PID1 handles and bounded resource facts, wait for observer ACK, then
load the fixed controller. All local process/resource/socket operations are
mocked; actual entry remains unsealed. Pending parent PR540/541 qualification,
external observer/approval/envelope/reader/one-run integration remain separate.
No arbitrary programme/policy/factory API, actual namespaces, acquisition,
compiler, guest or performance claim; held profiles remain unchanged.


## Resource-handshake observer admission — 2026-10-13

Owned branch `lane/386-provisioning-observer-admission-20261013`: new
`scripts/i80386-provisioning-observer/` namespace, dedicated pure-control workflow
and this entry. Independently decode the fixed resource packet, reuse held typed
namespace/PID1 credential admission, and read back literal process limits before
ACK. Retain owned handles and conservative failure facts. All local kernel/FD/
socket/resource operations are mocked; no real limits, namespaces or signals.
Actual entry and channel remain unconnected. Pending parent source qualification,
full observer lifetime/timeout/output, independent official envelope/reader and
externally reviewed single-run approval remain separate. No caller policy,
factory or programme API and no acquisition/compiler/guest/RTx claim.


## Provisioning observer lifetime preparation — 2026-10-13

Owned branch `lane/386-provisioning-observer-lifetime-20261013`: new
`scripts/i80386-provisioning-observer-lifetime/` namespace, dedicated pure-control
workflow and this entry. Reuse exact held admission and namespace helpers; retain
original bounded stdout/stderr prefixes, observe cooperative startup/execution
deadlines, terminal admitted PID1, owned launcher reaping and two complete empty
censuses. Borrow admission handles with one close owner. Failure cleanup may
signal only the admitted held PID1 handle; preserve first errors and uncertain
output, termination and closure. All local kernel, process, descriptor, socket
and time operations are mocked. Actual entry and private launch/channel route
stay unconnected; no caller command, FD, factory or policy API. These finite
controls establish no hard timeout, continuous ownership lease, official source
or host authority, actual provisioning, compiler, guest or performance result.
Complete source graph, actual envelope/independent reader, external approval and
official one-run admission remain separate gates. Parent PR544 must qualify.


## Fixed enclosing launch preparation — 2026-10-13

Owned branch `lane/386-provisioning-enclosing-supervisor-20261013`: new
`scripts/i80386-provisioning-enclosing-supervisor/` namespace, dedicated mocked
control workflow and this entry. Prepare the literal contained/external timeout
command graph and single-owner socket/pipe handoff to held lifetime source.
The child bootstrap is explicitly unarmed and refuses; actual entry and private
creation/launch route remain unconnected. Capture owned returned resources before
post-hook checks, preserve partial failure and close uncertainty, and never infer
pre-admission PID/process-group cancellation authority. No caller command, FD,
factory, policy or arming API. All local process, socket, pipe and descriptor
operations are mocked. These controls qualify no installed tools, privilege
transition, external hard timeout, complete source graph, actual provisioning,
compiler, guest or speed. Approved bootstrap/graph, independent original envelope
reader and official one-run joins remain separate gates. Parent PR545 must qualify.


## Independent provisioning observation envelope — 2026-10-13

Owned branch `lane/386-provisioning-observation-envelope-20261013`: new
`scripts/i80386-provisioning-observation-envelope/` namespace, dedicated pure
byte-control workflow and this row. Define a separately versioned closed staged
envelope for full reported source positions, literal resource/admission facts,
lifetime failures and byte-exact bounded stdout/stderr prefixes. Independently
read original fixed-role bytes without producer imports, source execution, Git,
network, downloads or guest replay. Reject missing-after promotion, unknown
cleanup, authority from historical consumed handles, and raw-prefix/count/EOF
contradictions. Small assembler and reader do not validate through each other.
Controls use manufactured stored ZIPs only; keep framing, role/cap/hash/CRC and
typed stage joins closed. Valid partial diagnostics and reported completion
consistency never grant source ownership, approval, official host/namespace,
actual acquisition, compiler, guest, hard-deadline or performance authority.
Held parent source/schema bytes remain unchanged; actual graph/approval/official
one-run integration remains separate. Root owns documentation and actual gates.

## Operational provisioning integration — CLAIM, 2026-10-13

Branch `lane/386-provisioning-operational-profile-20261013`, Codex x86.
Own `scripts/i80386-provisioning-operational-profile/`, its dedicated workflow,
`docs/X86-PROVISIONING-OPERATIONAL.md` and this row. The merged claim authorizes connected smoke source preparation;
actual provisioning remains separately gated. Follow the
[connected integration contract](docs/X86-PROVISIONING-OPERATIONAL.md): complete
approved source graph, privileged enclosing bootstrap, validated child context,
real contained entry/limits/ACK/controller/lifetime, and bounded original
controller/coordinator report collection. Retain the observation packet contract
and parent default refusals. No alternate test predicate in an operational route,
synthetic authority, compiler activation or guest/performance claim. Hosted
affected-path qualification and independent original-report audit precede the
separately consumed actual provisioning attempt. Other CPU, UI, FPGA, schematic
and target lanes remain outside this claim.


## Sixteen-bit effective-address allocation — 2026-10-13

Owned branch `lane/386-decodeea16-allocation-20261013`: only the sixteen-bit
memory address branch of `src/experimental/i80386.js`, new
`test/i80386-decodeea16-allocation.test.mjs`,
[acceptance guide](docs/I80386-DECODEEA16-ALLOCATION.md) and this entry.
Propose scalar ModRM base/segment selection to remove temporary arrays while
preserving fetch order, displacement wrapping, overrides and fault rollback.
Keep register/thirty-two-bit addressing, snapshots, caches, bus semantics,
other backends and consumer pins unchanged. Freely authored correctness tests
and unchanged-workload alternating paired measurements are mandatory; no
measured gain means no performance-only adoption. This is a documentation-only
claim: implementation waits for its merge and refreshed ownership review.
## Operational post-execution artifact handoff — 2026-10-13

Owned branch `lane/386-provisioning-operational-handoff-20261013` adds only the
fixed artifact-read helper and mocked controls in
`scripts/i80386-provisioning-operational-profile/`, its graph/workflow and
associated guide/registry text. Preserve root ownership and held producer
source throughout execution. After a known returned observer with no outer
capture/cleanup uncertainty, validate fixed names, bounded ordinary content,
root ownership and retained identity; file mode 0444 precedes directory mode
0555. No recursive walk, chown, deletion, source gate relaxation or caller path
delegation. Retain the failed upload and require a new exact reviewed head and
initial PR-opened smoke. Artifact read access grants no provisioning, compiler,
guest, continuous lease or official-authentication qualification.


## Historical 80386 source contexts — 2026-10-13

Owned branch `lane/386-historical-context-helper-20261013`: the ten test
harnesses listed in [the task guide](docs/I80386-HISTORICAL-SOURCE-CONTEXTS.md),
a reviewed fixed helper/manifest namespace `scripts/i80386-historical-source-contexts/`,
limited historical/current execution wiring in `.github/workflows/x86-xv6.yml`,
this guide and this registry entry. Isolate four historical report fixtures,
five fixed-oracle groups and the compiled PIC111 context using exact admitted
public Git transitive sources. Preserve held CPU/CR0/native pins and raw reports;
no skips, blind pin updates or current-CPU credit from historical execution.
Current CPU regressions and actual hosted xv6 qualification remain separate.
Production loaders/validators and CPU source are not owned for changes here;
review any required scope extension before code. The claim and source design are reviewed. The first fixed metadata/context
helper retains mocked controls; the separate materializer and owner/Node bridge
connect the ten current harnesses. Hosted run 38524496473 passed all 288 historical cases and the separately run current/xv6 gates. This finite modern-runtime result does not certify the original historical runtime or measured performance.

### Historical fixed materializer adapter — 2026-10-13

- Branch: `lane/386-historical-materializer-20261013`.
- Owned paths: the fixed helper/owner/bridge and control namespace `scripts/i80386-historical-source-contexts/`, the ten current harnesses in the task guide, limited historical/current wiring in `.github/workflows/x86-xv6.yml`, this registry entry and `docs/I80386-HISTORICAL-SOURCE-CONTEXTS.md`.
- Scope: fixed provider and original-object admission, owned detached sparse 186-file context, bounded Git transport, nofollow byte readback and owned cleanup. Existing consistency model and metadata remain unchanged.
- Validation: DONE within finite hosted scope. Controls retain 17 helper, 41 materializer, 6 owner and 7 bridge cases. Actual owner/materializer and ten historical groups passed in run 38524496473; separate current tests and three xv6 guest scenarios passed. No performance, original historical-runtime equivalence or complete CPU compatibility is claimed. Default model/import/actual stubs remain unsealed.

## Historical 80386 shared CI qualification — 2026-10-14

Extend the historical-context lane on `lane/386-historical-materializer-20261013`
to the existing historical x86 source-fetch and test-execution steps in
`.github/workflows/ci.yml`. The ten retained harnesses also run there, so this
provider must receive the exact compatible public commit before materialization.
Run those ten suites serially and preserve the entire remaining current-test
inventory with an explicit disjoint-union census. No assertion, fixture, pin,
threshold, optional skip, unrelated job or workflow trigger changes are owned.
The Node bridge and `.github/workflows/x86-xv6.yml` remain in the existing claim.
The shared CI scope extension is merged. Implementation is limited to the
exact compatible-commit fetch; the existing generic serial runner is unchanged. Current CPU and xv6 guest acceptance remain separate from historical
fixture execution.

## Ordinary code16 public paired measurement — 2026-10-14

The claim is merged. [Merged PR573](https://github.com/CrispStrobe/bw-board/pull/573)
implements the dedicated source and hosted measurement; its first original run
passes the scoped public gate. Ordinary CPU adoption is unchanged. Own only the new dedicated
`.github/workflows/i80386-code16-paired.yml`,
`scripts/i80386-code16-paired/{fixture.mjs,run.py,policy.py,controls.py,README.md}`,
`test/i80386-code16-paired-fixture.test.mjs`, this registry entry and the
[task contract](docs/X86-NEXT-LANES.md#ordinary-code16-public-paired-measurement).
Use a freely authored ordinary `I80386.step()` memory/bus workload covering all
24 sixteen-bit memory ModRM forms, displacement/wrap, DS/SS and overrides.
Freeze the complete workload/source/runtime/timing graph before execution,
including identical new fixture/runner/wrapper roles outside the 43 engine rows.
Disable every execution accelerator and require independently authored address,
segment, bus/fetch/work and final CPU/memory checks.
Preserve baseline `0d306c5c67e4843e24a05d54da72d21cd56119e4` and candidate
`fa296c62cf4fad8f25dc5d3e9ae532e0d94e1015`, their exact 43 selected source rows
and sole CPU-byte difference. No CPU, existing test fixture, CI/native workflow,
consumer pin or historical receipt changes are owned. Four ABAB warmups and
seven fixed measured pairs use whole-Node CPU and wall with semantic parity;
CPU median at least 1.03, all seven CPU wins and wall median no worse than 1.02
are mandatory. This separately named public measurement neither replaces the
original benchmark contract nor grants performance-only adoption, RTx or OS
compatibility. The actual result is limited to this authored public mix; see
the task contract for its original run and artifact.

## Ordinary code16 V8 profile diagnostic — 2026-10-14

The claim and [PR576](https://github.com/CrispStrobe/bw-board/pull/576) are merged.
Its first two-profile capture passed independent audits and all enabled CI.
Own only new
`.github/workflows/i80386-code16-profile.yml`,
`scripts/i80386-code16-profile/{profile.py,README.md}` and this registry/task
text. Coding belongs on `lane/386-code16-profile-20261014`. Existing CPU,
fixture, paired runner/policy, tests, workflows and pins remain unchanged.
See the [acceptance contract](docs/X86-NEXT-LANES.md#ordinary-code16-v8-profile-diagnostic).
The goal is one separately named hosted CPU profile per frozen A/B arm, with
original semantics, source/resource/cleanup evidence and bounded raw profiles.
Profiled timing and approximate sample weights cannot enter the seven paired
measurements, replace the original adoption gate or establish physical RTx.


## Guarded two-byte instruction-fetch specialization — 2026-10-14

Claim577 merged; [PR579](https://github.com/CrispStrobe/bw-board/pull/579) merged
at `c2f0936d` after all eight latest successors passed. Ordinary JS word-fetch
is adopted in board master; exact guest checks and both paired original audits
passed. The approximately 12.6% gain covers only the authored mix, not Lite GUI adoption.
Own only `_fetchN` in
`src/experimental/i80386.js`, new
`test/i80386-fetchn-specialization.test.mjs` and this registry/task text.
Coding branch: `lane/386-fetchn-specialization-20261014`. All other CPU methods,
existing tests, workloads, policies, workflows and pins remain outside scope.
The [contract](docs/X86-NEXT-LANES.md#guarded-two-byte-instruction-fetch-specialization)
binds a fresh ordinary master baseline, byte-observer/fault parity, affected
hosted guest checks and a separately scoped new unprofiled admission/gate.
The gain is limited to the authored public mix; it does not adopt PR557,
replace its original gate or establish combined-candidate performance.
Historical evidence remains unchanged; physical/whole-AT speed is unqualified.

## Guarded word-fetch public paired measurement — 2026-10-14

Claim581 merged at `f1b669b3`; [PR582](https://github.com/CrispStrobe/bw-board/pull/582)
merged at `3a1285f9` after all nine latest enabled checks passed.
Run38616216653 succeeded with both root and independent peer original-packet
audits passed; PR579 merged at `c2f0936d`, adopting ordinary JS word-fetch
in board master. Lite keeps its earlier pin; PR557 remains unchanged. Own only new `.github/workflows/i80386-fetchn-paired.yml`,
`scripts/i80386-fetchn-paired/{fixture.mjs,run.py,policy.py,controls.py,README.md}`,
`test/i80386-fetchn-paired-fixture.test.mjs` and this registry/task text.
Coding branch: `lane/386-fetchn-public-paired-20261014`. The
[contract](docs/X86-NEXT-LANES.md#guarded-word-fetch-public-paired-measurement)
compares the ordinary baseline with the isolated guarded-word-fetch candidate.
All existing CPU, fixtures, policies, source maps, workflows and pins remain
outside scope. New admission/schema names preserve the earlier experiment.
One hosted measurement follows exact source review and affected guest success;
a public macro result alone grants no CPU adoption or original-gate replacement.

## Ordinary-JS 386 AT platform profiling — 2026-10-15

DONE — [PR587](https://github.com/CrispStrobe/bw-board/pull/587) merged at
`819b297ed00f63c03cf49091109236159a151de2` after all nine latest enabled
checks passed. Sole capture 38676056750 passed root and independent original
audits; this is finite diagnostic acceptance, not a speed or OS claim. Sources: `.github/workflows/i80386-at-profile.yml`,
`scripts/i80386-at-profile/{fixture.mjs,profile.py,reader.py,README.md}`,
`test/i80386-at-profile-fixture.test.mjs`, this registry entry and the
[contract](docs/X86-NEXT-LANES.md#ordinary-js-386-at-platform-profiling).
Preserve ordinary constructor software-cache/fault defaults; no native/block
accelerator opt-in. One source/runtime-bound media-free core/AT diagnostic, independent
CPU/device/IRQ scope oracles, bounded originals and independent byte-only audit.
No CPU/device/clock/pin/old-workflow changes, new optimization or cost-share,
physical RTx, OS or consumer-adoption claim. Existing code16 profiles and
throughput captures remain complete and are not repeated.

## Ordinary-JS width-mask literal specialization — 2026-10-15

CLAIM — Codex x86, `lane/386-width-mask-specialization-20261015`;
implementation waits for merged claim. Own only `maskFor` in
`src/experimental/i80386.js`, new `test/i80386-width-mask-specialization.test.mjs`,
this entry and the [contract](docs/X86-NEXT-LANES.md#ordinary-js-width-mask-literal-specialization).
Investigate literal 8/16-bit masks while preserving 32-bit and every fallback
width exactly. No dispatch rewrite, decoder allocation, device/clock/backend,
workflow, pin or historical gate changes. Adoption requires independent
width/exception semantics, affected hosted full-CI/guest checks and a separately
scoped current-baseline unprofiled paired gate; no gain means no adoption.

## Ordinary-JS byte-register selection experiment — 2026-10-15

CLAIM — Codex x86; docs-only ownership preparation. Implementation waits for
this claim to merge and an independently reviewed all-eight-byte-register
workload/golden freeze plus current adopted-CPU profile support or a predeclared
representative ordinary-AT paired non-regression control. A byte-mix win alone
does not justify whole-AT adoption. Own only `_reg8` and `_setReg8` in
`src/experimental/i80386.js`, new
`test/i80386-byte-register-specialization.test.mjs`, and this matching
[contract](docs/X86-NEXT-LANES.md#ordinary-js-byte-register-selection-experiment).
Separately version measurement in new
`scripts/i80386-byte-register-paired/{fixture.mjs,run.py,policy.py,reader.py,controls.py,README.md}`,
new `test/i80386-byte-register-paired-fixture.test.mjs` and
`.github/workflows/i80386-byte-register-paired.yml`. No existing measurement,
other CPU method, device, scheduler, dependency pin or scalar-EA candidate is
owned here. Keep the candidate draft until regression, affected free-guest and
new paired gates pass; no speedup, cost share or adoption is established.

## Mixed-width ALU public paired measurement — 2026-10-15

CLAIM — Codex x86, `lane/386-width-mask-public-paired-20261015`;
implementation waits for this claim to merge. Own only new
`.github/workflows/i80386-width-mask-paired.yml`,
`scripts/i80386-width-mask-paired/{fixture.mjs,run.py,policy.py,reader.py,controls.py,README.md}`,
`test/i80386-width-mask-paired-fixture.test.mjs`, this entry and the
[contract](docs/X86-NEXT-LANES.md#mixed-width-alu-public-paired-measurement).
Compare ordinary baseline CPU2303 with isolated literal-mask CPU8f92 using a
new authored 24-instruction 8/16/32-bit ALU mix, independent goldens and original-
only audit. No old fixture/policy/map, CPU/device/clock, pin or workflow edits.
No actual until frozen source/reader review and affected exact-candidate hosted
correctness pass; no gain or incomplete evidence means no adoption of PR594.


## 386 debugger capture and capability correction — 2026-10-15

CLAIM — Codex x86, `lane/386-debugger-capture-20261015`; implementation waits
for this claim to merge. Own new `src/i80386-debug.js`, new
`test/i80386-debug-capture.test.mjs`, only the 386 composition in
`src/debug-target-factory.js`, and the narrow injectable capture/address/
capability seams in `src/i8086-debug.js` needed to preserve its 8086 defaults.
Also own only the unsigned 32-bit memory-address normalization seam in
`src/instruction-debug-events.js`; preserve other targets and event formats.
Own this entry and the [contract](docs/X86-NEXT-LANES.md#386-debugger-capture-and-capability-correction).
No CPU/device source, supplier pin, workflow, other target or performance
experiment edits. Fix a reproducible debug-subscriber exception and expose
honest 386 state/address capabilities; unsupported mode decoding must refuse.

## Subscribed 386 free-guest debugger qualification — 2026-10-15

CLAIM — Codex x86, `lane/386-debug-guest-20261015`; implementation waits
for merged claim. Own only new
`scripts/i80386-debug-guest/{observer.mjs,reader.py,README.md}`,
`test/i80386-debug-guest-observer.test.mjs`,
`.github/workflows/i80386-debug-guest.yml`, a narrow optional fixed-observer
integration in `scripts/probe-xv6-stock.mjs`, this entry and the
[contract](docs/X86-NEXT-LANES.md#subscribed-386-free-guest-debugger-qualification).
Observe the unchanged ordinary guest machine-step loop, at most64 completed
instructions and1024 memory facts, with direct-state/nonmutation and full
unobserved/observed semantic parity. Runtime debugger sources from PR599,
CPU/device scheduling, existing workflows, guest/firmware/media and supplier
pins are outside scope. No installed GUI, disassembler, reverse-execution,
performance or broad OS acceptance follows from this finite diagnostic.


## Raw HDD ownership and explicit export/reload — 2026-10-15

DONE (finite CLI acceptance) — Codex x86. Ownership merged before implementation.
The copy/export APIs, optional floppy CLI and bounded PTY/verifier helpers are
qualified and merged. [PR625](https://github.com/CrispStrobe/bw-board/pull/625)
landed at `cb5058e5` after all nine enabled checks passed; the corrected
[actual result](docs/I80386-HDD-PERSISTENCE-RESULTS.md) passed root and independent
original-byte review. This covers floppy boot plus master-data-disk guest write,
close, export and fresh-process readback. Installed-GUI download/chooser reload
and coordinated consumer adoption remain separate next gates; no flush/crash,
HDD-boot, whole-OS, performance or release claim follows.
The qualification envelope retains `src/experimental/ata16.js` copy semantics,
`src/i80386-adapter.js`, a later additive export method in `src/i80386-debug.js`,
`scripts/run-i80386-at-console.mjs`, new
`test/i80386-{hdd-export,at-console-export}.test.mjs`, and new
`scripts/i80386-hdd-export/{probe.mjs,reader.py,README.md}` plus
`.github/workflows/i80386-hdd-export.yml`. See the
[contract](docs/X86-NEXT-LANES.md#explicit-raw-hdd-export-and-reload).
PR599's initial target correction landed before the serialized export handoff.
Preserve ATA command/timing
semantics, frozen source inventories, original receipts and dependency pins.

A narrow transport extension also owns new
`scripts/i80386-hdd-export/{probe.py,controls.py}` alongside the existing
`probe.mjs`, `reader.py`, `README.md` and workflow roles. `probe.py` is a
standard-library-only Python PTY transport and orchestrator; `controls.py`
owns manufactured disk and mock-PTY controls only. Do not edit existing PTY harnesses, CPU/device code, historical
receipts or pins. This extension merged in PR622 before implementation and
the serialized handoff. Optional floppy CLI source qualified in PR620. The
final helper graph and sole corrected hosted run38806122785 are now admitted;
preserve those originals and the failed predecessor, without replay.

## Bounded DOS package admission — 2026-10-15

CLAIM — Codex x86, follows explicit raw-HDD export/reload. Own new
`src/dos-package-policy.js`, `scripts/lib/dos-package-zip.mjs`,
`scripts/run-dos-package.mjs`, `test/dos-package-{policy,zip,cli}.test.mjs`,
`scripts/dos-package-acceptance/{probe.mjs,reader.py,README.md}` and
`.github/workflows/dos-package-acceptance.yml`; existing runners/parsers and
package dependencies are not changed without a separate ownership extension.
Use canonical relative asset mapping and a declared limited command grammar;
no host shell, arbitrary autoexec, CD/ISO or whole-DOSBox compatibility claim.
See the [contract](docs/X86-NEXT-LANES.md#bounded-dos-package-admission).

The separate [hosted PTY acceptance extension](#dos-package-cli-hosted-pty-acceptance--2026-10-16)
is recorded below; it does not change this existing contract.

## DOS package CLI hosted PTY acceptance — 2026-10-16

MERGED OWNERSHIP — Codex x86, branch
`lane/386-dos-package-cli-20261016`. The extension in
[PR638](https://github.com/CrispStrobe/bw-board/pull/638) merged before
implementation and covers `scripts/dos-package-acceptance/producer.py` and
`test/dos-package-acceptance.test.mjs`. The existing merged claim also covers
`scripts/dos-package-acceptance/{probe.mjs,reader.py,README.md}` and
`.github/workflows/dos-package-acceptance.yml`.

[PR637](https://github.com/CrispStrobe/bw-board/pull/637), frozen at
`a4decd3e3a8e3efe9c2462defd09ef3a78e1e0ee`, passed eleven enabled source checks
but its [sole hosted actual](https://github.com/CrispStrobe/bw-board/actions/runs/38883122687)
failed at initial controller cgroup admission before any guest case. Preserve
that failure, its once-acquired originals and independent audits; never relabel
or retry that run. The next source candidate corrects privileged entry and
unprivileged controller startup within the same owned files. Its 27 pure tests
and 18 inert producer controls do not establish kernel, PTY or guest success.
Preserve the six loader/test blobs and existing README prefix, fixtures, reader
predicates and limits. This extension owns no existing
runner, policy, parser, dependency, pin, workflow outside the named new workflow,
or other owner's source. A required source repair needs separate review within
its existing ownership before a new final source freeze.

PR640's distinct [actual run 38906622594](https://github.com/CrispStrobe/bw-board/actions/runs/38906622594)
reached the exact authored `a/3B/DONE` response, budget report and terminal
restoration, then failed because the child remained alive until its deadline.
The later three cases did not start. Preserve both failed originals and their
independent audits; neither is a successful four-case qualification. The next
candidate separately repairs `scripts/run-dos-package.mjs` under the existing
bounded-package claim above: release its own fresh stdin read while preserving
an already-flowing caller. Focused tri-state regressions and mutations plus
all 29 pure tests pass; hosted qualification remains pending. This explicitly
reviewed CLI repair changes no producer, workflow, fixture, reader, resource
limit or dependency. It needs a new source freeze and distinct official event.


PR641's distinct [attempt-1 run 38913512631](https://github.com/CrispStrobe/bw-board/actions/runs/38913512631)
completed all four fresh cases. The authored `a` and `b` sessions produced their
predicted input-dependent responses and exited naturally in about 4.6 and 4.9
seconds. Malformed-path and focus-loss cases refused with exit status 1; all
four ended with the original terminal settings. Retained case and enclosing groups were empty
at the terminal observations, with no observed OOM events. The source and
runtime identities matched before and after execution.

The official workflow succeeded, but the unchanged standalone reader refused
the retained manifest ordering. All 22 manifest rows had the expected bytes and
hashes; the producer sorted `Path` objects, placing `inputs/authored.zip` and
`inputs/malformed.zip` before `inputs.json`, while the reader requires relative
path strings in lexical order. Preserve that refusal and the original packet.
This is not a completed acceptance or source-merge qualification.

The next candidate sorts the completed manifest rows by their relative POSIX
path strings. It preserves file traversal, symlink admission, original error
handling, role names and hashes, and the existing reader assertions. Exercise
the actual producer finalizer with the file/directory prefix collision in pure
controls, then freeze the new source and pass its own checks before a distinct
hosted actual. Do not retry or rewrite PR641's original event or evidence.

Current status — 2026-10-16: finite CLI acceptance REACHED.

The [PR646 hosted run](https://github.com/CrispStrobe/bw-board/actions/runs/38937680307)
at source `cbcfff7e3b143dc07af9c2807055d0ca5556ce9d` passed the unchanged
standalone reader and a second independent original-byte audit. The sole
23-role packet has SHA-256
`68799e1dbc3e023c39829c1e2b24737644375c8f8bedee53ea9e4e1f6e453953`.
The authored `a` and `b` sessions displayed their distinct predicted responses;
their CLI processes exited with status zero after the fixed step budget.
Malformed-package and focus-loss cases refused with status one. All four fresh
serial cases ended with the original terminal settings; terminal groups were empty and no
new OOM events were observed. The 57 source files and retained runtime identities
matched before and after execution.

This qualifies the fixed authored package and finite CLI behavior. It does not
qualify guest completion, a DOS kernel, protected-mode software, general DOSBox
packages, installed GUI behavior, listener enumeration or performance/RTx.
The accepted actual is consumed: preserve it and all prior failed/refused events;
never repeat its label, dispatch, run or artifact/log download. Refresh the
[live PR646 integration status](https://github.com/CrispStrobe/bw-board/pull/646)
and every enabled final-head check before a source merge.

The admitted finite envelope is one CPU, 1 GiB memory, no swap, 120 seconds and
50 million ordinary calls per child, a 600-second controller and a 15-minute
job. Terminal resource and cleanup observations pass for these four cases;
this establishes no general resource sufficiency or physical performance.
Next: finish the live source merge gates, retain the successful original, and
qualify installed GUI use separately after its supplier prerequisites. Preserve
all source, reader, fixture and resource predicates for future work.


## Owned LE keyboard challenge/response — 2026-10-15

Status: REACHED finite keyboard challenge/response at source `c65edcb2cbbd45f19d1150e2461877f130ff1847` in [run 38849884458](https://github.com/CrispStrobe/bw-board/actions/runs/38849884458). Four fresh target/QEMU cases produced exact key-dependent files, zero exit and separate shell return; see [results and limits](docs/I80386-DOS32A-KEYBOARD-RESULTS.md). This is selected-file evidence, not a whole-disk, strict-386DX, DPMI, full-OS, installed-GUI or performance qualification.

Own only `scripts/i80386-dos32a-input/build.py`, `scripts/i80386-dos32a-input/controls.py`, `scripts/i80386-dos32a-input/source.py`, `scripts/i80386-dos32a-input/probe.mjs`, `scripts/i80386-dos32a-input/oracle.py`, `scripts/i80386-dos32a-input/reader.py`, `scripts/i80386-dos32a-input/README.md`, `test/i80386-dos32a-input.test.mjs`, `.github/workflows/i80386-dos32a-input.yml`. No CPU/device, old LE namespace, media pin or existing workflow changes.

One new owned 32-bit LE client consumes a real keyboard key after an observed, completed, unredirected `BW-LE-INPUT-READY` boundary. Fixed inputs are lowercase `a` and `b`; compute unsigned `(key * 0x01010101) ^ 0x5A5A5A5A` and retain `RESULT.BIN` as key byte plus little-endian result: `613b3b3b3b` and `6238383838`. The file must be absent initially. Check DOS create/write-count/close failures and return nonzero on failure; require zero exit before a separate shell verification command and fresh return marker/current prompt. Do not redirect readiness, stuff DOS buffers, mutate guest memory, or credit key acceptance alone.

Use four fresh serial executions: target/a, QEMU/a, target/b, QEMU/b, with identical newly authored client and initial media. Target evidence binds PE, CS.D and authenticated owned linear code at entry, consumption and response; do not demand an owned PC while DOS services are blocked. QEMU retains independent readiness VGA snapshots, QMP key events, disk result bytes and process outcomes; historical `pc`/`-cpu 486` is a 386-class compatibility oracle, not strict 386DX or matching architectural-state evidence. Compare exact result/exit/return files per input, not whole disks or clocks. Preserve ordinary target `machine.step` scheduling.

Freeze current Git/live import and data closure, generator/client hashes, independent arithmetic/encoding goldens, Node/QEMU/runtime observations, fixed FreeDOS/DOS32A/firmware identities and notices before execution. Preserve DOS/32 Advanced custom-license acknowledgement and firmware obligations; no new media bundling or blanket redistribution clearance. Reuse immutable public helpers only through exact reviewed identities; historical LE pins and results stay unchanged. Require independent original-byte reader checks, including wrong/stale/pre-ready input, missing release/consume, wrong mode/code, reused or identical responses, preexisting files, nonzero exit, stale prompt, missing shell return, QEMU substitution, source/media drift, missing roles and cleanup failures. Semantic mutants must be rehashed rather than rejected only by stale hashes.

Source preparation and tiny manufactured controls precede exact-source CI and independently reviewed reader/source admission. A later separately admitted hosted execution uses four serial children, each bounded to 600 seconds (target additionally 120 million ordinary step calls), one CPU and 1 GiB/no swap, with an enclosing 2500-second controller and 45-minute job. Freeze exact caps, interleaving, readiness/input policy and owned cleanup before launch; no retries selected for a passing outcome. No performance, mouse/IRQ fidelity, DPMI, full OS, physical timing or installed GUI qualification follows from this finite scenario.

## Owned LE file readback, seek and EOF — 2026-10-16

Status: DONE — [source PR635](https://github.com/CrispStrobe/bw-board/pull/635)
merged at `1fbb9e647e830c9dd5af3d6cecfe9cc021b24d8e`. The sole
[four-case actual](https://github.com/CrispStrobe/bw-board/actions/runs/38860693983)
and independent original-byte reviews passed at source `a6671819`.
Branch: `lane/386-file-readback-source-20261016`.

The nine new implementation paths are:

- `scripts/i80386-dos32a-file-readback/build.py`
- `scripts/i80386-dos32a-file-readback/controls.py`
- `scripts/i80386-dos32a-file-readback/source.py`
- `scripts/i80386-dos32a-file-readback/probe.mjs`
- `scripts/i80386-dos32a-file-readback/oracle.py`
- `scripts/i80386-dos32a-file-readback/reader.py`
- `scripts/i80386-dos32a-file-readback/README.md`
- `test/i80386-dos32a-file-readback.test.mjs`
- `.github/workflows/i80386-dos32a-file-readback.yml`

The [results](docs/I80386-DOS32A-FILE-READBACK-RESULTS.md) record 17/31-byte full
reads, seeks to 12/26, short requests of 8 returning 5, EOF requests of 1
returning zero, actual protected buffers/guards and saved complete count returns
in distinct 155-byte proofs. All 29 target witnesses join original services,
reopened handles, pointer extents and seek operands/results. Both fresh engines
per key reached checked zero exit and a later separate VERIFY/current prompt.
The [contract](docs/X86-NEXT-LANES.md#owned-le-file-readback-seek-and-eof)
retains the evidence and refusal requirements.

The tested source has 353 unchanged census rows and 43 original roles. The
landed tree adds unrelated labwired work; all nine owned paths, six held helpers
and the 40-module x86 runtime graph remain identical. Do not relabel the whole
merged census as tested. The actual completed under 600-second/120M-target-step,
1 CPU/1 GiB/no-swap child bounds, a 2500-second controller and 45-minute job.
The x86 CPU/device code, firmware inputs, old helpers/pins and consumer
dependencies retain their previous versions.

Next is the existing consumer HDD/GUI dependency handoff and its own prerequisite
checks, explicit pin adoption and installed acceptance; no consumer qualification
or new ownership is created here. Never repeat this successful actual or
reacquire its originals to read them. General DOS errors, whole-disk proof,
strict 386DX, DPMI/full OS, physical timing, performance/RTx and installed GUI
remain unqualified.

## Explicit 386 physical-memory capability metadata — 2026-10-15

CLAIM — Codex x86; docs-only ownership preparation. Implementation waits for
PR599's existing target ownership to merge and an explicit handoff. Own only
the optional memory descriptor in `src/i80386-debug.js`, new
`test/i80386-debug-memory-capabilities.test.mjs`, and this matching
[contract](docs/X86-NEXT-LANES.md#explicit-386-physical-memory-capability-metadata).
Do not edit PR599's existing capture test, CPU/device code, shared 8086 defaults,
consumer pins or unsupported debugger operations. The descriptor declares a
physical bus domain, not installed or writable RAM. Require passive-observation
controls, precise inclusive bounds and read-only behavior before publication.
Lengths are nonnegative safe integers; a zero-length read may use the one-past
endpoint, never as an addressable byte or UI page start. Any new metadata field
requires complete strict descriptor validation; partial metadata fails closed.


## Optional floppy boot for explicit master-HDD persistence — 2026-10-15

DONE — Codex x86, source PR620 merged at `6bbec520` after all eight enabled
checks passed. The change followed the reviewed raw-HDD console export source
and its parent qualification/handoff. The source envelope was limited to
`scripts/run-i80386-at-console.mjs` with optional `--floppy-image FILE` and own
new `test/i80386-at-console-floppy.test.mjs`; coordinate the existing raw-HDD
lane's new `scripts/i80386-hdd-export/{probe.mjs,reader.py,README.md}` and
`.github/workflows/i80386-hdd-export.yml` for one bounded export/reload acceptance.
The HDD remains required. Preserve no-option behavior and all existing input
hash, source, resource, ordinary-backend and failure gates. No old free-floppy
probe, CPU/FDC/device, dependency pin or historical receipt changes. See the
[contract](docs/X86-NEXT-LANES.md#optional-floppy-boot-for-master-hdd-persistence).
The source handoff is complete. The separately reviewed raw-HDD helper and
[finite two-process marker result](docs/I80386-HDD-PERSISTENCE-RESULTS.md) are
qualified; consumer GUI adoption remains pending.



## Live console keyboard pacing follow-up — 2026-10-15

DONE (finite corrected-source acceptance) — Codex x86, within the existing
raw-HDD console ownership.
Limit source changes to `scripts/run-i80386-at-console.mjs` and existing
`test/i80386-at-console-export.test.mjs`; update this entry and the matching
[handoff](docs/X86-NEXT-LANES.md#live-console-keyboard-pacing).
The first bounded persistence run did not reach command completion. Preserve
its original failure and unchanged disk; do not treat controller acceptance of
all scan bytes as proof that the guest consumed the complete command.

Space successful live keyboard offers by 65536 guest machine-step calls.
Keep the existing 1024-step polling, refusal/queue-full retries and mouse path;
only acceptance consumes a keyboard interval. No CPU, device, firmware, static
input-event, performance threshold or historical receipt changes. Tiny controls
execute the exact queue with a bounded slow receiver, not a BIOS timing model.
New-source checks passed and corrected run38806122785 passed the
[finite persistence gate](docs/I80386-HDD-PERSISTENCE-RESULTS.md). The pacing
hypothesis is not a proven BIOS fault. Do not replay either original or alter
its results; installed-GUI acceptance remains separate.


## Ordinary-JS ring-changing INT/IRETD fixture — 2026-10-16

CLAIM MERGED; IMPLEMENTATION DRAFT — Codex x86. The ownership claim landed in
[PR643](https://github.com/CrispStrobe/bw-board/pull/643). Source checkpoint
[`6c72c42a`](https://github.com/CrispStrobe/bw-board/commit/6c72c42a1ef6115099f4cd0e30460e9418841191)
is published in draft [PR645](https://github.com/CrispStrobe/bw-board/pull/645),
not merged to the default branch. The subsequent
[prerequisite source checkpoint](https://github.com/CrispStrobe/bw-board/commit/e99d28c7dd29e5a73059df039564c4242c875a8d)
connects installation, fresh setup, an independently implemented readonly
observer, irreversible invoker drop, fixed original retention, a standalone
prerequisite reader and bounded versioned log emission. Its seven-mode CLI has
198 runner controls and five independent reader control methods; all prior
193 test bodies and twenty reader functions are unchanged. Seventeen new
source mutations are detected. Both guards stay false, and the new path
explicitly refuses before preparation, runtime probes or guests.
The [runtime checkpoint](https://github.com/CrispStrobe/bw-board/commit/337c8169)
adds external stable-superset admission and a separately guarded metadata
inventory endpoint. Controls pass 205 runner, seven independent runtime and
five prerequisite methods, with seventeen detected runtime source cuts. The
prior 198 runner bodies are held. Both new guards remain false; execution
delivery and actual guest qualification remain pending.
The [execution-delivery checkpoint](https://github.com/CrispStrobe/bw-board/commit/ba90a2ea)
connects actual runtime/preparation/bootstrap/controller descriptors, phase v4,
dropped original retention and independent V8 validation. Controls pass 205
runner, seven runtime, five prerequisite and seven delivery methods, plus a
full manufactured V8 log/artifact through the unchanged twenty-role predicates.
Four retained peer census counterexamples now refuse. This is source evidence,
not a guest result. Both source/workflow guards remain false. Hosted QEMU and
already-enabled parent controllers remain unestablished external prerequisites.
A separately reviewed metadata-only activation enables the inventory guard/job;
actual remains false. Exact source12/request and immutable one-shot own-PR event
admission remain separate. Refresh labels/body/runs before acting, never repeat
an event or acquire an official original twice.
The first metadata event is consumed at source `dff8f6b0`:
[run 39108893671](https://github.com/CrispStrobe/bw-board/actions/runs/39108893671)
failed before a completed file fact or tool probe. Its sole original is already
acquired; do not repeat it. The unchanged guard refused regularity/extent/mode,
with no retained rejected-file stat in that original. The subsequent
[failure-only diagnostics](https://github.com/CrispStrobe/bw-board/commit/6c521914)
retain named/held stat and close/readback errors; nine mocked runtime controls
and ten detected mutations do not qualify a guest or the failed inventory.
The [handoff](docs/X86-NEXT-LANES.md#ordinary-js-ring-changing-intiretd-fixture)
scopes the remaining complete runtime expectation/gate, versioned execution
reader and adapter delivery, separate activation review and one hosted event.
Prerequisite source controls do not qualify actual resource ownership or the
ring-changing guest and cannot satisfy the source merge gate.
The existing same-CPL0 paged IRQ fixture and older 286 claims do not own this
new software-interrupt fixture.

Own only new `scripts/i80386-ring3-int-iret/{fixture.mjs,probe.mjs,run.py,reader.py,controls.py,README.md}`,
`test/i80386-ring3-int-iret.test.mjs`,
`.github/workflows/i80386-ring3-int-iret.yml` and
`docs/I80386-RING3-INT-IRET-RESULTS.md`, plus this entry and its
[qualification contract](docs/X86-NEXT-LANES.md#ordinary-js-ring-changing-intiretd-fixture).
The fixture is self-authored MIT code and a 64 KiB reset ROM. It targets ordinary
JavaScript `strict386` execution and one independently pinned QEMU TCG control.
Reuse existing reviewed authored-ROM and QEMU input/runtime interfaces read-only;
no compiler, disk, DOS/extender, new dependency or provisioning chain is needed.

Grade one 32-bit software INT80 roundtrip: ring3/IOPL0 to ring0 through a DPL3
interrupt gate and a 32-bit TSS stack, followed by IRETD to the original ring3
SS:ESP. Retain the twenty-byte frame and grade its architecturally defined
fields, IF clearing/restoration, selectors, registers, memory and stack guards
against independent goldens; selector-slot padding is retained without an
invented zero-value rule. A distinct one-way INT81 reporter reads original
records copied before frame reuse and terminates; reviewed frozen ROM bytes
and launch provenance bind that reporting path, since output bytes alone
cannot prove their execution origin. It
does not provide a second graded roundtrip. Mask external PIC sources.

Freeze exact payload/ROM bytes, symbols, independent expectations, complete
source/runtime graph, role/event schema and finite resource/output bounds
before one separately reviewed hosted actual. Preserve failures and partial
records; acquire each original once after metadata admission and audit without
producer imports or guest replay. Source controls alone cannot qualify it.
No CPU/device/parser/old runner/test/fixture, dependency pin, existing workflow,
native backend, sampler/provisioner or consumer changes are included. A product
repair requires a separate reviewed ownership extension. No hardware IRQ, IOPL
isolation, paging, task switch, general DPMI, full386DX/OS or timing claim.

### Selected QEMU exact setup/runtime v4 — 2026-10-24

Within the merged [selected-QEMU claim PR660](https://github.com/CrispStrobe/bw-board/pull/660),
Codex x86 owns only `scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
`.github/workflows/i80386-ring3-int-iret.yml`, this claim entry and
`docs/X86-NEXT-LANES.md` for a new **v4** setup/runtime candidate. The historical
source12 roster, selected Node/QEMU bytes, old v3 body/label/request/event,
guest/compiler guards, caps and failures remain in force. The new v4 label,
request, job and reader are distinct and initially disabled in source/workflow.

The source pins fifteen signed archive selections and the observed runner
image/status/helper values. A reviewed, externally selected payload/control
witness is required in the canonical request before activation. The bounded
transaction uses fixed local archives, `dpkg --no-triggers --unpack` then
`--no-triggers --configure` in the fixed order, no apt resolver, Recommends,
force flags or upgrades. It creates only an absent owned policy101 file and
removes only its exact identity after a finite no-descendant census. A
separately bounded outside cleanup handles a retained policy after service
terminal; unknown ownership refuses deletion. Complete pre/post dpkg status
bytes are retained as bounded compressed originals and parsed independently.
Partial package/service effects and deferred host triggers remain explicit.
Node staging, irreversible drop and the old
selected runtime graph follow only clean setup and cleanup. A reader of one
official original joins the event/source/setup/stage/graph facts; it grants no
host-configuration, guest, physical timing or general OS approval. Only a
separately reviewed hosted event after exact-head CI can qualify this path.

## Open-PR backlog reconciliation — 2026-10-18

CLAIM — Codex root, branch `lane/pr-backlog-integration-20261018`, initial
reviewed default `847d1d8aa46c9180bae0f905168577eacdcadd84`. The user explicitly
requests consolidation and landing of the 87 open drafts, with obsolete work
identified. This lane owns the backlog inventory, isolated integration branches,
reviewed merge-conflict resolutions and final disposition records; existing
owners' branches, historical originals, consumed one-shots and default behavior
are preserved. Land this documentation claim before source composition.

Use ancestry and exact owned-file comparisons to collapse stacked dependencies
into their current leaf tips, rather than launch 87 separate current CI runs.
Qualify each resulting source batch against current master with the unchanged
required CI tier. Inactive diagnostic/source checkpoints may be integrated as
such under this user-requested source consolidation; this does not activate
workflows, qualify a guest/native backend, adopt an unmeasured optimization or
relabel historical failures. Preserve existing runtime/performance promotion
gates, immutable source bindings, prior failures and activation guards. Any CPU
conflict requires explicit source/behavior review and affected regressions;
never resolve it by discarding current master wholesale. Do not rerun consumed
actuals, remove scientific assertions, change budgets or advance consumer pins.

Close an original PR only after its work is demonstrably on master through the
integration, or an exact documented supersession/obsolete decision preserves its
remaining useful work. Record incorporated commits, surviving limitations and
concrete remaining gates in `docs/PR-BACKLOG-2026-10-18.md`. A reduced PR count
alone is not completed work. The scalar-EA optimization's predeclared paired
performance decision and ring3 fixture's actual guest acceptance remain separate
from landing inactive tooling or retiring superseded incremental drafts.


## 386 selected Node staging for hosted qualification — 2026-10-18

CLAIM MERGED — [PR653](https://github.com/CrispStrobe/bw-board/pull/653),
Codex x86, `lane/386-node-staging-claim-20261018`; source delivery remains in
draft PR645. This explicitly extends the existing ring3 fixture claim beyond
read-only metadata. Own only
`scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
`.github/workflows/i80386-ring3-int-iret.yml`, this ledger section and the matching
[x86 task contract](docs/X86-NEXT-LANES.md#selected-node-staging-for-hosted-qualification).
Coordinate shared fixture files with the PR645 owner; preserve its candidate and
all existing source controls. No CPU/device, package, dependency-pin, other
workflow or other-owner change is included.

The independently audited [diagnostic run 39110980557](https://github.com/CrispStrobe/bw-board/actions/runs/39110980557)
observed the selected hosted Node executable as mode0777. The unchanged runtime
mode guard correctly refused before reading content or starting a tool. Its
historical digest was not observed in that failure; QEMU readiness remains unknown.
The source candidate copies the same externally selected bytes into fixed fresh
root-owned storage, then independently observes that staged executable. Never chmod
or execute the writable cache input, change its pin, adopt an existing target,
or turn a copy record into independent runtime approval.

The first versioned stage/request/original/reader source candidate is implemented
with mocked adversarial controls. Its entry, independent observer and new
workflow job guards remain false. No real staging or hosted observation has run.
The earlier stage-only observation still refuses at its unconnected boundary.
The new complete metadata source candidate adds explicit request v3, staged
runtime expectation v2, all eleven metadata probes and independent final stage,
source, file and typed-empty Python-source readbacks. Its standalone reader
retains `candidateReviewed=false` and `actualRunApproved=false`; it cannot
approve an actual run. Eight full-chain mocked controls pass; 20 source mutations
and 14 independent packet counterexamples are detected. The separate review
candidate enables only the staged metadata entry, observer and job. Its
phase-specific control preserves both disabled refusal paths; eight affected
mocked controls pass. It targets the existing PR645 branch for coordination and
does not change that branch or admit an event by itself. Require final exact-head
CI and reviewed skips, then independently rebind source12, the fresh request,
runtime-selection policy and executing workflow before one distinct metadata
event. Retain and audit its originals once, then review the complete candidate.
Actual guards remain false. Runtime-expectation and actual argv adoption are a
separate explicit follow-up, with affected clean guest qualification and every
enabled final-head check required before source merge. The linked contract
specifies the fixed destination, failed-partial handling and completion criteria.


### PR backlog source disposition — 2026-10-18

PR650 merged as `1df9d2e7ffd53afdf24c3b152764bb19ade27c0f` with 26 enabled exact-head checks passing
and 15 conditional skips. All 86 original intake commits
are incorporated; individual retirement and any later owner-head exceptions
are recorded in [the backlog report](docs/PR-BACKLOG-2026-10-18.md).
PR557 is resolved as not adopted after the complete original paired performance
gate failed on 2026-10-18: median CPU ratio 1.0336687306501549, but minimum
0.9823853211009174 fails strict >1. All seven pairs and the initial collector
failure remain retained; no CPU change or consumer pin is adopted. See the
[acceptance guide](docs/I80386-DECODEEA16-ALLOCATION.md#original-paired-result--2026-10-18).
PR645 remains an active owner lane requiring its own actual qualification.
Source-only landing does not qualify inactive compiler/native diagnostics or
the ring3 guest path; activation guards and remaining contracts are preserved.


### Selected QEMU availability follow-up — 2026-10-19

Owner: ring3 runtime qualification. Claim the source proposal for explicit
provisioning of the already selected QEMU before a new staged metadata observer.
The consumed [run 39204174598](https://github.com/CrispStrobe/bw-board/actions/runs/39204174598)
failed with the selected executable absent. Its retained originals join the
reviewed request, event, source and executing workflow; Node staging/readback
observed the fixed bytes, but no complete runtime candidate or probes qualified.
PR645 remains draft and unqualified for master. All 11 enabled checks before
that event passed, with nine reviewed skips; the failed event is retained.

Scope: establish availability/provenance of `qemu-system-x86=1:8.2.2+ds-0ubuntu1.18`,
then propose a separately reviewed setup step and controls for missing package,
wrong version/hash, failed setup and unchanged disabled actual entry. Preserve
QEMU's 26,359,752-byte selection and existing SHA256, all Node/runtime pins,
observer boundaries and prior failures. No latest-version fallback, pin change,
local tool/guest execution or rerun/relabel of the consumed event is included.
A new source/request/workflow and distinct metadata-event boundary require
review and all enabled CI before any fresh qualification. The detailed sequence
and completion criteria are in the [task contract](docs/X86-NEXT-LANES.md#selected-qemu-availability--2026-10-19).


2026-10-23 selected QEMU setup-input inventory — SOURCE CANDIDATE, Codex x86 setup preflight.
Base a2d49e419d93e45563eb9449586b61b06ea617e8. Add a separate, initially
DISABLED read-only hosted preflight for exact runner/image, installed package
and service-helper inputs needed by the selected QEMU setup. This does not
transfer PR645 ownership or change its workflow, source12, pins, runtime
selection, consumed failures or disabled actual/compiler entries.

Own ONLY new scripts/i80386-qemu-setup-inventory/{run.py,reader.py,controls.py,README.md},
new .github/workflows/i80386-qemu-setup-inventory.yml, this claim and
[the setup-input contract](docs/I80386-QEMU-SETUP-INVENTORY.md). Existing ring3
run.py/reader.py/controls.py, the PR645 branch and all other lanes remain owned
by their current owners. Any later integration or setup architecture change
requires its own explicit scope and qualification.

Record source/workflow/job identities, selected environment fields, bounded
installed-package/control metadata and exact named/held helper-byte witnesses.
No apt/dpkg install, service-helper execution, QEMU invocation, guest, privileged
operation or platform mutation. Preserve absent/unknown/partial states; the
independent reader must never emit setup, runtime-candidate or execution approval.
Require pure hostile-input/refusal controls and independent original-only audit.
One separately admitted hosted metadata event follows final exact-head source CI
and explicit source/request/workflow selection; no old event or successful
original is repeated. Claim PR668 merged before implementation; source PR669
keeps collector and metadata job disabled. No dependency,
CPU/device, other workflow, numerical threshold or existing guard change.

A separate review-only activation candidate, based on the exact PR669 source,
sets only this collector and its metadata job active for explicit owned
`workflow_dispatch` at attempt one, nonfork, with selected expected head equal
to the workflow commit. Immutable request SHA, source HEAD/tree/files, caps and
independent original reader stay in force. The existing guard-off mock refusal
remains a control. PR645 source12 and all setup/actual/compiler/QEMU/guest
routes remain unchanged and disabled. Source qualification, final-head checks,
external event admission and once-only original audit precede any dispatch;
this candidate itself records no hosted observation or setup approval.


2026-10-24 gateway DNS fixture source-port claim — Codex x86 CI repair.
Base c72857182b48c21ad40c24723cdd6ebf096db95c. Own ONLY
`test/net-gateway.test.mjs` within the test "names are resolved through the
transport only while the bridge is on" and this LANES entry. No product
network source, other test, workflow, dependency or benchmark path is claimed.

An exact-head default CI failure showed the four DNS questions in one guest
can collide: the fixture randomly chooses a UDP source port in 5000–5999,
while previous bindings stay live. After this claim merges, replace only that
test's source-port choice with a local monotonic allocator starting at 5000.
Keep all four questions, expected answers and transport assertions unchanged.
Qualify the complete gateway suite and a deterministic constant-Math.random
control that fails on the original fixture and passes with the repair. Preserve
the original CI failure; do not relabel or rerun that consumed job. No runtime,
guest behavior, CI gate or threshold change is included in this claim.

Source candidate: the test-local monotonic allocator is implemented with all
four questions and assertions preserved. The complete fourteen-test gateway
module passes both normally and with a constant random-number control; the
original fixture fails that control at the repeated UDP binding. Final source
qualification requires the full tier requested before its source event. The
profiling source and its separately selected capture are complete; see below.


## Current ordinary-JS 386 AT cost capture — claim, 2026-10-23

Owner: Codex x86 current-source profiling. Base:
`c9a874376ad4c21fb40752040c867fdf8251ac86`. Own only new
`scripts/i80386-current-at-cost/`,
`.github/workflows/i80386-current-at-cost.yml`,
`test/i80386-current-at-cost.test.mjs`,
`docs/I80386-CURRENT-AT-COST.md`, this claim and the scoped
[roadmap contract](docs/X86-NEXT-LANES.md#current-x86-handoff--2026-10-23).
Existing CPU, AT scheduler, PIT, PIC, IF, profiles, pins, workflows, model
source and other owners remain outside this claim. No implementation begins
before this ownership claim merges.

Freeze the current ordinary-JS source/import closure and an authored, media-free
five-operation loop. Independently check one million retired instructions and
the AX65534/BX65535/IP0/memory-word65535 golden before measurement. Keep one
million core and six million AT synthetic scheduling charges distinct from
elapsed CPU and wall time. Check AT PIT channel, PIC request/mask/in-service
state and CPU IF eligibility against a source-derived golden; pending device
state does not prove IRQ delivery.
Use one bounded hosted workflow with serial core/AT arms and separate unprofiled
timing and profiled attribution children per arm. Record warmed loop, startup
and whole-child CPU/wall time, resource and cleanup facts, and at most 8 MiB
per V8 profile. Fix one CPU, 1 GiB without swap and 60 seconds per child. A
standalone byte reader joins source, workflow, semantics and raw
profiles without producer imports or replay. Current profiling only selects a
later narrow optimization candidate; it grants no physical RTx, frequency,
measured speedup, full-OS or guest qualification claim.

Completed source/capture checkpoint, 2026-10-24: PR675 merged after every
enabled exact-head check passed. Selected run40057621920/job120763987558
completed four original children at `0d7f046479176fcb3528731fec3fa0f99e4cbb06`.
The standalone reader plus independent official/source audit passed; sampled
profiles and warmed timing are documented in
[the result guide](docs/I80386-CURRENT-AT-COST.md). The consumed capture
label is never repeated. No CPU/AT change, optimization adoption, guest or
physical RTx claim is part of this capture. A separate narrow claim governs
any follow-up implementation.


### Selected QEMU v4 activation candidate — 2026-10-24

**Historical, consumed attempt:** the selected v4 event failed during package
unpack. Its original failure is retained; never repeat its label or treat the
following activation snapshot as permission for another v4 event. The current
continuation uses a distinct reviewed diagnostic and request.

This follow-up enables only the distinct setup/runtime **metadata** entry, reader
and label job from the reviewed disabled source candidate in PR645. Guest and
compiler execution remain disabled. The exact request, source12, selected bytes,
payload witness, package/helper/status/image policy and resource/output limits
remain mandatory. A runner that differs from the selected finite observation
refuses before archive acquisition or package changes; no future image match is
promised. Source enablement is not setup, runtime-candidate or guest approval.
Require all final-head source checks and separate external review of one fresh
v4 request and event before applying its distinct label once. Preserve consumed
v3 requests/events and all first failures. Independently acquire and audit the
new official originals once, including raw status and outside cleanup.


## Ring3 selected-QEMU same-job guest continuation — claim, 2026-10-24

Owner: Codex x86 ring3. Base `ef199ba9ef3a2a8adec06751510499fc9aabbe68`;
coordinate the active [PR645](https://github.com/CrispStrobe/bw-board/pull/645)
source owner. Extend the merged [selected-QEMU claim PR660](https://github.com/CrispStrobe/bw-board/pull/660)
only for a new, versioned **v5** repaired metadata route followed by a
separate same-job setup and authored guest route.
Own only `scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
`.github/workflows/i80386-ring3-int-iret.yml`, this claim and the matching
[x86 contract](docs/X86-NEXT-LANES.md).
Merge this claim before implementation. No source, workflow, request variable,
label or event is changed by the claim.

The first v4 metadata attempt acquired all fifteen selected archives, then
failed at `dpkg --unpack`: its dedicated `PATH` omitted `/usr/sbin`, so
`ldconfig` and `start-stop-daemon` could not be found. Preserve that first
failure and its partial setup/cleanup facts; it produced no complete setup,
Node stage, runtime graph or guest result. Do not retry its consumed label.
First add a **distinct v5 metadata label, job, request and body marker** to
qualify the repaired setup and complete graph in one fresh event. Keep the
historical global environment unchanged. The new installer-only environment
may use canonical `/usr/sbin:/usr/bin:/bin` only after exact official package
DATA provenance, bytes and named/held readback of both missing helpers are
externally selected and checked before archive GET or installer execution.
No resolver, force flag, fallback version or threshold changes are admitted.

Only after one independently audited complete v5 metadata graph may a
**separate v5 guest label, job, request and body marker** be selected. That
guest job uses two serial bounded services in the **same job**: exact setup
and outside policy/cgroup cleanup first, then the fresh actual adapter and
guest under its own resource envelope. The second service begins only after
the current-job setup original, selected post-status, policy removal, outside
terminal facts, Node stage identity and complete runtime graph are independently
joined to the previously selected candidate. If the first service staged Node,
verify and reuse that exact held copy and current identity; never attempt a
second exclusive copy over its existing destination. A later runner must
revalidate its image, status, helpers, installed selected files and externally
pinned graph; any drift refuses before the guest. Admit authentic metadata
and guest event, source, workflow, request and job bytes independently; do not
project a v5 event into the historical v1 approval path or replay consumed
v3/v4 or v5 labels.

Reuse the unchanged authored media-free INT80/IRETD fixture, fixed JavaScript
driver and `/usr/bin/qemu-system-i386` TCG `-cpu 486` descriptor only after
the source, setup and graph gates. Preserve all twenty architectural packet
roles, frame and memory goldens, original output caps and failure ordering.
The `486` option is a selected QEMU execution setting for a case exercising
386 instructions; it is not strict 386DX hardware, OS, physical-timing or
general compatibility evidence. Keep the historical source12 roster, fixture,
CPU/AT implementation, Node/QEMU pins, compiler and old actual guards,
thresholds, consumed failures and other lanes unchanged. No media, assembler,
compiler, fallback package version or automatic replay enters this claim.

Add finite per-phase CPU, memory, swap, process, wall, stream, archive and
original-byte caps with exact owned-service terminal and partial-mutation
facts. Pure negative controls must detect mixed v5 metadata/guest markers,
wrong event/source/job/attempt, missing or changed helper/PATH, preflight or
archive drift, installer/policy/cleanup failure, wrong Node stage or runtime
graph, a skipped same-job barrier, changed JS/QEMU argv, missing packet roles
and corrupted guest/frame evidence; old v4 stays metadata-only.
After source implementation, require every enabled exact-head check and fresh
affected own-fixture JS/QEMU guest qualification on the executing head. Qualify
the repaired metadata source and its complete graph before preparing the guest
request; each distinct event needs its own final-head checks and external
admission. Acquire each official original once and audit it with a standalone
reader before a source merge. No guest, setup success or approval is inferred
from this claim.

The first v5 implementation candidate adds only the disabled repaired
metadata route and its independent original reader inside the owned seven
paths. It adds the selected `/sbin` alias and exact `start-stop-daemon`,
`ldconfig`, and `ldconfig.real` live helper readback before archive GET, plus
the dedicated installer PATH. Its pure controls do not qualify a hosted
transaction or runtime graph. Source review, exact-head checks and external
one-event admission remain pending; the separate v5 guest route has no source
implementation yet.

The v5 metadata activation candidate changes only its three guarded
producer/reader/job selectors and corresponding pure controls and status
prose. Its own labeled event still requires a separately selected request,
source and official job; no guest route or prior label is activated. A new
runner may refuse on image, status, helper or resource drift before any GET.

## Ring3 selected-QEMU observed-image v6 metadata — claim, 2026-10-24

Owner: Codex x86 ring3. This narrowly amends the merged
[same-job claim PR676](https://github.com/CrispStrobe/bw-board/pull/676).
Own only `scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
`.github/workflows/i80386-ring3-int-iret.yml`, this entry and the matching
`docs/X86-NEXT-LANES.md` section. Merge this claim before source changes.

The single selected v5 metadata event refused at image-label preflight.
Its original did not retain actual image labels before comparison, so the
cause of that refusal is **unestablished**. A distinct, consumed
image-environment diagnostic observed `ubuntu24` and `20261012.334.1` in
both shell and service after the same checkout and setup-node sequence, with
expected forwarding. That point observation neither repairs v5 nor promises
another runner's labels or installed state. Preserve both originals and event
identities; never repeat either label.

Add one **new v6 metadata** label, job, canonical request, repository input
and PR body marker. Bind each to exact selected source, workflow, event,
owner and first attempt, without accepting a v5 request or projecting the
diagnostic into setup approval. Before comparing image labels or attempting
archive GET, retain bounded typed actual shell and service `ImageOS` and
`ImageVersion` observations, including absent, empty, malformed or mismatched
values and first/secondary failures. The independent v6 reader checks event,
source, forwarding and failure joins. Image equality alone grants no setup
or guest approval; a mismatch refuses before GET or mutation.

Preserve the exact fifteen signed package pins, selected image/status/helper
and payload witnesses, `/usr/sbin:/usr/bin:/bin` installer PATH, ownership,
resource/output bounds, no resolver/force/recommends/upgrades policy, partial
mutation and cleanup reporting, old v4/v5 protocols and guards, source12,
Node/QEMU pins, fixture, CPU/AT and disabled compiler/actual gates. Add pure
positive and negative controls for pre-guard observation, missing/wrong shell
and service fields, forwarding drift, wrong v6 event/source, preflight refusal
before GET, failure retention and intact old routes. No local package, helper,
QEMU or guest execution is part of source controls.

Qualify v6 source on every enabled exact-head check, then externally select
one fresh v6 request and event. Acquire each official original once and audit
source, run, job, steps, artifact, preflight, transaction and outside cleanup
with a standalone reader. Only an independently admitted **complete v6
metadata setup and runtime graph** can become a candidate for a later,
separately claimed and qualified same-job guest adapter. The v5 guest route
remains unimplemented; no compiler or guest event is selected here.

The first v6 metadata implementation is enabled but unselected. It adds a distinct
metadata-only route and standalone reader with shell and service image-field
originals; pure mock controls provide no hosted setup or guest result. Source
review and exact-head checks, then an externally selected request and one original-only
metadata event are still required.

## Ring3 selected-QEMU v7 metadata and v6 failure audit — claim, 2026-10-24

Owner: Codex x86 ring3. Base `f3c72880b8d31667175d3e9cc42e90b161b05908`.
Own only `scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
`.github/workflows/i80386-ring3-int-iret.yml`, this entry and the matching
`docs/X86-NEXT-LANES.md` section. This claim is documentation only; merge it
before implementation. Keep all other owners' source and registry entries.

The one selected [v6 metadata event](https://github.com/CrispStrobe/bw-board/actions/runs/40074329886)
failed after its `package-files` inventory child reached the existing 16 KiB
stdout cap. Its captured prefix and first failure are retained. The complete
v6 runtime packet carries that failure; the existing standalone v6 failure
reader refuses that packet class. Preserve the reader refusal and the event as
consumed. Stage readbacks and raw package-status delta are partial observations,
not a complete runtime graph, setup approval or guest qualification.

Add a **separate, negative-only** reader entry for this retained v6 runtime
failure. It must independently bind the original packet and raw request/event,
selected source twelve and executing workflow, run/job/artifact identities,
pre/post raw status originals, stage before/after observations, exact partial
probe roster and first/secondary failure, outer exit and outside cleanup.
Accept only a bounded failed-attempt report with all approval flags false;
retain the explicitly cap-clipped stdout prefix, and refuse missing or
truncated packet roles or incoherent prefix metadata. Leave the existing
v6 success and failure entries, their refusal and all consumed inputs intact.

For a fresh metadata attempt, add a distinct **v7** label, job, canonical
request, repository input, body marker, packet schema and independent reader
path. Replace only the one combined `dpkg-query -L` over five selected packages
with five serial fixed-name `dpkg-query -L` calls: `qemu-system-x86`,
`qemu-system-common`, `qemu-system-data`, `seabios` and `ipxe-qemu`. Retain the
16 KiB stdout and stderr cap and 10-second wall bound **per child**, exact
argv/order/exit/partial-output witnesses and an explicit fifteen-probe roster
in the new route; the old eleven-probe route remains unchanged. Reconstruct
the same sorted, unique package-path union only from all five complete raw
outputs. Close the aggregate byte/chunk budget under the existing 6 MiB
runtime component and 8 MiB job log caps before event selection. Independently
review finite service/job time margin and unchanged outside cleanup.

A data-only inspection of all fifteen retained signed archive DATA members
found projected path-list byte counts below 16 KiB for each of the five
selected packages; the largest projection is 9,766 bytes for
`qemu-system-common`. This does not measure `dpkg-query` output on a future
host or qualify a result. Refuse any actual larger output without changing
the cap or replaying an event. Do not execute a package, helper, QEMU or guest
in source controls.

Preserve exact fifteen package/payload/image/status/helper pins, installer
PATH, old v4/v5/v6 source routes, requests, event identities, thresholds,
resource bounds, raw failures and the twelve-source roster, with freshly
frozen v7 hashes. Keep fixture, CPU/AT, Node
and QEMU identities unchanged; compiler and actual guest guards remain false.
Require pure positive and coherent negative controls for the five-child union,
wrong package/order, missing/truncated/oversize output, resource/cleanup
failure, wrong v7 source/event and v6 negative-only audit. After the claim
merges, qualify source on every enabled exact-head check, externally select
one fresh v7 request/event, acquire each original once, and independently
audit an entire setup and runtime graph before any separate same-job guest
adapter is considered. No approval follows from this claim.

Dated pre-v7-event implementation status: [PR683](https://github.com/CrispStrobe/bw-board/pull/683)
merged the claim. The source candidate for [PR645](https://github.com/CrispStrobe/bw-board/pull/645)
adds the distinct v7 fifteen-probe metadata route and the separate consumed-v6
negative-only reader. The v7 workflow, producer and reader are active metadata
source candidates; they then required exact-head CI and external event selection.
Pure mock controls, including
coherent order, package-version and clipped-prefix cuts, are source checks only.
The consumed v6 event remains a failure. This paragraph predates the later
consumed v7 failure recorded in the v8 claim below. No guest was qualified.

## Ring3 selected-QEMU v8 package path admission — claim, 2026-10-24

Owner: Codex x86 ring3, continuing the existing PR645 source lane. Base
`83c066506a95ed5bd99cda87240cfcedb3521352`. Own only
`scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
`.github/workflows/i80386-ring3-int-iret.yml`, this entry and the matching
`docs/X86-NEXT-LANES.md` section. This claim is documentation only. Merge it
before source implementation; preserve other owners' work and PR645's
historical source and events.

The one selected [v7 metadata event](https://github.com/CrispStrobe/bw-board/actions/runs/40085495608)
is consumed and failed after the ninth fixed probe returned the package-file listing
for `qemu-system-data`. Its strict runtime path validator refused these exact
package-owned names:
`/usr/share/qemu/QEMU,VGA.bin`, `/usr/share/qemu/QEMU,cgthree.bin`, and
`/usr/share/qemu/QEMU,tcx.bin`. The official original and first refusal are
retained. The old v7 reader CLI also refuses this nonstream failure class;
neither refusal is a complete setup graph, package or guest approval. Add only
a separate bounded **failure-only** v7 audit route if needed to retain and
independently join that original, with all approval flags false. Do not alter
the old positive reader's refusal or reinterpret the consumed event.

Add a distinct **v8 metadata** label, job, canonical request, repository
input, body marker, packet schema and standalone reader path under the same
claimed source and workflow paths. In the new route, keep the existing strict
default runtime-path grammar. Permit only the three fully spelled,
case-sensitive canonical names above through a scoped selected-package path
policy for the `qemu-system-data` DATA/listing/readback join. Do not widen a
generic comma or filename rule, use an unqualified global exception, skip a
listed path, or change old v4–v7 parsing. Require exact selected signed package
DATA verification for all three filename bytes, sizes and SHA256 values before
matching their installed runtime witnesses. Audit every other listing entry
under the unchanged grammar and require the same complete sorted unique path
union. Wrong package, extra comma name, case, path spelling, size, digest,
missing file, alias or readback must refuse. A scoped/injected policy may share
bounded code with old routes only if old default behavior remains byte-for-byte
strict.

Retain the fifteen fixed-order probes, five package listing children and
selected package/version/status/helper/payload graph, source twelve, exact
QEMU/Node/tool pins, caps, service ownership and outside cleanup. Preserve
every old request/event/original/failure, defaults, thresholds, fixture, CPU/AT
and guest source. Compiler and actual guest guards remain false. Add pure
positive and coherent negative controls with mutations for path scope,
package ownership, signed DATA and installed-byte joins, wrong v8 event/source,
partial failures and cleanup. No acquired package, QEMU, helper or guest runs
in source controls.

After this claim merges, qualify the v8 source on every enabled exact-head
check. Externally admit at most one new v8 metadata event, acquire each
official original once, and independently audit the **complete** setup,
runtime, Node and QEMU graph with official event/job/artifact/source joins.
Only then consider a separately claimed truthful same-job setup-plus-guest
adapter. This claim grants no setup, guest, strict 386DX or performance result.

Implementation checkpoint: claim PR684 merged as `606b7640`. The isolated
PR645 source candidate adds an initially inactive v8 metadata route and
standalone positive/failure reader with only the three exact selected DATA
path exceptions. Pure mocked controls are source checks. The consumed v7
failure and old refusal remain unchanged; no v8 event or guest was selected.

### V8 metadata activation source checkpoint — 2026-10-24

The composed source enables only the distinct v8 metadata producer, reader
and job guards. The compiler and actual guest guards remain false. The
combined pure checks cover the connected mocked observer/inventory entry,
complete original log and six ZIP roles, selected DATA readback, coherent
packet mutations and the separate consumed-v7 failure-only reader. Raw event
JSON keeps its original bytes and uses bounded duplicate-safe finite-number
validation. These controls do not qualify an installation or runtime graph.

Every enabled final-head source check must pass before one separately admitted
v8 metadata event. Retain and independently audit its official originals once.
Only a complete graph can support the separate same-job authored guest route;
no v8 request, label or event has been selected by this source checkpoint.

## Ordered ordinary-JS 16-bit scalar read — claim, 2026-10-24

Owner: Codex x86 profiling, with Sol implementation after this claim merges.
Base `a556d0e8e96662f542dc88ea913fc5187d4a424d`. Own only the
contiguous-page `size === 2` arm of `_readLinear` in
`src/experimental/i80386.js`, new
`test/i80386-read16-ordered-pair.test.mjs`, new
`scripts/i80386-read16-paired/`,
`.github/workflows/i80386-read16-paired.yml`, this registry entry and the
matching roadmap contract. No implementation before claim merge.

The [current authored-loop capture](https://github.com/CrispStrobe/bw-board/actions/runs/40057621920)
places scalar reads among the sampled CPU paths; samples are not exact CPU
cost shares. Replace only the two-byte loop and power assembly with two
ordered, masked byte callbacks. Preserve one translation, physical wrapping,
first/second callback side effects and faults, options, cross-page behavior,
four-byte behavior, restart/rollback and all diagnostics. No direct RAM bypass,
mode-specific feature removal, clock or package changes.

Before adoption: authored arithmetic/device goldens, independent callback and
fault controls with nonvacuous mutation cuts, complete exact-head CI including
affected clean protected guest qualification, and a separately selected hosted
paired comparison of the frozen base and candidate. Keep eighteen children
(two warm pairs plus seven measured pairs), median CPU speedup at least 1.03,
every CPU ratio greater than 1 and median wall ratio at most 1.02. Preserve
failed measurements; do not replay or weaken the gate. A failed performance
gate leaves the candidate unadopted. No physical 386 timing, general workload
speedup or full OS claim follows from this authored workload.

Result checkpoint, 2026-10-24: the one selected paired capture at
[source `55917c48`](https://github.com/CrispStrobe/bw-board/commit/55917c48dffe0c7c743388024481ef0a47a7c76c)
completed all eighteen children but its unchanged reader refused the final
inactive-unit readback. An independent calculation from retained measurements
gives median whole-child CPU A/B 1.06475, minimum 0.99946 and median wall
B/A 0.94318 across seven measured pairs. The minimum fails the predeclared
requirement that **every** CPU ratio exceed 1. The candidate is unadopted;
this result does not authorize a replay, a gate change or a merge. The
reader's cleanup refusal also remains unresolved. Follow-up work needs a
separately scoped failure-only reader correction, a newly reviewed workload
before any different paired event, actual host hardware identity capture,
and an independently qualified optimization proposal. Preserve the original
failure and the clean protected guest requirement.

## Read-only hosted Ring 3 baseline — claim, 2026-10-24

Owner: Codex x86 Ring 3, extending the existing PR645 lane. Own only
`.github/workflows/i80386-ring3-int-iret.yml`,
`scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
this registry entry and `docs/X86-NEXT-LANES.md`. Merge this claim before
implementation. Preserve all v4–v8 routes, schemas, source and request guards,
caps, pins, original failures and one-shot events byte-for-byte; preserve the
compiler and actual guest guards as false.

The one selected v8 metadata attempt failed at its image-label preflight,
before status, helper, archive, installer or runtime observation. Its shell and
service reported `ubuntu24` / `20261023.334.3`; the official job's Runner Image
block reported `ubuntu-24.04` / `20261012.334.1`. The unchanged failure reader
retains this as a failed attempt with no setup, runtime or guest approval. The
cause of the label disagreement is unestablished. Do not change the pinned
image constant from either reported value or replay the consumed event.

Add a **distinct read-only hosted baseline** label, job, request, body marker,
packet schema, source guard and independent original reader. Bind one attempt
to the exact owned repository, actor, source twelve, workflow bytes, head/tree,
official event/job/artifact metadata and outside cleanup. Capture bounded raw
shell and root-service `ImageOS`/`ImageVersion` fields, and compare those fields
with the separately admitted official Runner Image log block. Record any
discordance as data; neither source is an image-authentication shortcut.
Do not assume the next setup job will receive the same image.

Within a finite owned service, read only the exact `/var/lib/dpkg/status`
bytes, selected regular helper file identities, bytes and readbacks, the three
selected shell aliases, and whether the policy file already exists. Bound
status input to 8 MiB, each helper to 2 MiB, the combined helper input to
8 MiB, a canonical original packet to 4 MiB, and retained artifact input to
8 MiB; refuse partial, changed, duplicate or over-limit observations. Preserve
primary and secondary errors and finite outside cgroup facts. Parse the status
with a bounded independent reader; report actual package counts and states as
data, without requiring the old 1,211-row census or matching old helper/image
pins. These caps are for the new route only.

Do not run Node, helper binaries, package tools, archive GET, installer, QEMU,
guest or other mutation in this route. Source mocks must cover valid and
missing/mismatched image fields, official-log disagreement, status caps and
parsing, helper alias/read/close drift, policy presence, source/event identity,
service timeout and outside cleanup. A baseline original never grants setup,
runtime, package, guest or image approval. Freeze the new source, pass all
enabled exact-head checks, select at most one new event, acquire originals once
and independently audit them before proposing any new setup admission policy.

Source checkpoint, 2026-10-24: capture source `8b8c108d` ran the one-shot
[read-only baseline job](https://github.com/CrispStrobe/bw-board/actions/runs/40101137447).
Its label is consumed and must not be replayed. The original reader refused
empty first lines of multiline `Conffiles:` fields. Separate corrected auditor
`a41bd237` accepted the **same retained originals** and counted 1,211 status
rows. An independent byte review confirmed all ten selected helper hashes
match the held V8 helper pins.
This did not run a package tool, installer, QEMU or guest, authenticate an
image, or grant setup/runtime approval. The corrected auditor plus README/guide
followup qualified at final source head `618e78b3` and merged at `b51be2c6`:
eleven enabled checks succeeded and sixteen declared skips were retained.
An earlier `0b9c0883` review transition cancelled five checks; those
cancellations were not reclassified as skips. Any setup metadata authorization
needs a separate claim and must preserve existing pins and failure records.

## Distinct Ring 3 V9 setup metadata — claim, 2026-10-24

Owner: Codex x86 Ring 3, extending the existing PR645 lane. This claim owns
only `.github/workflows/i80386-ring3-int-iret.yml`,
`scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}`,
this registry entry and `docs/X86-NEXT-LANES.md`. Merge this docs-only claim
before implementation. It does not transfer any other owner's path, activate
compiler or architectural guest work, or authorize an event.

The consumed V8 setup event failed before status, helper, archive or runtime
observation. The later read-only baseline captured the same pre-status SHA
`4144e029` and all ten selected helper hashes, but did not install packages or
authenticate an immutable image. The earlier V8 shell/service image label
`20261023.334.3` differed from its official Runner Image block
`20261012.334.1`; the baseline's shell/service and official block all reported
`20261012.334.1`. The cause of the earlier disagreement remains unknown.
Preserve those distinct originals and the V8 negative verdict; never replay
their labels or recast their event as a V9 attempt.

Add one **distinct metadata-only V9** request schema, PR-body marker,
repository variables, label `x86-ring3-setup-runtime-inventory-v9`, job
`setup-runtime-inventory-v9`, package workspace/unit/output names, original schemas and
standalone positive/failure reader. Freeze source12, head, tree, workflow and
attempt-one policy before the event. Obtain actual run/job IDs afterward from
official metadata and bind them through an external expectation. Do not place
guessed future IDs in the request or rewrite GITHUB/event values to impersonate
V8. The exact owned repository, actor, PR, source, checkout and executing
workflow gates precede host mutation or network acquisition.

The V9 policy retains **unchanged** all fifteen fixed signed archive rows,
pre-status SHA, ten helper byte pins and all selected aliases, signed DATA
payload witnesses, installer-only PATH, policy101 bytes and removal rule,
no-trigger unpack/configure order, deferred-trigger and incomplete-host-
configuration flags, resource/stream/input caps and outside terminal criteria.
No resolver, alternate archive, new package version, pin move or fallback is
authorized. The root service admits only `ImageOS=ubuntu24` and a present
`ImageVersion` in the closed observed set `{20261012.334.1,
20261023.334.3}`. Before its first archive GET, it must freshly verify the
exact status bytes, package absence, held/named helper identities and bytes,
aliases, source and resource limits. That root preflight does not infer a
shell observation it has not yet read. Retain separate bounded shell and
service image fields and forwarding facts; the independent post-run reader
requires shell/service equality before positive metadata grading. Compare the
official Runner Image block diagnostically and preserve discordance without
claiming image authentication or immutable image identity.

Authorize only the explicit internal route-spec injection necessary to reuse
`emit_setup_v8_status`, `setup_v8_helper_witness`, `setup_v8_sequence`,
`SetupV8Tool`, `SetupV8Host` (preflight, archive root/acquisition, policy
creation, dpkg, quiescence, post-status and stage/drop), `setup_v8_entry`,
`setup_v8_owned_unit`, `setup_v8_outside_census`, `setup_v8_stop_unit`,
`setup_v8_outside_cleanup`, `setup_v8_image_shell` and `dispatch_cli`.
These named producer functions may change syntax solely for that fixed
source-defined route selection, including truthful V9 process and failure
phase labels; V8 default arguments, strict
`20261012.334.1` preflight, wire bytes, unit/stage/cleanup behavior and
verdicts must remain unchanged. Existing `admit_setup_v8_request` and
`admit_setup_v8_event` still admit only V8. Old V4–V7 and V8 original-reader
functions remain byte- and AST-held, including `verify_setup_v8_log` and its
failed-original outcome. The independent reader gains **new V9-only** request,
event, admission, stage, cleanup, outer, complete/failure log and CLI paths;
its external expectation joins exact official job-log bytes and SHA as well
as the run/job/step/artifact/source context. The generic `NodeStageCopy`
and its fixed Node 22.23.3 component path remain unchanged and shared per
fresh job; V9 gives its containing stage envelope a distinct schema and
readback, without a second exclusive copy. Admit the truthful V9 request/event
before that copy; the V9 inventory reader validates its own stage record.
No V9 event may be admitted by a V8 request/event parser or executed through
the `--inventory-setup-v8` CLI. No request, environment variable or CLI
argument may override the fixed archive, status, helper, label-set or
resource policy. Do not copy the
whole installer family or fake V8 event/environment values.

Collector-profile amendment to this same V9 claim: `collect_child` currently
has a closed profile tuple ending at `setup-v8`. Authorize **only** adding the
literal `setup-v9` to that tuple, retaining `role == profile`, the existing
setup child wall/stream limits and all other branches and behavior exactly.
Do not make the collector accept arbitrary profiles, refactor its process
or stream machinery, change older tuple members, or let request/env fields
choose a profile. Future pure controls must exercise the actual `collect_child`
edge with a mocked kernel: truthful `setup-v9` positive, wrong role/profile,
timeout and stream-overflow refusals, plus old-mode regressions. This claim
amendment changes no executable code and grants no event or guest authority.

Source controls must cover an inert connected V9 entry through complete
original retention and an independent reader, plus coherent wrong-event,
source, label, status, every helper/alias, archive, policy, dpkg, stage,
runtime-graph, stream and cgroup cuts. Prove V8 default behavior, failed
original verdict and guards remain held, including the consumed image-label
refusal. Require every enabled exact-head source check, then one separately
admitted V9 event, one acquisition per official original and an independent
complete installed-state, Node and QEMU graph audit before any separately
claimed same-job guest work. All setup/runtime/guest approvals stay false
until their respective originals and external joins actually qualify.

The V9 metadata source candidate is locally active but event-unselected. Its
collector change is limited to the new literal profile; only its metadata
workflow and independent-reader guards have been enabled. Pure controls
exercise a manufactured complete setup and
inventory original through the V9 entry, emitted roles and standalone reader,
as well as the actual bounded collector with mocked process edges. No V9
event, hosted package setup, QEMU runtime or guest has been selected.

## Distinct same-job Ring 3 actual route — claim, 2026-10-24

The preceding V9 paragraph is a source checkpoint. The separate V9 metadata
[run](https://github.com/CrispStrobe/bw-board/actions/runs/40111138937) has
since completed. Its original-only reader accepted a bounded installed-state,
Node and QEMU graph; an independent comparison admitted the graph digest and
selected static DATA subset as **future comparison inputs only**. The retained
candidate's `candidateReviewed` field remains false. The event and label are
consumed. No architectural guest has run or been approved.

Claim exactly these eight paths for a new, initially disabled actual route:
`LANES.md`, `docs/X86-NEXT-LANES.md`,
`docs/I80386-RING3-INT-IRET-RESULTS.md`,
`scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}` and
`.github/workflows/i80386-ring3-int-iret.yml`. The owner is the Ring 3 x86
lane. Implementation waits for this docs-only claim to merge. Keep V4–V8
reader functions AST-held, V9 default request/event/wire/verdict unchanged,
and every existing actual/compiler guard false. The new actual event, label,
job, request, body marker, originals and reader schema must be distinct from
V9 metadata. Never pass that event to the V9 metadata parser or project its
run/job identity onto an older event.

The one actual job must run two serial, owned services. First, repeat the
same fixed fifteen-package setup and one Node 22.23.3 stage copy in that job;
retain its raw status, helper, archive verification, stage verification,
inventory and terminal cleanup originals. These original roles record archive
and stage checks; they do not carry package or executable payloads. An
independent same-job admission then rederives the complete
runtime graph and compares the reviewed digest and selected static DATA facts
before the second service can run a guest. The historical 103 KiB graph is
neither a request body nor a substitute for that fresh gate. The second service
reads back the existing stage and copy; it must not try a second exclusive
copy. Reuse the authored JavaScript then QEMU serial controller and its twenty
closed packet roles, under a new actual wrapper and independent reader.
`pc`/`486` TCG can serve as an oracle for the authored INT80/IRETD instructions;
it makes no strict 386DX or physical timing claim.

Only the named V9 producer route seams may gain closed actual-route values:
`setup_v9_selected`, `setup_v8_sequence`, `SetupV8Host`, `SetupV8Tool`,
helper/status emission, `setup_v8_entry`, owned-unit/outside cleanup, image
shell and `dispatch_cli`.
If the child collector needs a new setup profile, add only one closed literal
to `collect_child`'s profile tuple; preserve every old profile, `role == profile`,
wall and stream bounds and default behavior. `NodeStageCopy` and old
request/event admission keep their defaults. To avoid duplicating V9's
independent reader, shared data-validation blocks may be extracted only from
`setup_v9_facts`, `setup_v9_stage_record` and `setup_v9_inner_original` if
needed. Their V9 admission wrappers, default wire and verdict stay unchanged:
`setup_v9_stage_record` itself invokes V9 request/event admission and cannot
receive an actual event. The new actual wrapper first admits its own request
and event, then applies only shared data predicates. Its separate reader owns
same-job setup/graph joins, the twenty-role packet and official metadata checks.
No request or environment field can choose pins, resource caps or validators.

Preserve existing per-role limits, including the 16 MiB closed packet aggregate
and separate 16 MiB archive acquisition total, 128 KiB child streams,
120-second guest children and 600-second controller.
The new combined retained artifact is capped at 32 MiB; this does not raise
any old leaf cap. Bound the setup service/client/cleanup at 660/720+5/60
seconds and the actual service/client/cleanup at 720/780+5/60 seconds, with
180 seconds of workflow overhead: at most 1,810 seconds inside a 35-minute
job. Both services retain one CPU, 1 GiB memory, zero swap, 64 tasks and
finite terminal cgroup checks. Prove with connected pure controls and coherent
wrong-source/event/status/helper/archive/graph/stage/packet/cleanup cuts,
then qualify exact-head CI and independently audit one separately selected
official actual run before any guest result or merge. Preserve failures and
all existing outcomes; this claim grants no setup replay or guest approval.

### Inactive implementation checkpoint — 2026-10-24

The claim merged before implementation. The owner has prepared an inactive
candidate within these eight paths: a distinct same-job request and two
serial services, retained setup handoff, reviewed graph recheck, authored
twenty-role controller packet and separate readers. Pure mocked controls
connect the producer, finalizer and independent local packet verdict, with
all approval fields false. No new official event or hosted guest has run.
The new actual, historical actual and compiler guards remain false until a
separate reviewed source activation and exact-head qualification.

### Selectable same-job source checkpoint — 2026-10-24

After independent source review, the distinct same-job producer, reader and
owned-label workflow guards are enabled. This activates source routing only:
the new request, variables, label and event remain unselected, and no guest
or hosted setup has run on this head. The older actual and compiler guards
remain false. Exact-head source checks, separately reviewed one-shot inputs
and independent official originals are required before any result.
## Distinct same-job Ring 3 V2 after retained unpack census failure — claim, 2026-10-24

Owner: Codex x86 Ring 3. Claim only `LANES.md`, `docs/X86-NEXT-LANES.md`,
`docs/I80386-RING3-INT-IRET-RESULTS.md`,
`scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}` and
`.github/workflows/i80386-ring3-int-iret.yml`. This docs-only amendment must
merge and qualify before source implementation. Preserve the consumed V1
request, event, originals, wire and reader outcome. The spent V1 execution
gate may be retired so it cannot select another run. V9 metadata and all
other older actual/compiler behavior and guards remain held.

The selected V1 [run](https://github.com/CrispStrobe/bw-board/actions/runs/40121786243)
failed after all fifteen archive acquisitions and a zero-exit, reaped dpkg
unpack. Its immediate owned-service cgroup census found an extra direct member
alongside the controller. That member's identity and cause are unestablished.
Configure, Node staging, the runtime graph and guest execution did not occur.
Later exact policy cleanup and outside terminal cgroup observation do not
turn the failed setup into a positive result. Retain the original failure;
never replay the V1 label.

V2 needs its own literal request/schema, SHA-only body marker, two repository
variables, owner label, producing job, route, original roles and independent
reader. No V1 request, event, job identity or runtime original may be projected
onto V2. Hold the reviewed fifteen archive and payload pins, image/status/helper
gates, no-force/no-trigger installer order, exact policy identity, one Node
22.23.3 exclusive copy, selected graph comparison, twenty architectural roles
and per-role caps. No request or environment field chooses a new limit or pin.

Only the V2 post-reap dpkg boundary may take up to six complete, ordered
owned-unit cgroup samples within five monotonic seconds, inside the unchanged
660-second service, 720+5-second client and 1,810-second allocation. Retain
the **first** raw `cgroup.procs`, `cgroup.events` and `cgroup.stat` observation,
every later raw sample, monotonic start/end and any read/parse failure. An
immediately clean first sample returns without sleeping. There is no retry
of a failed syscall, process ignore list, PID kill, dpkg replay or budget
increase. A later clean sample does not erase an earlier uncertain observation
or establish continuous ownership. The final acceptance predicate stays exact
controller-only direct membership, zero nested and dying descendants, reviewed
populated state and unchanged resource identity in the final retained sample.
An earlier nonquiet or unknown sample remains a negative observation; a later
sample within the cap may still satisfy the strict predicate without assigning
that earlier member a benign identity. Persistent or unknown members in the
final sample, missing counters, malformed facts, identity/resource drift in
any sample, sample exhaustion and a deadline that expires during or after the
final read
refuse progression to configure, staging and guest work. Mandatory finally
cleanup still attempts exact owned-policy removal only under its existing
strict cgroup gate; outside cleanup remains required. Preserve the primary
failure, ordered secondary failures and partial package mutations.

Permit only a closed V2 route value through the already reviewed setup
sequence and cgroup census, root installer, child profile, entry/outside,
workflow and dispatch seams. V9 defaults and V1 data, wire and reader verdicts
remain exact; only the spent V1 execution gate may close. A distinct V2
reader must independently check each retained sample and the final strict
predicate, then bind its request/event/source, status, helper/archive/stage,
runtime graph, both serial services, twenty roles and externally admitted
run/job/step/log/artifact originals. Repair the separately found handoff
schema mismatch in V2: the reader CLI adds `comparisonInput`, while the
producer exact-key parser omits it. Admit only the fixed reviewed comparison
object in the new V2 handoff and prove genuine CLI-produced bytes pass the
genuine producer parser. Preserve V1 historical wire and reader behavior;
a fabricated handoff reader is insufficient.

Before V2 selection, require connected pure producer-to-reader controls for
first-nonquiet/final-quiet, persistent and nested members, missing dying
counter, read error, deadline, first/secondary ordering, genuine handoff,
wrong source/event/request, and outside cleanup. Then require all enabled
exact-head checks, one distinct owner-selected event and one independent
original-only audit. This claim authorizes source work, not another V1 attempt
or a guest result.

### Selectable V2 source checkpoint — 2026-10-24

The claimed eight-path source candidate now contains a distinct V2 route and independent reader, with its source and workflow guards enabled. The spent V1 execution guard is closed; its selected failure and original reader outcome remain historical. Connected pure controls use manufactured OS, package, cgroup and guest edges to exercise a retained first extra member, final strict census, genuine CLI handoff into the producer parser, serial controller/finalizer, and independent twenty-role and official-envelope readers. These tests establish source wiring only. Exact-head hosted checks, a new canonical request and separate one-shot event admission remain pending; no V2 event or guest result has been observed.
## Distinct same-job Ring 3 V3 manual-cgroup cleanup and V2 failure audit — claim, 2026-10-24

Owner: Codex x86 Ring 3. Claim only `LANES.md`,
`docs/{X86-NEXT-LANES,I80386-RING3-INT-IRET-RESULTS}.md`,
`scripts/i80386-ring3-int-iret/{run.py,reader.py,controls.py,README.md}` and
`.github/workflows/i80386-ring3-int-iret.yml`. This docs-only claim must merge
before implementation. Build the source in a new owned worktree from the
published V2 head plus qualified master; preserve the V2 worktree and every
consumed event and original.

The selected V2 [run](https://github.com/CrispStrobe/bw-board/actions/runs/40130461323)
completed the fixed package setup and both authored guest children, but the
overall job failed. The second service composed its packet and exited zero;
outside cleanup recorded an absent selected systemd unit but found the separate
run-owned manual cgroup root still present. That record contains no PID identity
for the remaining directory. The unchanged positive reader refuses. The
retained JavaScript and QEMU outputs also disagree at two selected GDT
access-byte positions. Neither successful child exits nor a complete packet
approve an architectural result, strict 386DX or physical timing. Do not replay
the V2 label or change expected bytes, CPU behavior, fixture or QEMU output to
make the comparison pass.

Add one distinct V3 request, event/schema, SHA-only body marker, repository
variables, owner label, producing job, original roles and standalone reader.
Retire only the spent V2 execution gate; preserve its wire, strict positive
reader refusal and retained originals. Preserve V9 and V1 defaults, reviewed
fifteen archives and payloads, Node/QEMU pins, one Node copy, the same-job graph
comparison, twenty packet roles, all old leaf caps and all compiler/older
actual guards. V3 source guards begin false. No request or environment field
may select a pin, path, role or bound.

After the second service reaches terminal state, the V3 outside owner may
remove **only** the exact run-derived manual tree
`/sys/fs/cgroup/bw-ring3-<run>-1`. First admit the V3 source, event, request,
selected service and invoker identities. Hold NOFOLLOW directory descriptors
for the cgroup parent, root and the three fixed leaves `controller`, `js`,
`qemu`; bind device, inode, mode, UID and GID to named readbacks. Admit exactly
those three child directories, no unknown nested member or symlink. Retain
bounded raw `cgroup.procs`, `cgroup.threads`, `cgroup.events`, `cgroup.stat`,
`pids.current`, selected limits and identities for the enclosing root and all
three leaves before mutation. Require empty direct process/thread lists,
`pids.current=0`, `populated=0`, zero dying descendants, zero live descendants
in each leaf and exactly three known live descendants at the root.

With those facts held, attempt one exact descriptor-relative `rmdir` per leaf,
then one for the root after a fresh root census proves zero live and dying
descendants. Journal every attempted operation, raw pre/post census, identity,
first failure, ordered secondary failures and partial removal. Recheck final
absence from the held parent descriptor. No PID kill, ignore list, broad
directory cleanup, failed-syscall retry or increased service/client/job budget.
An absent systemd unit alone does not establish manual-tree cleanup. Malformed,
missing, oversized, populated, unexpected or drifting facts refuse approval;
they do not assign a benign identity to an unknown member.

The [Linux cgroup v2 documentation](https://docs.kernel.org/admin-guide/cgroup-v2.html)
states that a deleted cgroup may remain in the dying count for an undefined
time. Only **after** the three owned leaf removals, if the otherwise empty,
identity-stable root still reports dying descendants, V3 may retain at most six
complete read-only root samples over at most five monotonic seconds inside the
existing 55-second cleanup plus five-second kill-after envelope. At every
sample require empty direct procs/threads, `populated=0`, zero live descendants,
the same owner/limits and no unexpected child directory; retain every raw
sample and error. An immediately zero first sample proceeds without delay.
Failure, a deadline reached during or after reading, identity drift or a final
nonzero dying count refuses the root removal and result. No sample establishes
continuous ownership or proves why an earlier dying count existed. Keep the
existing 16 KiB cleanup-original aggregate cap and 4096-byte pseudo-file read
cap; overflow refuses rather than enlarging either limit.

A separate **negative-only** reader mode may grade the consumed V2 originals:
exact source/request/event, first setup and graph, twenty raw packet roles,
resource and official run/job/artifact joins, the failed outside cleanup, a
clean JavaScript expectation and precisely the two QEMU access-byte
differences. It must preserve the unchanged V2 positive reader's refusal and
return every architectural, guest and release approval flag false. A V3 clean
manual-tree capture may still show the same architectural disagreement; QEMU
reference repair or another oracle needs a separate future claim.

Require connected pure producer-to-independent-reader controls for the exact
four-role cleanup, dying-count sampling, FD/named identity, malformed and
nonempty census, partial `rmdir`, first/secondary retention, source/event,
runtime graph, guest packet and official originals. Then require all enabled
exact-head source checks, one separately admitted V3 event, one acquisition of
each official original and independent review before any result or merge.

### Inactive V3 source checkpoint — 2026-10-24

The V3 claim has merged. An owned source candidate now has separate V3 route,
workflow and independent reader guards, all false. The spent V2 execution guard
is false; its strict positive reader and retained originals remain. Pure
controls with mocked host and guest edges traverse a V3 first service and
handoff, serial children, twenty-role finalizer, FD-relative four-role cleanup
and local and manufactured official reader joins. They confer no hosted or
architectural approval. The known V2 QEMU access-byte disagreement remains a
strict refusal. Source review, exact-head qualification and a new one-shot
admission are pending; no V3 event is selected.

## Bochs CPU3 Ring 3 reference build and unchanged-wire capture — claim, 2026-10-24

Owner: Codex x86 reference lane. Docs-only claim from exact master
`d3d71c4897764e0604a3847fd7257046701dc431`, branch
`claim/386-bochs-ring3-reference-20261024`; isolated checkout identity is recorded
privately. Merge this claim before source implementation. The new reference
does not take over the existing same-job V3 cleanup lane or modify its paths.

Own only these eleven paths, restricted to the new Bochs reference:

- `scripts/i80386-bochs-ring3-reference/run.py`
- `scripts/i80386-bochs-ring3-reference/reader.py`
- `scripts/i80386-bochs-ring3-reference/controls.py`
- `scripts/i80386-bochs-ring3-reference/README.md`
- `.github/workflows/i80386-bochs-ring3-reference.yml`
- `test/i80386-bochs-ring3-reference.test.mjs`
- `docs/I80386-BOCHS-RING3-REFERENCE.md`
- `scripts/oracle-census.mjs`, only a new Bochs reference presence row if needed
- `test/oracle-census.test.mjs`, only that new row's presence/identity controls
- this `LANES.md` claim section
- `docs/X86-NEXT-LANES.md`, only this reference status and next step

The selected [same-job V2 run](https://github.com/CrispStrobe/bw-board/actions/runs/40130461323)
ran the authored JavaScript and QEMU children but failed overall. Its strict
reader refuses the two defined CS descriptor accessed-bit differences as well
as the separately failed outside cleanup. Intel 386 descriptor semantics support
the existing expected bits. Preserve the consumed V2 packet, label, failure,
expected bytes and old reader refusal; a successful new oracle must never
relabel that attempt. The independent V3 cleanup source/qualification remains
owned separately and cannot erase this architectural mismatch.

Add a distinct source-pinned standalone Bochs CPU-level-3 build at upstream
`0e45b736ef9792eb9b752b0a35db49eaf2faea47` (REL_2_7_FINAL), then a separately
admitted runtime-original capture of the unchanged authored Ring3 fixture.
Bochs source already routes protected CS loads through `load_cs` and
`touch_segment`, which actually writes descriptor byte 5 with A set. Do not
change reference CPU semantics, binary-patch a tool, pre-set/mask bits, change
Board CPU/fixture/goldens, substitute native-addon profiles or broaden a
historical successful result. Keep the fixed ROM SHA256
`d1aa0e35a81c68bc61621309589c8f4afa12ce2e7369af43879c718d109e2529`
and exact 1730-byte wire/comparison semantics. The older profile-locked Bochs
addons and historical standalone binary are not admitted build artifacts
for this new source/fixture.

New source/metadata/build/runtime requests, schemas, SHA-only body markers,
variables, owner labels, jobs, artifacts and standalone readers must be distinct
from existing routes. Use `bochs-ring3-build-v1` and `bochs-ring3-reference-v1`
producing jobs, artifacts `i80386-bochs-ring3-{build,reference}-v1-originals`,
request schemas `bw.bochs-ring3.{build,reference}-request.v1`, and repository
variables `BW_BOCHS_RING3_{BUILD,REFERENCE}_REQUEST_{SHA256,B64}` and
SHA-only `BW_BOCHS_RING3_{BUILD,REFERENCE}_REQUEST_SHA256` body markers. These identities cannot invoke old labels. Proposed labels are `x86-bochs-ring3-build-v1` and
`x86-bochs-ring3-reference-v1`; source guards initially FALSE. A docs claim
authorizes source work after merge, not a compiled build, reference event or
result. Owner-selected PR label admission requires the exact reviewed source
head/tree, first attempt, owner actor, nonfork open PR/base master, immutable raw
event/request, and executing workflow W with parent2=H and workflow bytes equal
to H; record Wtree separately rather than require Wtree=Htree/latest master.

Retain full source/archive/Git/file identities and LGPL notices, configure and
compiler/tool/environment inputs, actual phase statuses and bounded stdout/stderr,
binary/config hashes, ELF interpreter/library/resource closure and source
before/after. Reject unknown files, paths, versions, partial or drifting facts.
No unreviewed installer, source or firmware acquisition; any necessary hosted
setup is an explicit selected trust boundary with retained failures. The new
standalone HOSTED build has a proposed one-CPU, 2 GiB, no-swap, 64-task envelope,
900-second child bound, 960-second outer bound and 20-minute job budget. These
are finite proposals, not observed sufficiency. Use separately bounded archive
intake (64 MiB compressed/256 MiB expanded/4096 members) and build streams
(4 MiB each); overflow refuses without raising limits to hide a failure.

Root must independently admit official Build run/job/step/artifact metadata,
the exact checkout/source from one retained build-job log, and a bounded
source/binary/config/runtime manifest before selecting the runtime request.
Bind unknown binary/asset identities from that genuine source-bound build
manifest, not a guessed request. Do not eagerly GET the build ZIP to discover
bytes and then fetch the same official archive again. Only the later admitted
runtime job gets that archive once, checks its official digest/length and all
closed members, and retains an exact nested byte copy in its separate result
artifact for standalone rederivation. The result artifact is a different
official artifact identity; the original Build archive is not re-downloaded
for independent review. Any nested runtime bundle is at most 32 MiB compressed,
64 MiB expanded and 256 members, within the enclosing archive bounds.

The runtime source must read back the selected Node 22.23.3 and Bochs
binary/config/input/library graphs before and after. Run fresh authored
JavaScript and Bochs children serially against that same unchanged ROM and
selected source; a historical JS result is not a fresh source qualification.
Then admit genuine raw Bochs stdout to exactly one unchanged
1730-byte frame including its existing magic/end. Preserve the complete
bounded Bochs stdout/header, stderr and log; an independent reader must
rederive framing and reject missing, extra, duplicate, partial or altered
frames. Do not forge QEMU exit semantics: Bochs does not implement the ROM's
QEMU-specific F4 exit. A complete checkpoint permits only a recorded owned
child stop with actual signal/wait/reap/descendant and outside cleanup facts.
No result follows from seeing a prefix, a timeout, unknown child membership or
cleanup uncertainty. Proposed runtime limits remain one CPU, 1 GiB, no swap,
64 tasks and 60 seconds per child, with bounded streams, a 240-second outer
transaction and a 10-minute job. Outside cleanup has at most 55 seconds plus
five seconds kill-after; retain terminal unit and exact run-owned manual
cgroup facts for only the fixed controller/js/bochs roles, never arbitrary
request-controlled paths or unknown member identities. These limits are
unmeasured for this new reference. No continuous ownership, whole OS,
physical 386 timing/RTx or blanket licence clearance claim.

Require connected pure source/build/runtime-to-independent-reader controls for
the complete current wire, all fixed expected bytes, correct source/config/tool
and official joins, missing/duplicate/changed frames, real failure/partial
retention, capture overflow/deadline/first+secondary errors, child stop/reap and
cleanup uncertainty. Use nonvacuous source and coherent packet mutants; no
producer grading import in the reader or held-original audit. Pure fixtures
may mock syscall/tool edges but cannot manufacture a real reference result.
Then require all enabled exact-head checks, separately reviewed source/build
and runtime admissions, and at most one new event per selected contract.
Census presence remains distinct from source/binary identity and result;
historical census observations and every other owner/route remain held.


Claim693 merged before implementation. The source candidate now has separate
metadata, Build and Reference routes and standalone original readers. Their
source guards are armed; all requests/events remain unselected. Asset-v2 excludes system-library and Node
bodies from distributed runtime bundles, retaining exact structural ELF ranges
and observed full-file hashes with per-job read-only staging. Complete selected
Bochs/VGA corresponding sources and notices remain in the bundle. Connected
manufactured 31-role Build and 32-role Reference envelopes test the genuine
collectors/finalizer, source/resource/cleanup and standalone original-reader joins;
they are not compiler, guest, host or architectural results. Source review and
all final-head checks precede any separately admitted event. The ordinary suite
adds no optional oracle input, so existing census definitions and observations
remain unchanged. Other owners and the consumed QEMU disagreement stay held.

The final source head must remain fixed for metadata, Build and Reference;
each event needs its own frozen executing workflow, canonical request and
independent admission after every enabled final-head source check succeeds.
Arming is source availability only and grants no actual approval.

### Metadata V2 cache DATA amendment — 2026-10-25

Owner: the same Codex x86 reference lane. This docs-only amendment continues
the unmerged [PR694 source](https://github.com/CrispStrobe/bw-board/pull/694);
it does not imply that those producer files are already on master. Merge
this amendment before implementation. Its source scope is exactly these nine
already-owned paths, restricted to the Bochs metadata/staging boundary:

- `scripts/i80386-bochs-ring3-reference/run.py`
- `scripts/i80386-bochs-ring3-reference/reader.py`
- `scripts/i80386-bochs-ring3-reference/controls.py`
- `scripts/i80386-bochs-ring3-reference/README.md`
- `.github/workflows/i80386-bochs-ring3-reference.yml`
- `test/i80386-bochs-ring3-reference.test.mjs`
- `docs/I80386-BOCHS-RING3-REFERENCE.md`
- only this Bochs section of `LANES.md`
- only this reference status in `docs/X86-NEXT-LANES.md`

The selected [metadata V1 run](https://github.com/CrispStrobe/bw-board/actions/runs/40159033328)
failed before reading or copying Node bytes. Its source treated the cache
DATA inode's owner as root or the trusted caller pair. Retained cache DATA
was uid 1001/gid 1000/mode 0100777, while the caller was uid 1001/gid 1001.
The ten-role partial original remains refused by the unchanged sixteen-role
positive reader. Retain the first failure, zero byte/hash observations and
cleanup uncertainty. The original records a created empty root-owned stage
directory through initial/failure facts, but has no live named-directory or
terminal absence proof. Do not upgrade that evidence to successful cleanup.
V1 variables, marker, spent label, source and original-reader semantics stay
held; do not repeat its event or relabel it as V2.

Introduce an explicit source-fixed cache DATA policy for only Node 22.23.3 at
`/opt/hostedtoolcache/node/22.23.3/x64/bin/node`: regular mode 0100777,
uid 1001/gid 1000, one link, exactly 124827920 bytes and SHA256
`fde6a4bf8d0562f7751d1a2d6cb9b417c4cfe107bbcb0aa3e9a24e125e348f48`.
The V1 attempt did not observe that full hash. This tuple is an input DATA
policy, not executable ownership. Refuse other owners/modes or changed
path/type/link/size/identity; never use an arbitrary-owner fallback or a
request-controlled policy. Authenticate caller credentials independently
from the protected bootstrap's actual `id -u`/`id -g` and raw process/preexec
facts. Do not derive caller, child or staged identities from cache ownership.

Keep the bounded exclusive root-owned 0700 directory and 0600 file, full
once-only copy/hash, independent complete reopen/hash and immutable
held/named readbacks before publishing the same root-owned 0555 executable
and directory. Execute only that staged path; cache DATA never executes.
Version this as `bw.bochs-ring3.node-stage.v2` with an independent predicate
and reader; keep V1 predicates/readers unchanged. The still-unselected Build
and Reference must explicitly bind the new metadata and V2 stage on the
same final source head. Their runtime/component, source, sparse ELF, resource
and official joins remain mandatory. No source pin or expected byte changes.

Use a distinct metadata V2 job `bochs-ring3-toolchain-inventory-v2`, label
`x86-bochs-ring3-toolchain-inventory-v2`, artifact
`i80386-bochs-ring3-toolchain-inventory-v2-originals`, request schema
`bw.bochs-ring3.toolchain-request.v2`, original schema
`bw.bochs-ring3.toolchain-original.v2`, new variables
`BW_BOCHS_RING3_TOOLCHAIN_V2_REQUEST_{SHA256,B64}` and SHA-only marker
`BW_BOCHS_RING3_TOOLCHAIN_V2_REQUEST_SHA256`. Version its unit/work/stage
identities to V2. Disable the old V1 execution guard; an old label cannot
reach V2. A retained disabled V1 job plus V2/Build/Reference requires an exact
new four-job roster. New V2 guards start FALSE. Arming, request selection and
each official once-only intake require separate review after every enabled
exact-head source check succeeds. Build/Reference remain unselected.

Separate positive cache admission from cleanup authority. A versioned
negative cleanup plan may remove only an independently authenticated
source-created empty/private/published stage. Capture fresh held and named
parent/directory/member identity plus a bounded exact empty/member census
before any effect. Retained initial creation alone is insufficient. Unknown
member/identity, mode/owner drift or missing live proof refuses without
guessed removal. Preserve the complete prospective Node/library/manual/outer
error and close journal reservation within 16 KiB before the first cleanup
mutation. Retain first/secondary failures and terminal observations. A
negative reader may report bounded failed-attempt facts, never complete
metadata, executable authority or success from a partial packet.

Require genuine mocked-OS copy/finalizer-to-independent-reader controls with
caller 1001:1001 versus cache DATA 1001:1000, full byte/hash/readback joins,
all wrong-owner/mode/credential and coherent packet cuts, partial/empty-stage
cleanup, first/close ordering and zero effects on unknown identity or budget
refusal. Counterfactual caller-GID admission and arbitrary-owner acceptance
must fail controls. Preserve all existing assertions, thresholds, limits,
sixty-one pure controls, ordinary census and absence checks. No CPU, fixture,
golden, package, dependency pin, library-distribution or other owner edits.
No census row change is claimed. This docs amendment grants no compiler,
guest, architectural, whole-host, physical or licence-clearance result.

### Metadata V3 GCC 13 internal-role layout amendment — 2026-10-25

Owner: the same Codex x86 reference lane, continuing unmerged
[PR694](https://github.com/CrispStrobe/bw-board/pull/694). Merge this docs-only
claim before implementation. The consumed V2 attempt completed the selected
Node copy/reopen/hash and root read-only publication, then failed at its fixed
GCC 13 `cc1` path. Its eleven-role partial remains refused; the after-inventory
Node check is absent. Preserve V1/V2 failures, originals and reader semantics.

The retained image's [software catalog](https://github.com/actions/runner-images/blob/ubuntu24/20261012.334/images/ubuntu/Ubuntu2404-Readme.md)
lists GNU C++ 13.3.0. Pinned Ubuntu GCC 13
[configuration](https://git.launchpad.net/ubuntu/+source/gcc-13/plain/debian/rules2?id=f461761292bd7511cea2252c70e45f43fb6b22ca),
[cpp](https://git.launchpad.net/ubuntu/+source/gcc-13/plain/debian/rules.d/binary-cpp.mk?id=f461761292bd7511cea2252c70e45f43fb6b22ca),
[cxx](https://git.launchpad.net/ubuntu/+source/gcc-13/plain/debian/rules.d/binary-cxx.mk?id=f461761292bd7511cea2252c70e45f43fb6b22ca)
and [gcc](https://git.launchpad.net/ubuntu/+source/gcc-13/plain/debian/rules.d/binary-gcc.mk?id=f461761292bd7511cea2252c70e45f43fb6b22ca)
package rules support moving exactly `cc1`, `cc1plus`, `collect2`,
`lto-wrapper` and `lto1` from the `usr/lib/gcc/x86_64-linux-gnu/13` profile to
the corresponding `usr/libexec/gcc/x86_64-linux-gnu/13` file paths. These are
candidate paths, not observed presence or hashes. Keep GCC/G++ 13 drivers,
notices and data-library locations; no GCC 14 substitution, package install,
arbitrary `libexec` root/search or executed compiler discovery. Admit only
the five exact roles and their finite parent/link readbacks; unsafe, missing
or escaping inputs refuse.

Own only these nine existing paths and sections:

- `scripts/i80386-bochs-ring3-reference/run.py`
- `scripts/i80386-bochs-ring3-reference/reader.py`
- `scripts/i80386-bochs-ring3-reference/controls.py`
- `scripts/i80386-bochs-ring3-reference/README.md`
- `.github/workflows/i80386-bochs-ring3-reference.yml`
- `test/i80386-bochs-ring3-reference.test.mjs`
- `docs/I80386-BOCHS-RING3-REFERENCE.md`
- only this Bochs section of `LANES.md`
- only this reference status in `docs/X86-NEXT-LANES.md`

Add distinct metadata V3 request/job/label/variables/marker/artifact and
truthful routing identities. Retire V2 execution; preserve its wire/readers
and the verified NodeStageV2 DATA/caller, copy/hash and cleanup policy. New
current Build/Reference adapters must explicitly bind metadata version 3 and
its exact job identity, retaining NodeStageV2 facts. Preserve historical V2
adapters and four-job joins; refuse coherent downgrade. Current V3 wrappers
require exactly five typed source jobs (inactive V1/V2, V3, Build, Reference),
selected outcome/four declared skips, run/head/attempt and full raw gapped
step identities/order/status. New entries start FALSE; no old event is replayed.

Require genuine mocked metadata16-to-Build31-to-Reference32 producer/finalizer
and independent-reader chains, exact five-role presence, the retained missing
V2 path, wrong path/version/triplet/root and alias-escape cuts, metadata
downgrade and nonvacuous source mutants. Preserve all existing tests, partial
retention, first/secondary errors, whole cleanup reservation, caps, resource
limits, CPU/fixture/wire, source pins and asset-v2 distribution boundaries.
No census or other-owner change is claimed.

Next: compose the merged claim into the source continuation, review disabled
V3 and qualify every enabled exact-head source check. Then separately admit
one metadata-only V3 event and originals. Build remains blocked until actual
V3 metadata qualifies; Reference additionally needs its admitted Build. Hold
one source head across the stages. Root admits Build metadata/sole log before
Reference's sole Build ZIP GET and nested-copy audit. No compiler, guest,
architectural, whole-host, physical/RTx or blanket licence approval follows.


Historical bc016f65 checkpoint: V3 claim696 merged before source arming.
Its metadata and current Build/Reference V3 guards were TRUE for source
qualification; V1/V2 execution was closed.
The five exact GCC13 internal roles use the separately versioned libexec
profile without widening old roots or producer/reader semantics. Current
Build/Reference CLI modes require explicit `--profile current-v3`, including
service work/status/finish; metadata rejects a profile. Full raw official
metadata uses five source jobs, while historical V2 four-job readers remain
held. Source-only controls and independent readers must close the genuine
metadata16/Build31/Reference32 chain; review this arming delta before public source qualification.
No new event, compiler/guest result, pin, CPU/golden, cap or census change follows.

### Bochs metadata V3 checkpoint and ELF failure attribution — 2026-10-25

Owner: the same Codex x86 reference lane, continuing the merged inactive source
[PR694](https://github.com/CrispStrobe/bw-board/pull/694) and separately armed
[PR699](https://github.com/CrispStrobe/bw-board/pull/699). Merge of the retirement
revision requires fresh exact-head source qualification. Source bc016f65 passed
all enabled automatic checks, but the consumed Metadata V3 event failed the
unchanged no-RPATH/RUNPATH guard before complete inventory. Its eleven-role
partial lacks selected path/role and exact tag/value; it remains refused.
V1/V2/V3 failures and spent labels stay held. Build/Reference remain blocked.

The [bounded next task](docs/I80386-BOCHS-ELF-FAILURE-ATTRIBUTION.md) reserves only
the existing Bochs producer/reader/controls/README, workflow/wrapper, reference
guide, that task leaf and own LANES/X86 status sections. This change is docs
only; merge ownership and review the diagnostic wire before source work.
Capture selected-file/ELF failure attribution before the existing guard raises,
with an initially disabled distinct diagnostic identity and independent
negative-only reading. Preserve old wire/readers, all source/resource/cleanup
caps, controls, CPU/ROM/goldens, pins and asset-v2 boundaries. No old event replay,
original re-GET, package installation, executed tool discovery, guard relaxation
or compilation.
Exact tags may inform a later separately scoped dependency/licensing policy
review; do not infer either blanket acceptance or permanent rejection now.

Claim697 merged before the inactive ELF attribution continuation. Separately
armed H347 passed exact-head source qualification and consumed one
[diagnostic run](https://github.com/CrispStrobe/bw-board/actions/runs/40200959026),
which failed at the work step. Its official reader refused 22-row root/controller
`cgroup.stat` at the historical 16-row bound. Structural-only decoding separately
observed `/usr/bin/expr` RUNPATH `/usr/lib/x86_64-linux-gnu`; it grants no packet,
whole-resource, inventory or compiler/guest qualification. This revision retires
the spent producer/job guards to FALSE and keeps the independent reader TRUE
for retained originals; spent V3 live execution remains retired.
The source-selected read prefix and exact ELF tag/value/offset bytes are retained
under the unchanged strict guard and caps. Twelve finalized roles and manifest
capture states preserve honest earlier partials; unavailable is not unexecuted.
Historical functions/readers and current positive adapters stay held. Structural
range digests are independently checked; coherent whole-file SHA without its
body remains reported-only. Source review/qualification and separate root
admission preceded the consumed diagnostic event. Next requires a separate
negative-reader/kernel-stat compatibility claim preserving the old 16-row helper
and all caps, followed only later by separately scoped dependency/licence review.
No replay, new event, positive Build/Reference or policy allowlist is selected.

### Two retained-negative x86 readers — source and negative closeout DONE, 2026-10-25

Owner: Codex x86 lane; implementation may split files between the existing
Bochs reader owner and the ordered-read reviewer after this claim merges.
The merged claim is implemented in the five code paths below. Qualified source
and separately admitted retained-original audits close out only their negative
classifications; every positive approval remains false. Own exactly the Bochs
`scripts/i80386-bochs-ring3-reference/read-elf-negative-v1.py` and focused
`test/i80386-bochs-elf-negative-reader.test.mjs`, new ordered-read
`scripts/i80386-read16-failure/{reader.py,controls.py}` and its automatic
`test/i80386-read16-failure.test.mjs` wrapper, the two matching task
leaves in `docs/`, this section, and own `docs/X86-NEXT-LANES.md` status prose
if needed. Existing source and original readers remain byte-held.

The two tasks are distinct. The
[Bochs negative reader](docs/I80386-BOCHS-ELF-NEGATIVE-READER.md) profiles the
retained four 22-row `cgroup.stat` readbacks under an exact observed-key
schema while preserving the old 16-row official-reader refusal and all
producer, source, resource and archive caps. It must separately bind the
historical source and reader identities and emit only
`original-refused/structural-attributed` with all approval flags false.
Kernel documentation describes descendant and subsystem counters, but their
snapshot values do not prove continuous ownership or identify the host
kernel. The strict no-RPATH/RUNPATH guard and any future dependency/licence
decision stay separate.

The [ordered-read failed-attempt reader](docs/I80386-READ16-FAILED-ATTEMPT-READER.md)
accepts the spent H559 original solely as a failed attempt after checking
its exact semantic, timing, official and terminal facts. The historical
reader refusal and every seven-pair threshold remain held; source candidate
H559 is unadopted and not copied into mainline CPU source. The old reader
exists only in that historical commit, so the new reader must be standalone
and pin its source identity explicitly. No new performance, guest, hardware
or physical-timing claim follows.

Public synthetic controls and separately admitted offline retained originals
must test exact source/byte/official joins, partials and coherent mutations.
Do not change existing reader functions, producer/workflow/CLI guards,
CPU/goldens, thresholds, pins, guest code or any original artifact. No new
label, dispatch, GET, compiler or guest run belongs to either audit.

Focused CPU controls (ten Python methods plus automatic Node wrapper) and
Bochs controls (twelve Python methods through two Node tests) passed, with
independent source review. This checkpoint adds no CPU, guest, workflow or
pin change. [PR #702](https://github.com/CrispStrobe/bw-board/pull/702) passed all
twelve enabled checks; eleven other checks were source-declared skips. One
separately admitted Bochs offline audit accepted negative attribution only;
its original resource grade remains refused. Qualified and merged
[PR #705](https://github.com/CrispStrobe/bw-board/pull/705) closes the CPU
sixteen-row step-roster correction. Its separately admitted new readback
accepted only `failed-attempt-only`: median CPU A/B 1.0647475, minimum
0.999455, median wall B/A 0.943179. Performance and all five qualification
flags remain false. The historical `inactive unit readback` and first new
auditor's `raw step name` refusals remain distinct. The new report's
`officialMetadataAuthenticated` and `externalBindingReviewedByAuditor` remain
false; external admission/review is separate. No benchmark event or original
acquisition is repeated. The [paired-v2/parent-host plan](docs/I80386-READ16-PAIRED-V2-PLAN.md)
is proposed and unclaimed; CPU adoption, profiling and any new selection retain
their separate gates.


## Direct disp16 allocation avoidance — claim, 2026-10-28

Owner: Codex x86 profiling, with Sol implementation after this claim lands.
Base `e2dff295ee6b2eca6a1e4173601679ccd20a5658`. Own only the
`address32 === false`, `mod === 0`, `rm === 6` memory subcase of `_decodeEA`
in `src/experimental/i80386.js`, new
`test/i80386-disp16-allocation.test.mjs`, this entry and the matching
[task contract](docs/X86-NEXT-LANES.md#direct-disp16-allocation-avoidance).
This supersedes only that subcase of the retired PR557 scalar-EA proposal;
its failed paired result, acceptance contract and other addressing forms remain
held. No implementation before this documentation claim lands.

Move the existing unused `bases` construction into the existing non-direct
`else`, keeping the direct `_fetchN(2)`, common sixteen-bit mask and result
object. Preserve ModR/M and displacement fetch order, partial fetch state,
fault delivery and rollback, DS default, all segment overrides including ES,
address-size selection, all other address forms, snapshots, traces and bus
callbacks. No fetch specialization, reusable operand object, cache, backend,
device, clock, consumer pin or Lite adoption change belongs to this lane.

Require independent direct-address arithmetic and fetch/fault observations,
neighboring BP/SS, register and 32-bit controls, segment/page/instruction-length
boundaries and nonvacuous mutations. Existing EA, LEA, fetch, paging and fault
regressions and all enabled exact-head CI checks remain mandatory.

This is preparation, not optimization adoption. Before any source merge,
review and require fresh freely licensed clean-guest qualification on the exact
candidate. The existing `.github/workflows/x86-xv6.yml` builds pinned guests
and boots the current CPU; use that route when its source, runtime, input and
cleanup evidence satisfies this scope. Historical debug/source-context runs
are not fresh qualification. Claim additional guest tooling separately only
where the existing route has a demonstrated gap. Separately claim and review
a new paired performance protocol with exact candidate/base, workload, runtime,
hardware, resource, cleanup and independent-reader bindings. Freeze
its numerical decision rule before selecting an event; preserve failed pairs
and do not replay PR557 or ordered-read events or weaken their gates. No
performance-only adoption without the new semantic, guest and paired gates.
The current Lite GUI qualification remains the first consumer-adoption priority.

Source review checkpoint: the candidate preserves the direct fetch and common
mask/result path. Independent review, 62 focused tests and five mutation cuts
pass. Publish it as a draft for exact-head hosted checks and the existing fresh
xv6 route. Guest and predeclared paired performance acceptance remain pending;
this is neither source adoption nor a measured speedup.

No app, full-OS, physical timing or RTx claim follows.

2026-11-14 CI local tier (`ci:local`) — DONE, Codex x86. Introduced in PR #733 merge a6013d2f9514dc5321496865356ab547d830cd2a; this follow-up adds behavior tests.
Branch lane/ci-local-tier-test-20261114, exact base a6013d2f9514dc5321496865356ab547d830cd2a.
Owns .github/workflows/ci-tier-gate.yml, test/ci-tier-gate.test.mjs and this row.
Adds repository label `ci:local`. A code PR carrying it passes the gate only when the PR body has `Local-validation: <40-char-head-sha> PASS <command/result>`; the SHA must match the PR head, so a pushed change invalidates old evidence. Local or Kaggle runs are accepted; no `ci:full` and no thorough GitHub jobs are started. The existing `ci:full` thorough tier and the first-introduction retained-motion diagnostic exception are unchanged. Docs-only and `ci:full` behavior unchanged; the one cheap gate job still runs and may queue on free tier, so a one-off owner exception remains available when the queue is starved.
Verification: YAML parse; 3 behavior/contract tests; 91 focused workflow/motion tests pass; regex accepts matching PASS lines and rejects missing PASS/stale/prefix lines; existing motion scope checks preserved. No test thresholds, workflow triggers, pins or production behavior changed.

## Busch Microtronic local qualification — DONE candidate, 2026-11-25

Local qualification: 48 Microtronic checks (including 31 independently
manual-derived instruction vectors), adjacent CP1, perceived-brightness and
scheduled-gate controls, and public registration/control/export checks pass
155/155 with no skips. The new coarse/fine LED regression first failed on the
existing endpoint-only sampler and passed with the substep sample. Program
save/reload is covered; existing structural Build edits still reset live
device execution, as documented. Native firmware remains deferred.

Source implementation is complete as a candidate. Runtime and test bytes are
identical to the locally qualified `1d58edb6dd331fba9bc33f864a93f3aacacaaf9b`;
only this ledger changed afterward. Required exact-head hosted qualification,
upstream merge and Brickwright production adoption remain pending.

## xv6 two-disk browser profile — DONE candidate, 2026-12-01

Owner: Codex Media Lab continuation requested by CrispStrobe. Base:
`104231591e2bbb57a662b15154a5a62ed8f819ee`. Isolated worktree recorded
in the session. Implementation branch: `feat/xv6-browser-profile`.

Scope: a named 4 MiB xv6 path in the 386 adapter, with the established
Bochs firmware configuration and both raw ATA images, plus adapter tests.
Prove a stock shell and COM1 command through the public debug factory
against the reviewed Media Lab disks. Keep the existing CLI export probe
and its separate qualification lane unchanged.

Claim #821 landed first. Fifty adjacent adapter, ATA and AT machine tests
passed. The actual debug factory booted the downloaded Media Lab #93 disks,
delivered the COM1 command through the target and received the result through
the adapter callback. The profile does not need Node's Buffer global.

## xv6 adapter filesystem copy — IN PROGRESS, 2026-12-01

Owner: Codex Media Lab continuation for CrispStrobe. Base:
`d9f73c1207f9d9c16d2d10a9f4175e88a2068b8e`. Implementation branch:
`feat/xv6-adapter-filesystem-copy`.

Own the xv6 adapter's bounded copy of its second ATA disk and focused tests.
Keep the ATA master export contract and original raw filesystem extent.
Refuse copies during ATA transfers, and qualify a shell write, copy and fresh
shell readback through the public xv6 adapter against Media Lab's reviewed disks.

Claim #823 landed before source edits. The focused adapter, AT, ATA and HDD
export suite passes 62 tests. A live boot of the verified Media Lab disks
wrote a file over COM1, copied 512,000 bytes from the idle ATA slave, and
read the same file from a fresh machine using those exact bytes. The source
image retained its published hash.

## Spectrum snapshots through the shared media slot — DONE CANDIDATE, 2026-12-06

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-spectrum-snapshot.PCAnlT/board.
Base: 62d350531b9b7ae67e24059ba7a64d00ae2315f0. Implementation: fix/spectrum-snapshot-slot-dec6.
Scope: join the existing Spectrum SNA and Z80 loaders to shared machine media,
preserve the debugger's boolean contract, and qualify a cold OpenSE BASIC
restore through the same slot. Tape formats and application pins are separate.

The new slot tests reproduced “target takes no snapshots” before the fix.
After it, 43 focused checks passed and eight external-ROM checks were skipped.
The OpenSE BASIC Media Lab probe cold-restored both formats through the shared
slot, matched the saved screen, listed the saved program, then edited and ran
it without the TAP. The regression also verifies that a 128K Z80 image
refused on a 48K machine leaves the CPU and border untouched.

After the TZX change landed, the combined restore branch reproduced silent
acceptance of truncated compressed RAM on a live machine. It now validates
compressed RAM and each page's bounds before changing the guest. The combined
suite passed 53 checks with eight optional ROM cases skipped. A separate
run of the snapshot suites with the verified OpenSE BASIC ROM passed all 36.

## Spectrum 48K snapshot writer at the reset vector — DONE CANDIDATE, 2026-12-06

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-spectrum-save.8DjtQI/board.
Base: 6c5d72658983319fbebe10299be0b5504ca60e2a. Implementation: fix/spectrum-save-reset-vector-dec6.
Scope: the .z80 writer in src/zx-z80file.js and its round-trip tests. Keep
the shared snapshot loader and Brickwright's Controller download separate.

The new regression failed on the old writer and passes after the change.
The standard focused suite passed 29 tests with nine optional ROM cases
skipped. A separate snapshot suite passed all 26 tests using the published,
SHA-256-checked OpenSE BASIC ROM. A cold restore of an address-zero snapshot
booted OpenSE and reproduced all memory and the screen of an uninterrupted
boot. Two original-ROM tape/banner tests also reject OpenSE on the base, so
the OpenSE suite uses the snapshot and debugger fixtures that support it.

## Spectrum 128K SNA with bank 2 or 5 paged — DONE CANDIDATE, 2026-12-06

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-spectrum-sna128.uxagkV/board.
Base: 5c155b514d071a4f27ea6fc98ef49a4418bf140e. Implementation: fix/spectrum-sna128-aliased-bank-dec6.
Scope: 128K SNA writer and reader in src/zx-sna.js and focused format
round-trips. The shared media loader and the .z80 writer have separate lanes.

Both alias cases failed with RangeError before the fix. Each now saves all
eight RAM banks, rejects a trimmed image before changing the guest, and
cold-resumes an instruction sequence reading the restored upper window.
The 29 focused checks passed with eight optional ROM fixtures skipped.
The snapshot/debug subset passed all 27 checks with verified OpenSE BASIC.

## Spectrum 128K SNA through the shared media slot — DONE CANDIDATE, 2026-12-06

Owner: Codex Media Lab continuation. Worktree: /private/tmp/bw-spectrum-sna128-slot.HVQ8Af/board.
Base: 9591e49781634c70ed8a7947e3bcd96d99af23e9. Implementation: feat/spectrum-sna128-slot-dec6.
Scope: join both 128K SNA layouts to the snapshot dispatcher and qualify
the common machine-media slot and debugger paths. Stack on Board #847
and #849. The SNA codec and application pins have separate lanes.

The shared media slot and debugger also accept a caller's explicit format
when known. A real 49,179-byte Z80 file reproduced a silent SNA misread on
the automatic path. Both format regressions failed before the change.
Sixty focused tests passed with eight optional ROM fixtures skipped.


Both 128K layouts failed to load through the slot on the base. Both
now restore on the media and debugger paths and resume guest instructions.
A size-only dispatch also failed the equal-length Z80 control. Fifty-eight
focused tests passed with eight external-ROM checks skipped. All 41 snapshot
checks with the verified OpenSE BASIC ROM passed. A live 128K guest retained
PRINT 42 across a cold SNA restore via the media slot and then ran PRINT 87.
