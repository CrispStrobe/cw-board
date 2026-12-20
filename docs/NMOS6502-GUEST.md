# Calling an NMOS 6502 subroutine

Use `createNMOS6502Call` for one subroutine running in flat guest RAM. To
step through a BASIC call, retain the call object while BASIC is suspended,
then resume BASIC with the returned value and the same RAM.

```js
import {createNMOS6502Call} from 'cw-board/nmos6502-guest.js';

const memory = new Uint8Array(65536);
const pc = 0x2000;
memory.set([0x69, 2, 0x85, 0x70, 0x60], pc); // ADC #2, STA $70, RTS
const call = createNMOS6502Call({memory, pc, a: 40, executable: [[pc, pc + 5]]});
const first = call.step();       // first.text is "ADC #$02", first.after.a is 42
const {result} = call.run();     // resumes at STA and returns via RTS
console.log(result & 255, memory[0x70]); // 42 42
```

## Call contract

- The caller supplies a private 65,536-byte `Uint8Array`. Keep it live throughout
  the call. Code and data share RAM. Reuse it across calls to retain writes, or
  allocate a fresh array for a fresh program. Writes persist even on faults.
- `pc` is a 16-bit entry address. Every instruction must fit within one of the
  disjoint `executable` ranges, each given as inclusive start and exclusive end.
  The default is `[[0x2000, 0x8000]]`. Pass the program's actual allocations for
  tighter bounds. Data reads and writes can reach all of the guest RAM.
- Optional integer inputs `a`, `x`, `y` and `c` default to zero. A, X and Y use
  their low bytes. P starts at $20 plus the low carry bit. The adapter writes
  $FF and $02 at $01FE and $01FF and sets S to $FD, modelling a JSR. Only
  a balanced outer RTS to $0300 completes the call. The signed 32-bit result
  contains P, Y, X, A from high byte to low byte. CALL can ignore the result.
- `snapshot()` gives pc, a, x, y, p, s, cycles, steps, done and result. Until
  return, result is null. Cycle counts include the outer RTS and exclude entry.
  `step()` retires one instruction and returns its live text, bytes, length,
  before and after snapshots and ordered writes with address, previous and
  value. An NMOS read-modify-write records both writes. `run()` returns the
  final snapshot. `run(onStep)` also passes every remaining step to an observer.
  The adapter keeps no trace history.
- The call allows `maxInstructions` from 1 to 1,000,000, default 100,000,
  shared across all step and run operations by default. For cooperative
  cancellation, issue small batches of steps and yield to the host between
  batches. Only [live Electron calls](ELECTRON.md#live-keyboard-polling)
  can opt into renewing the allowance for `step()`.

This profile has no firmware, interrupt handler or devices. It refuses BRK
and undocumented or CMOS-only opcodes. Execution errors carry a stable
`code`, the offending `pc` and the number of retired `steps`. Use the PC to
locate the original assembler line. A branch outside executable RAM faults
on the next fetch. The instruction limit applies before that fetch.

| Code | Meaning |
| --- | --- |
| MEMORY, ENTRY, REGISTER, BUDGET, RANGES | Invalid memory, entry point, register, instruction limit or executable map |
| FETCH, OPCODE, BRK | Out-of-range instruction, unsupported opcode or missing interrupt handler |
| RETURN, RETURNED | Invalid outer return frame or step after return |
| LIMIT | Instruction budget exhausted |

Run `node --test test/nmos6502-guest.test.mjs test/kim1-cpu.test.mjs` from
the repository root. The guest tests include 1,518 calls over the 253 pairs
of runtime addends in the CrispBASIC loop fixture. They supply the bytes
directly to isolate CPU and call behavior from BASIC source handling.

## W65C02 calls

The same module exports `createW65C02Call` for
[W65C02 assembly](m6502-assembly.md#w65c02-extensions). The memory and
register inputs, executable ranges, stack contract, snapshots, trace and
budget are shared with the NMOS interface. The WDC core supplies CMOS
decimal flags and timing, indirect jumps across page boundaries and
read-modify-write behavior. Errors use `W65C02CallError`.

The flat guest has no interrupt or reset source. `BRK`, `WAI` and `STP`
fail before retiring and report the corresponding mnemonic as their code.
The 44 undefined WDC encodings raise `OPCODE`. The remaining 209 opcodes
can execute. Run `node --test test/w65c02-guest.test.mjs` to exercise all
256 byte values, including the refusal paths.

## Optional service entries

A language or machine host can supply a `services` Map keyed by exact
16-bit addresses outside executable RAM. Each entry has a string `name`
and synchronous `invoke(snapshot, read)` function. Return an object
containing only the byte registers to change (a, x, y, p) and an optional
ordered `writes` array of {address, value} bytes. The adapter validates
the whole reply before applying it. The two active return bytes are
reserved. Invalid maps raise SERVICES and invalid replies raise SERVICE.

A service may be the original entry (even with an empty executable list),
the target of JSR, or a tail jump. Each invocation consumes one step and
the six cycles of the synthetic RTS. Firmware costs are excluded. Its
trace has the service name in `service` and `text`, no instruction bytes,
and the same register and write records as a CPU instruction. Unmapped
addresses retain the normal fetch restrictions. No service is installed
by default.

## Optional Electron hardware

For NMOS calls, the [Electron machine](ELECTRON.md) adds mapped video,
keyboard, tone and interrupts. Pass `machine` and its `memory` together.
All executable ranges must fit in the lower 32 KiB. A mismatched machine
raises MACHINE. The flat profiles keep their original memory and timing.
