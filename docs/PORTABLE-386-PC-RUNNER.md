# Headless functional 386 PC

Run the 386 machine from a local checkout with Node.js. The command uses the
same functional Worker as CrispWright. It accepts media supplied by the
caller and starts with the normal x86 reset vector. Run
`npm run pc:run -- --demo --serial-in 4:88` for a media-free AT/CGA demo
whose guest echoes the COM1 byte. The player's **Run demo** button boots the
same original ROM and displays keyboard scan codes in CGA text.

```sh
npm run pc:run -- --profile freedos-vga \
  --bios roms/free-at-bios/BIOS-bochs-legacy \
  --vga-rom roms/free-at-bios/vgabios-lgpl.bin \
  --floppy disk.img --guest-ms 6000 \
  --screen screen.ppm --save-floppy disk-copy.img --report state.json
```

The `at` profile is the default and has a CGA display. The `freedos-vga`
profile adds the VGA configuration and permits a VGA option ROM. BIOS and
disk files stay on the host. A raw hard disk defaults to 4 heads and
17 sectors. Use `--ata-layout HEADSxSECTORS` for another known layout. The
runner infers cylinders from the file size and rejects a partial cylinder.
In the VGA profile the explicit layout is also provided to the BIOS. Use
`--boot-order disk-first` to try the ATA disk first in the VGA profile.
The default is `floppy-first`. Both orders allow the BIOS to try the
second device if the first fails to boot. The floppy copy reflects guest writes and opens a new
file. Use `--save-hdd FILE` to pause and copy the idle ATA master after
execution. An in-progress transfer fails the export. Existing output paths
and source media are protected from overwrite.

Use `--key 2000:0x1c --key 2020:0x9c` to send Enter press and release
scancodes after boot. Use `--serial-in 500:65` to send a byte to COM1. Input
times are simulated milliseconds since reset. The Worker admits each input
at the first reached slice boundary, and reports a refusal if its device
cannot accept the byte. Keyboard events at a shared timestamp are delivered
before serial events. COM1 output goes to stdout as raw bytes. Redirect it
to a file if the guest emits binary output.

`--guest-ms` limits simulated time. The final time can cross the boundary
by an execution quantum. The wall deadline applies to the Worker. A deadline,
invalid media, a refused input or a reported serial overflow exits with an
error. The state report includes the actual guest time, final registers and
stop reason. The execution report includes the selected backend, actual
WASM work, wall time from resume through final snapshot, and simulated time
divided by that wall time. Media loading and output-file writes are outside
the timed run. An available frame is written in binary PPM format.

Run the fixture and the adjacent Worker contracts with:

```sh
node --test --test-concurrency=1 test/i80386-pc-run.test.mjs \
  test/i80386-worker.test.mjs test/i80386-worker-session.test.mjs
```

## FreeDOS prompt qualification

The functional 386 cold-boot check uses the vendored Bochs BIOS and VGA
option ROM and the original FreeDOS 1.4 1.2 MB boot floppy. It declines
the installer, waits for `A:\>`, then runs `DIR C:` against a generated
FAT16 disk. The guest lists `CMOUNTOK.TXT` and returns to the prompt.

```sh
WRITE_RECEIPT=0 FREEDOS_IMAGE=/path/to/120m/x86BOOT.img \
  node scripts/run-i80386-free-bios-freedos.mjs
```

