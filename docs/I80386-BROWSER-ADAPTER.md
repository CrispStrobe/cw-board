# Experimental 80386 browser adapter

External licensed-guest notes and historical context are retained in the [private documentation archive](https://github.com/CrispStrobe/brickwright-firmware-private/tree/master/public-documentation-archive/2026-10-04). Public examples and instructions use freely licensed or freeware software.

`createDebugTarget('i80386', opts)` is the browser-facing entry point for the
opt-in AT machine. It returns the same `{ target, adapter }` shape as the other
debug targets. The target exposes `video()` and `keyIn()` so the existing
`VdpScreen` in the circuits/widgets/code surface can render the guest VGA frame
and route IBM PC set-1 keyboard events through `target.keyIn()` (or the adapter's
`sendScancode()`). `MediaPanel` receives its slots from
`describeMedia('i80386')` and can load BIOS, VGA ROM, ATA/floppy bytes, and a
DOSBox config.

The browser media slots load the AT BIOS at
both F0000h and the high reset alias, the VGA option ROM in C0000h–C9FFFh
(40KiB, including the 38,400-byte Bochs ROM), a type-1 306×4×17 HDD, and an
80×2×15 1.2MB FreeDOS floppy. The floppy loader also accepts 360KB 40×2×9
images and copies input bytes before the guest can write them. Apply all four
media slots, reset the machine, then run it through the target. The preset is
opt-in; the generic 386 target still uses the smaller CGA board. The named browser preset also enables the 8042 PS/2 auxiliary mouse and
advertises it in CMOS equipment byte 14h; `adapter.mouseIn({dx, dy, buttons})`
delivers a packet only after guest software enables mouse reporting. The
exported AT/VGA machine profile used by CLI probes, and smaller defaults,
remain mouse-disabled. The browser preset sets Bochs-compatible CMOS boot order A: then C: while
retaining the IBM type-1 fixed-disk geometry; this boot-order byte is outside
the CMOS checksum range.

The adapter's synthetic all-media test establishes ROM placement, FDC/HDD
attachment, reset, keyboard delivery, and the VGA frame surface. The
[headless browser-target FreeDOS receipt](receipts/2026-09-28-i80386-browser-target-freedos.json)
then boots the pinned external FreeDOS floppy with vendored LGPL firmware via
`createDebugTarget`, `applyMedia`, `target.runFor`, `target.keyIn`, and
`target.video`. Its 45.8-million-step settled A: prompt and C: directory
screen exactly match the ordinary CLI receipt. The Lite Machine Manager now
exposes the named `freedos-vga` profile and accepts its floppy, hard disk,
BIOS, and VGA ROM slots. A real Chromium run with the pinned FreeDOS 1.4 floppy
and type-1 FAT16 hard disk reached the installer question, accepted physical
keyboard input through the Widgets canvas, returned to `A:\>`, and displayed
`dir c:` with the hard-disk marker. This proves the GUI media, video, and
keyboard path for that bounded run. The optional real-media acceptance script
is in the Lite repository; the media and screenshots remain external.

No original broader game file is bundled here; this is one bounded GUI run. Generic DOSBox `imgmount -size` CHS is handled by the CLI AT parser but is not
yet honored by the browser adapter,
which infers 4 heads and 17 sectors; the pinned short-demo HDD has that CHS.

The named `freedos-vga` preset is available through `createDebugTarget('i80386', {profile: 'freedos-vga'})`. It exposes AT BIOS, VGA ROM, hard disk and floppy media slots, VGA video, Set-1 keyboard and the opt-in PS/2 auxiliary mouse. Apply all required media, reset, then run. A disk configuration import and a local media-slot upload are different frontend actions; see [the loading guide](X86-LOADING-GUIDE.md) for the inspected GUI controls and format boundaries. Guest initialization is required before mouse packets are accepted.

The profile remains explicitly experimental. No production machine default is
changed, and checkpoint support is still refused by the 386 machine until its
architectural state is covered.

DOSBox configs are handled declaratively by `parseDosboxConfig()` and
`resolveDosboxMedia()`. `mount` of a host directory is reported as a refusal;
`imgmount` and `boot` names resolve only against files the host supplied. The
browser never executes `autoexec` commands. Primary HDD `imgmount 2` is
resolved as drive C; `boot -l c` selects that drive rather than naming another
image. Conflicting mounts for the same drive are refused.

## Persistent functional PC worker

The opt-in `cw-board/i80386-worker.js` entry owns a functional 386
machine in one module worker. The caller supplies structured-cloneable
adapter options and may supply the standard media slot bytes. The
worker keeps CPU, RAM, ATA/floppy, and video device state between slices.

```js
import {createI80386Worker} from 'cw-board/i80386-worker.js';

const pc = await createI80386Worker({
  profile: 'freedos-vga',
  media: {bios, 'vga-rom': vgaRom, floppy}
});
try {
  await pc.resume();
  const update = await pc.advance(5_000_000);
  // update.registers and update.status describe this slice's stop point.
  // update.frame is present on the first video read and when video changes.
  await pc.pause();
} finally {
  pc.close();
}
```

Await one command before sending another. Each advance is capped at
10 ms of simulated time, which is independent of host wall time.
Keyboard and serial inputs, code breakpoints, and reset run between
slices. RAM stays in the worker and passive debugger reads are capped
at 4 KiB per request. A reply can include up to 4 KiB of new serial
output plus a count of any bytes dropped. Pass `{video: false}` to
skip video work for a slice.

Pass an `AbortSignal` as the second argument's `signal` option to tie the
worker to a project or Controller lifetime. Aborting closes the worker
and rejects an outstanding command, including initialization.

Read `inputCapabilities` before offering keyboard or PS/2 controls. A
slice can take up to 64 ordered `{kind: 'key', byte}` or
`{kind: 'mouse', dx, dy, buttons}` events via `advance(ns, {inputs})`.
It reports `acceptedInputs` for the prefix delivered to the guest. Keep
the suffix in order and retry it after the guest drains the controller
queue. `sendSerial(byte)` remains a separate byte-level UART command.

Snapshots include the guest's `timeNs` and the debugger's last halt
reason. `captureFloppy()` exports a copy when the FDC is idle. It
preserves the mounted disk's worker-owned bytes.

This is a forward-execution API. Existing consumers of
`createDebugTarget` keep their synchronous API until they opt in.
The worker uses the same interpreter and optional native-block
dispatcher as the direct functional target. The wired breadboard
continues to use its phase-level solver.

### Frame-driven sessions

`cw-board/i80386-worker-session.js` combines worker slices for a host frame
and publishes one update. A 60 Hz host can call `session.pump()` each frame
without piling up execution requests. The session owns the worker, queues
keyboard and mouse input in order, and sends only the admitted prefix each
slice. A queued Pause takes effect after the current slice. Reset drops
the previous guest's input and display. `stepInstruction()` uses the real
debugger's one-instruction stop and reports its registers and halt reason.

`node scripts/run-i80386-worker-freedos.mjs /path/to/x86BOOT.img` exercises
this session with the official FreeDOS 1.4 1440 KiB floppy, the bundled Bochs
BIOS and VGA BIOS, and a real Node worker. The probe checks the input
hashes, declines the installer, types `DIR` through the emulated keyboard,
and requires a directory listing before pausing the guest.

The headless run on macOS reached the A: prompt, listed `KERNEL.SYS` and
the other floppy entries, and paused with 807,936 bytes free shown on the
screen. The probe took 95.45 s of host time and 44.56 s of guest virtual
time, including BIOS boot, the installer dialog and directory output.

### FreeDOS worker profile on macOS

Run the headless floppy probe with Node's `--cpu-prof` and an explicit
`--cpu-prof-dir`. Use the worker-thread profile and exclude its idle samples.
In the baseline `d822f190` run, 65% of the worker's active samples were in
the 386 interpreter and 14% in the AT machine. Individual hot spots included
instruction dispatch (16%), segment checks (9%), physical reads (5%), and
rollback capture (3%). Worker-side `postMessage` accounted for about 1%.
The profiled run took 32.92 seconds of host wall time for 44.56 seconds of
guest virtual time on this Mac. The earlier 95.45-second run used the same
base revision and guest workload under different host conditions.

The frame session skips register capture for intermediate slices. Consumers
that only render Controller output may also request
`session.pump(undefined, {registers: false})`. Breakpoint and other debugger
halts still include register state. The ordinary native block dispatcher
refuses 16-bit code, so these changes do not accelerate the core
instruction path used by most of FreeDOS.

The snapshot change reproduced the same directory listing, 44 video
updates, and 44.56 seconds of guest time. It used 18.35 seconds of process
CPU, within the two unchanged runs' 17.99–18.99-second range. The experiments
that reused rollback state or specialized byte reads did not lower this
workload's measured process CPU, so the interpreter changes were dropped.
