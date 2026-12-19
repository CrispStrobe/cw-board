# Acorn Electron devices for an NMOS 6502 subroutine

Pass a machine to the [bounded guest](NMOS6502-GUEST.md). The machine
owns its devices and uses the same private memory as the CPU. Keep the
machine across calls so the screen, keys and clocks persist.

```js
import {createElectron, electronSpan} from 'cw-board/electron.js';
import {createNMOS6502Call} from 'cw-board/nmos6502-guest.js';

const machine = createElectron();
const {memory} = machine;
memory.set([0xa9, 255, 0x8d, 0, 0x30, 0x60], 0x2000);
const cpu = createNMOS6502Call({machine, memory, pc: 0x2000,
  executable: [[0x2000, 0x2006]]});
cpu.step();                         // LDA #255
const {writes} = cpu.step();         // STA $3000
const frame = machine.snapshot();
console.log(electronSpan(frame, writes[0].address)); // {x: 0, y: 0, width: 8}
console.log(frame.pixels.slice(0, 8)); // eight white pixels
cpu.run();                           // RTS
```

## Live keyboard polling

An interactive debugger can opt into `cooperative: true` on a machine-backed
NMOS call. Issue a bounded batch of steps, then yield to the browser or
worker host. Renew only when the host requests another batch. The following
example waits for A, including across repeated 2,000-instruction slices.

```js
const machine = createElectron();
const {memory} = machine;
machine.write(0xfe05, 8);
// LDA $AFFF, AND #4, BEQ back to LDA, RTS
memory.set([0xad, 0xff, 0xaf, 0x29, 4, 0xf0, 0xf9, 0x60], 0x2000);
const cpu = createNMOS6502Call({machine, memory, pc: 0x2000,
  executable: [[0x2000, 0x2008]], cooperative: true, maxInstructions: 2000});

function onHostTick(keys) {
  machine.setKeys(keys);             // [] until A is held, then [-66]
  cpu.renew();
  for (let i = 0; i < 2000; i++) {
    const {after} = cpu.step();
    if (after.done) return after;     // stop requesting ticks
  }
  return cpu.snapshot();
}
```

The host alone has `renew()`. It replaces the remaining step allowance
with `maxInstructions`, preserving registers, stack, RAM, device state and
cumulative step and cycle counts. Calling it twice grants one batch.
Exhausting the allowance raises LIMIT before the next instruction.
The host may renew after that stop. Renewing after RTS raises RETURNED.

`run()` always checks the original per-call limit against total retired
instructions, including earlier debugger steps. Calling `renew()` from its
observer raises BUDGET. Ordinary calls omit the method entirely.

## Display

`createElectron({memory, mode, keys})` defaults to a new 65,536-byte array,
mode 0 and no keys held. An existing array retains its contents. RAM
covers $0000–$7FFF. Above RAM the bus returns $FF and ignores writes
except for the keyboard, ULA and IRQ vector described below. Use `read`
and `write` for bus accesses. Array locations in $FE00–$FEFF record the
last handled write to that address for the debugger.

| Mode | Base | Width × height | Pixels per byte | Logical colours |
| --- | --- | --- | --- | --- |
| 0 | $3000 | 640 × 256 | 8 | 2 |
| 1 | $3000 | 320 × 256 | 4 | 4 |
| 2 | $3000 | 160 × 256 | 2 | 16 |
| 3 | $4000 | 640 × 250 | 8 | 2 |
| 4 | $5800 | 320 × 256 | 8 | 2 |
| 5 | $5800 | 160 × 256 | 4 | 4 |
| 6 | $6000 | 320 × 250 | 8 | 2 |

- `setMode(n)` selects a mode, restores its start address and palette,
  and clears its RAM. `clear(logical = 0)` fills the current video region.
  `plot(x, y, logical)` and `point(x, y)` operate on logical pixels with
  the origin at top left. In modes 3 and 6 each eight-line block is
  followed by two blank lines. A blank or out-of-range point reads as −1.
- `snapshot().pixels` is a fresh row-major Uint8Array of physical colours
  (red bit 0, green bit 1, blue bit 2). Use `setColour(logical, physical)`
  to change a palette entry or `resetPalette()` for defaults. Flashing
  colours stay at their first phase. The current registers and RAM decode
  the whole frame at the stop. There is no raster history.
- `electronAddress(frame, x, y)` and `electronSpan(frame, address)` convert
  between pixels and video bytes. Both accept the live machine or a
  snapshot, and return null for invisible locations.

## Registers and timing

The ULA registers repeat every 16 bytes throughout page $FE.

| Address | Effect |
| --- | --- |
| $FE00 | Read latched display-end (bit 2), real-time clock (bit 3) and overall IRQ (bit 0). Write the enables in bits 2 and 3. |
| $FE02, $FE03 | Low and high bytes of the screen origin shifted right once. The display steps in 64-byte units, clamps origins below the mode base and wraps at $8000. |
| $FE05 | Write bit 4 to acknowledge display-end or bit 5 for the clock. Select a page with the low nibble. Pages 8–11 require bit 3 set to change page. |
| $FE06 | Write the tone counter S. For S from 2 to 255 the frequency is 31,250 / (S + 1) Hz. Values 0 and 1 hold the output steady. |
| $FE07 | Bits 3–5 select mode 0–6 while retaining memory, origin and palette registers. Bits 2–1 select sound when set to 01. |
| $FE08–$FE0F | Active-low palette register pairs. The first pair suffices in two- and four-colour modes. |

