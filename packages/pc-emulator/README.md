# Functional 386 PC

This ESM package runs the bw-board functional 386 Worker. It ships a
Node API, a browser Worker entry point and the `bw-pc-run` command.
Provide a BIOS and any additional local ROM or disk media.

## Install from a local build

From a bw-board checkout:

```sh
npm run pack:pc-emulator -- /tmp/pc-dist
```

From your own Node project:

```sh
npm install --offline /tmp/pc-dist/crispstrobe-pc-emulator-0.36.12.tgz
npm exec -- bw-pc-run --bios bios.bin --floppy disk.img --guest-ms 6000 --report state.json
```

Set `--rtc-utc 2024-02-29T12:34:56Z` to choose the CLI guest's starting
clock. The Worker and Node APIs accept the equivalent `rtcUnixSeconds`
option. The clock advances with simulated cycles, and Reset returns it to
the selected time. Omit the option for the machine profile's default.

## Browser player

From the project containing the installed package:

```sh
npm exec --offline -- bw-pc-serve
```

Open the printed loopback URL and select **Run demo** for an offline
AT/CGA guest that displays keyboard scan codes and echoes COM1 input. Reset
restarts the same demo. The CLI equivalent is `bw-pc-run --demo`.

To boot your own system, choose the local BIOS and optional
VGA ROM, floppy or ATA disk, then select **Boot**. Focus the display to
type into the PC. For a raw ATA image with a non-default layout, enter its
heads and sectors as `8x32` or `16x63`. The player calculates cylinders from
the file size. When the layout field is blank, reopening a player export
such as `386-hard-disk-8x32.img` restores its layout from the filename. In the VGA profile the **Boot order**
selector lets the BIOS try the hard disk before the floppy while both are mounted.
**Full screen** focuses the guest display and keeps background controls out
of the tab order. **Shift+Esc** releases guest keyboard focus and, in full
screen, moves focus to **Exit full screen**. Press **Esc** on that button
to leave full screen. The guest handles Num Lock and interprets the
numeric keypad separately from the dedicated cursor keys.
**Save floppy**
pauses the PC and downloads a copy once the drive is idle. **Save hard disk**
does the same for the ATA master. If a save is refused, the guest returns
to its prior run or pause state. Open **Change floppy**, choose an image and select
**Mount in A:** to change disks without rebooting. Use **Eject floppy** to
leave the drive empty. Save the current floppy first if you need to keep
its writes. The player pauses for the change and restores the previous run
state. The guest sees a disk-change signal. Reset keeps mounted disk images
and their committed writes. If a floppy or hard-disk write is still in
progress, finish it or explicitly allow discarding it before resetting.
The boot form still uses its
selected files. Select **Write-protect floppy** before booting or mounting
to make the guest see a read-only floppy for that mount. The CLI equivalent
is `--floppy-read-only` with `--floppy`. The original file stays on the host
and **Save floppy** can still export the mounted image. Use **New FAT12 floppy** with a
capacity of 360, 1200 or 1440 KiB to create an empty DOS data disk in drive A:
during a session. The CLI option `--blank-floppy 1440` creates the same kind
of disk. Use `--save-floppy FILE` to export it after running the guest. To
copy files into the new disk, choose **Files for new floppy** in the player
or pass `--floppy-file FILE` once for each file in the CLI. Use short DOS
names such as `HELLO.BAS`. Files go into the root directory under their
uppercase 8.3 names. Duplicate and oversized inputs are rejected before
replacing the mounted disk. Use **Browse files** to capture an idle floppy
and choose **Download file** to export an individual root file with an ASCII
DOS short name. Browse again to see later guest writes. **Save floppy**
exports the full disk, including folders and long-name entries. After a guest
writes to a floppy, the player asks you to use **Save floppy** or check
**Allow discarding unsaved floppy writes** before changing disks or booting
another guest. A write in progress also guards a new boot before its first
sector commits. New writes require a fresh decision. A pending or unsaved
ATA write also guards a new boot. Finish the guest's disk activity and
use **Save hard disk**, or explicitly allow the hard-disk writes to be
discarded. If a replacement fails during media setup or Worker startup,
the player restores the current guest's run or pause state and retains
its console and mounted disks. Use **Cancel boot** while the player is starting
to stop reading local media or stop the replacement Worker. The current
guest returns to its previous run or pause state. Use **Speed** to run at
0.5×, 1×, 2× or 4× the guest's simulated clock rate. Pacing follows elapsed
display time and caps work after delayed frames. Before booting, choose
**Execution → WASM blocks (experimental)** to try acceleration on eligible
32-bit code. The same opt-in is available as `--native-blocks` in the CLI
or `nativeBlocks: true` in the Worker API. 16-bit guest code still executes
in the interpreter. Open **Execution statistics** below the screen to see
how many steps ran in WASM since boot or Reset. Use `--report FILE` for the
same counts and wall-clock measurements in the CLI. ATA disk export is
available with either setting.
After a busy-drive refusal, resume to let
the guest finish its transfer and try again. The copy needs WebCrypto, which
is available when the player is served over HTTPS or loopback HTTP. The serial
panel shows recent COM1 output. Enter an ASCII line and select **Send
line** to send up to 128 characters followed by carriage return. The player
retries when the receive buffer is full. Pause holds pending bytes until
the guest resumes, and **Discard queued input** drops bytes still waiting
to be sent. Reset and
boot start with an empty input queue. In the VGA profile, move or click over
the display to send relative PS/2 mouse input to the guest. Starting in 0.35.1,
a refused mouse packet leaves newer motion and button events queued. Version
0.35.2 also retries a packet when the 8042 queue is temporarily full, so
a quick click keeps its press and release in order. Version 0.35.4 splits
large movements into several PS/2 packets and keeps their unsent motion
ahead of later clicks within the bounded input queue. A guest that selects
PS/2 Remote Mode can poll the accumulated motion and current button state
with Read Data (0xEB). The mouse sends no unsolicited movement packets
in that mode. Disabling automatic reports in Stream Mode (0xF5) also leaves
motion available to Read Data. An input call can succeed when a sample
is saved for polling, even while the 8042 output queue is full.
Stream packets follow the PS/2 scaling curve when the guest
selects 2:1 scaling (0xE7). Read Data continues to return raw mouse counts.
Guests can also use PS/2 Wrap Mode (0xEE) to test whether bytes are echoed.
Reset Wrap Mode (0xEC) restores the prior Stream or Remote Mode.
[PS/2 device command reference](https://www.infineon.com/assets/row/public/documents/30/396/infineon-ps2d-001-13681-software-module-datasheets-en.pdf#page=14)

On macOS, run the installed browser player probe from the bw-board checkout
while the installed package is being served. Pass `--port 8000` to choose
the port in this example:

```sh
swift test/packaging/pc-player-webkit.swift http://127.0.0.1:8000/player/
```

Append `--ata-only` to run the ATA export, reopen, and boot-order checks
without the other player scenarios. Both modes run without a window.
On a busy Mac, set `BW_PC_WEBKIT_TIMEOUT_SECONDS=300` for more time
(the default is 120). A failure reports the last check reached and the
time spent in that check and in the full run.

For touch devices or pasted commands, open **Type into guest** beneath the
screen. **Type** sends up to 63 printable ASCII characters as US-position
keystrokes. **Type + Enter** adds Return. Esc, Tab, Backspace and the
arrow buttons also send PC key press and release events. The guest's own
keyboard layout and Caps Lock still apply.

## Node API

```js
import {readFile} from 'node:fs/promises';
import {createNodePc} from '@crispstrobe/pc-emulator/node';

const pc = await createNodePc({
    media: {bios: await readFile('bios.bin'), floppy: await readFile('disk.img')}
});
try {
    await pc.resume();
    const update = await pc.advance(10_000_000);
    if (update.serial) process.stdout.write(update.serial);
    console.log(await pc.snapshot());
} finally {
    pc.close();
}
```

Await each Worker command before issuing another. Each advance accepts up
to 10 ms of simulated time. The `timeNs` field is a bigint. Supply
`{signal}` as the second argument to abort an owned Worker.

For browsers, serve the installed directory as static, same-origin files
and import `createI80386Worker` from its `src/i80386-worker.js`. Bundlers
with module Worker support can use the package's root export. Preserve the
relative `src` and `wasm` directories when serving the files. Both entry
points use the same commands and result types.

Version 0.10 qualifies the functional 386 interface. The package supplies no
guest media. See the [headless runner guide](https://github.com/CrispStrobe/bw-board/blob/master/docs/PORTABLE-386-PC-RUNNER.md)
for CLI input timing, display and floppy capture.

## Offline vendoring

Pin the archive digest separately. After extraction, run
`shasum -a 256 -c SHA256SUMS` in the package directory to check its files.
Keep LICENSE, LICENSE-MIT, NOTICE.md and source notices with the package.
The internal inventory alone cannot authenticate a download.