The `PROMPT` line reports the first screen sample showing the DOS
prompt and the elapsed wall and host CPU time since reset. In two
December 16 runs it appeared after 40,750,000 emulator steps, in
21.2–25.8 seconds of wall time and 19.3–20.2 seconds of host CPU time.
Both runs returned to the prompt with the FAT16 listing complete at
45,800,000 steps. These timings apply to the headless functional check
with that media and firmware. See the [earlier source-bound FreeDOS
receipt](receipts/2026-09-28-i80386-free-bios-freedos.json) and the [wired
386DX boot notes](I80386DX-BOOT-CPU.md#relocating-a-boot-sector-and-probing-a-raw-diskette).

For interactive DOS, use the functional AT/VGA profile. Use the wired
board when diagnosing CPU, memory, or peripheral pins. Its boot time
counts individual bus phases and needs a separate measurement from
reset to the same prompt. The experimental WASM blocks accelerate
eligible 32-bit code. The real-mode FreeDOS bootstrap still runs
through the interpreter.

## Independent install

Build the versioned ESM package with `npm run pack:pc-emulator -- /tmp/pc-dist`.
The tarball includes the same CLI, a Node API, a browser Worker entry point,
TypeScript declarations and the optional WASM modules with their source.
No firmware or disk images are included. Run
`npm run test:pc-emulator-package` to verify an offline installation in a
separate project.

Version 0.2 adds a static player at `player/` in the installed package. It
runs the same Worker with local BIOS and disk files, a canvas display, keyboard
input, COM1 output and floppy export. Version 0.3 adds ASCII line input
to COM1 and retries full-buffer refusals from the Worker. Version 0.4 adds
PS/2 pointer input for VGA guests. Version 0.5 adds ATA master export to the
player, Worker API and CLI. Version 0.6 supports explicit raw ATA layouts. Support for other
PC generations, native installers and registry publishing remain open.


Version 0.9 adds `bw-pc-serve` to launch the installed browser player on a
local port. Version 0.10 adds optional ASCII text entry and navigation buttons
through the guest's keyboard controller. Version 0.11 adds live floppy
replacement in drive A: through the browser player and Worker API. The
Worker requires a paused target and refuses to replace media during
floppy I/O. Version 0.12 adds ejection through the player and Worker
API. Reset clears unfinished floppy controller commands and transfers
while retaining the drive's current media. Version 0.13 adds per-mount guest
write protection to the browser and Worker. Use `--floppy-read-only` with
`--floppy` in the headless runner. Version 0.14 creates empty FAT12
floppies at 360, 1200 and 1440 KiB in the player or with `--blank-floppy KIB`
in the CLI. Version 0.15 adds optional files to the new floppy before
mounting. Use **Files for new floppy** or repeat `--floppy-file FILE`
with `--blank-floppy`. Files keep their bytes and use DOS short names
in the root directory. Version 0.16 adds **Browse files** and
**Download file** in the player for regular root files with ASCII DOS short
names from an idle FAT12 disk snapshot. Version 0.17 tracks floppy writes
and guards replacement, ejection and new boots in the player until you
download the latest revision or allow it to be discarded. Version 0.18
also protects pending and unsaved ATA writes when starting a new guest
in the browser player. Version 0.19 keeps the current guest available until a
replacement Worker starts successfully. A failed setup restores the existing
guest's run or pause state and keeps its media. Version 0.20 adds
**Cancel boot** during local media reads and Worker startup. Version 0.21
adds elapsed-time pacing and a 0.5×–4× speed selector to the browser
player. Version 0.22 fixes breakpoint delivery after an opt-in native
block returns to the address where execution resumed. In the debugger's
execution loop, 16-bit guest code goes directly to the interpreter.
Version 0.23 adds browser and CLI opt-ins for WASM blocks and supports
idle ATA master exports during a paused WASM session. Version 0.24 adds
**Execution statistics** to the player and execution measurements to
the CLI's JSON report. WASM step counts include batched REP iterations
and reset when the player resets the guest. Version 0.25 reads mapped option ROM, BIOS
and extended RAM pages directly after resolving A20 and reset aliases.
Reads in the VGA aperture, MP tables and memory-mapped device windows
keep their existing device decoding. Version 0.26 invalidates cached WASM
decode misses after a guest writes to their mapped code page. A program
that replaces code in place can use the new instructions in a WASM batch
on its next visit. Version 0.27 also retries cached decode misses when the
guest remaps that address. Concurrent starts share the board's WASM RAM
initialization, and a failed WASM asset read or compilation can be retried.
Version 0.28 lets a supported load retry WASM admission after the interpreter
fills its data translation or an operand moves to an eligible page. The
decoder still leaves page walks and faults to the interpreter. Version
0.29 also extends a cached block when a later read becomes eligible and
the preceding instructions preserve its address registers. Refreshing a
cached block reuses its slot at cache capacity. Version 0.30 uses
immediate and register MOV instructions to select the RAM page for a later
load in the same block. Version 0.31 extends that projection to
`LEA` and immediate `ADD`, including scaled indexes and 32-bit wraparound.
Version 0.32 also projects immediate `AND`, `OR`, `SHL` and `SHR`,
including shifts with wrapped counts. WASM checks the actual address
at execution time.
[Microsoft FAT specification](https://www.pcjs.org/documents/papers/microsoft/MS_FAT_OVERVIEW_103-2000-12-06.pdf)

Version 0.33 validates each RAM read window once per batch for loads
that use the same linear page and segment. Each load checks its own
effective address and width. Distinct linear aliases and DS/SS views
keep independent guards.

Version 0.34 leaves a prepared block in the WASM instruction buffer
between successive batches. Switching programs or using another loader
on the same memory invalidates residency. The dispatcher still validates
code and RAM, updates CPU state and respects event deadlines on every
batch.

Version 0.35 keeps the cumulative CPU cycle counter in JavaScript and
accounts for each retired instruction or REP iteration from the batch
result. WASM acceleration continues across the previous 32-bit counter
limit. Board cycles and event deadlines keep the same accounting.

### Experimental 32-bit WASM dispatch

Choose **Execution → WASM blocks (experimental)** before booting a guest,
pass `--native-blocks` to the CLI, or pass `nativeBlocks: true` to the
Worker API. The dispatcher can batch eligible 32-bit code and falls back
to the interpreter at debugger, interrupt and device boundaries. The CLI
and browser player default to the interpreter. Both backends copy the ATA
master only while the guest is paused and the disk is idle.

On an Apple Silicon Mac with Node 26.4.0, the paged MOV/CMP/JNZ loop in
`test/i80386-native-dispatch.test.mjs` measured a median of 0.63 million
instructions/s interpreted and 15.65 million instructions/s with WASM.
Seven samples per mode ran twenty 10 ms guest slices each after warm-up.
Both modes finished with the same PC and cycle counts. The host was
busy and timings varied widely. This loop measures a favorable 32-bit
case and does not estimate DOS, BIOS or boot performance.

The CLI's 500 ms protected-mode loop from
`test/fixtures/i80386-protected-loop-rom.mjs` measured 0.64× real time
interpreted and 2.08× with WASM, using the median of three alternating runs
per mode on the same Mac. Each WASM run counted 499,247 accelerated steps.
Final CPU registers matched across all six runs. This measurement includes
the Worker round trips and applies to this fixture.


A 400,000-step synthetic run that replaced an interpreted loop with
WASM-eligible code increased its WASM coverage from about 266,250 to
399,448 steps, with matching final registers. The median wall time
was 71.4 ms before the cache fix and 9.6 ms after it. An unpatched
interpreter-only control under the WASM dispatcher measured 148 ms
and 158 ms with wide sample variation. Both comparisons used seven
alternating samples through the in-process functional target.

A 400,000-step loop starting with a warm code page and a cold data page
used about 266,246 WASM steps before the data admission fix and 399,443
after it. The loop ran MOV EAX,[ESI], CMP and JNZ on a mapped RAM
operand. Median wall time for seven alternating in-process samples
was 272.3 ms before and 31.6 ms after, with identical final registers.
Sample timings varied widely on the busy host.

A 400,000-step loop with MOV ECX and NOP before its initially cold
memory read used about 159,896 WASM calls with the split blocks and 6,696
with block recovery. Median wall time for seven alternating in-process
samples went from 91.7 ms to 44.7 ms. Final registers and cycle counts
matched. WASM executed about 399,488 steps before and 393,516 after the
change, with the remaining steps using the interpreter at slice and
device deadlines. Timings varied on the busy host.

A 400,000-step loop alternating loads from two RAM pages after MOVs to
ESI kept 399,547 steps in WASM in both builds. Selecting the load window
from each preceding MOV reduced WASM calls from 199,981 to 12,628.
Median wall time over seven alternating samples fell from 183.3 ms to
29.5 ms, with identical final registers and cycle counts. The measurement
covers this synthetic loop through the in-process functional target.

A 400,000-step loop alternating loads whose addresses use LEA and ADD
reduced its WASM calls from 171,446 to 11,871. The median of seven
alternating in-process samples fell from 148.2 ms to 29.8 ms, with identical
final registers and cycle counts. The benchmark covers this synthetic loop.

A paged loop that masks an address and sets bits to visit two RAM pages
took a median of 188.32 ms with 0.31 and 47.79 ms with 0.32. For 400,000
steps across seven paired runs, WASM batches fell from 150,000 to 6,667.
The final CPU state and cycle counts matched in every pair. This
synthetic case measures 32-bit data-read batching.

A 2.4-million-step loop with six loads from one data page per iteration
took a median of 214.71 ms with 0.32 and 145.66 ms with 0.33 over nine
alternating pairs. Both versions ran 40,067 WASM batches with matching
final CPU state and cycle counts. Host load varied during this
synthetic measurement.

For a three-instruction protected-mode loop with a three-instruction
dispatch budget, 0.34 copied the prepared program 203 times across
100,000 WASM batches. Version 0.33 copied it once per batch. Short
blocks around device deadlines account for the remaining copies.
Final CPU state and cycle counts matched across nine 1.5-million-step
timing pairs. Wall timings varied substantially under host load.

With the CPU counter seeded at 2³² − 2, the 360,000-step paged
MOV/CMP/JNZ loop ran entirely in the interpreter on 0.34. Version 0.35
retired 359,512 of those steps in 11,248 WASM batches. Median wall time
across seven paired runs fell from 2.36 s to 50.45 ms, with identical
final CPU state and cycle counts. The same loop from a zero counter
retired 359,512 WASM steps on both versions. These are synthetic
measurements on a busy Apple Silicon host.

### Interpreter ROM and RAM read throughput

A paired Node 26.4.0 benchmark on an Apple Silicon Mac used the functional
VGA profile and the ordinary interpreter. Medians over seven alternating
200 ms guest runs per mode were 1.99 to 2.38 million completed CPU steps/s
for a 16-bit MOV/CMP/JNE loop in BIOS ROM, 1.94 to 2.05 million for a
16-bit load/INC/store loop in BIOS ROM accessing low RAM, and 1.16 to
1.30 million for the paged 32-bit protected-mode loop. Both builds reached
the same registers, RAM value and simulated cycle counts. These short
fixtures varied in wall time and measure interpreter throughput only.

### BIOS layout check

The authored `test/fixtures/pc-ata-layout-boot.asm` fixture queries the
layout with BIOS INT 13h and reads a marker from cylinder 0, head 1,
sector 1. Assemble it with NASM for the requested `HEADS` and `SECTORS`
(default 8 and 32), then put the resulting sector at the beginning of a
raw image. Put byte `0x5a` at offset `SECTORS * 512`. Boot in the VGA
profile with the Bochs BIOS and the same `--ata-layout`. The fixture emits
`+` on COM1 after both checks succeed. The qualified cases used six cylinders,
tested 8x32 and 16x63, and booted a saved 8x32 copy again.


### Boot priority check

Run `node --test test/packaging/pc-boot-order-bios.mjs` to boot authored
floppy and ATA sectors through the same Bochs BIOS. The test checks the
default, both explicit orders, and fallback with an absent or unbootable
preferred disk.