`setKeys([-66, -99])` holds A and Space together. `keyDown(-66)` tests A.
With page 8 or 9 selected, a read from $8000–$BFFF combines the four
row bits of all columns selected by low address lines. A appears at
$AFFF bit 2 and Space at $BFFE bit 3. Page 10 is initially selected.

`snapshot().sound` includes frequency, enable, divisor, square-wave edge
count and level, and up to 256 recent control changes with cycle stamps.
Writing the counter restarts its half-period. A counter expiry toggles
the level once, so two expiries make a full audio period. For example,
S=70 produces about 440.14 Hz. The host handles audio playback.

The guest advances devices after each instruction, service and IRQ.
Use `advance(n)` for extra waits. Each nominal 2 MHz tick is one guest
cycle. A 40,000-tick field latches a clock event at tick 12,800 and a
display event at tick 32,768 (32,000 in modes 3 and 6). These are
deterministic teaching timings. RAM contention, individual bus-cycle
timing, interlace and firmware costs are outside the model.

A pending enabled IRQ with I clear takes one debugger step and seven CPU
cycles. The guest maps $FFFE/F directly to the little-endian IRQ1V pointer
at $0204/5. Install a handler inside executable RAM before enabling IRQs.
Save any registers used, acknowledge the source and use RTI. A missing
handler raises IRQ. A handler that repeatedly returns without clearing the
source consumes the same instruction budget as the main routine. Services
can still model MOS calls. No firmware, cassette, expansion devices,
NMI or boot sequence run in this profile.

## Verification and references

Run `node --test test/electron*.test.mjs`. The standalone checks include
every displayed byte in the seven default layouts, all 54 keyboard
switches in each page, tone edges and an interrupt returning to the caller.
Four more checks use a [data-only recording](../test/fixtures/electron-reference.json).

### Repeat the external reference run

On 11 December 2026, two runs of [this probe](../scripts/electron-reference.mjs)
on Node 24 produced identical records. Supply a separate LF checkout of
[ElkJS ff123355](https://github.com/dmcoles/elkjs/tree/ff123355407f79a91f808e31222dcca5d51ea87f)
with the corresponding OS and BASIC II images. The probe verifies SHA-256
digests before loading the external code in a one-shot Node process.
Ordinary tests and application builds use no external emulator or ROM.

```sh
node scripts/electron-reference.mjs /path/to/elkjs > /tmp/electron-observed.json
cmp /tmp/electron-observed.json test/fixtures/electron-reference.json
node --test test/electron*.test.mjs
```

- The probe types and runs an inline assembly listing. With mode 0
  and the cursor disabled, `LDA #255:STA &3000:RTS` lights eight pixels
  in the first sixteen. Editing the operand to 129 leaves two lit. Both
  the byte written on the bus and the displayed counts agree.
- For each mode, BASIC II selects the screen and hides the cursor. The
  probe reads the OS writes to the start registers, then injects a
  reproducible byte pattern through the bus and hashes the resulting
  canvas. All seven screen origins and normalized hashes match (601,600
  RAM-backed pixels). Mode 2 uses VDU 19 to set colours 8–15 to steady
  colours 0–7. Sampling takes one RGB value per logical pixel, removing
  the display's horizontal scaling and alternate scan lines. This ElkJS
  build spaces mode 3 and 6 text rows nine lines apart. Our model follows
  the manual's ten lines. The comparison retains the eight active lines
  in each row and excludes the spacers on both sides.
- The probe polls A, Space, Shift and Z using negative INKEY. Six sets
  of simultaneous keys gave 24 matching byte values.
- For `SOUND 1,-15,P,4` at P = 0, 52, 88, 100 and 136, the OS wrote
  252, 117, 69, 58 and 34 to $FE06. Feeding those counter values into
  the model gives pitches within 2% of the equal-tempered targets. This
  checks the frequency scale using OS writes. The probe records no audio.

These comparisons cover emulated firmware. They do not measure hardware
timing, physical devices, IRQ latency, flashing or analogue output.

### Technical sources

- [The Advanced User Guide for the Acorn Electron](https://www.rigpix.com/vcomp/acorn_electron_advanced_manual.pdf),
  chapter 14 and appendices C–D, for register wiring, layouts and vectors.
  Mode 3 uses 25 × 80 × 8 bytes from $4000, placing its last visible
  byte at $7E7F. The diagram on page 239 prints $7E3F.
- Acorn Electron User Guide, [sound](https://www.acornelectron.co.uk/ugs/electron/acorn_computers/ug-english/chapter022_eng.html)
  and [COLOUR and INKEY](https://www.acornelectron.co.uk/ugs/electron/acorn_computers/ug-english/chapter025_eng.html).
- [Electron hardware timing notes](https://6502.dbhq.uk/status/), section
  on the Electron's sound, for the distinction between a toggle and a
  complete wave. The Advanced User Guide's page 214 formula yields toggles
  per second. The full-period formula agrees with the User Guide's low B.
