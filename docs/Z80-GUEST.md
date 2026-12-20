# Bounded Z80 subroutine calls

The adapter calls a Z80 routine in a private 64 KiB image and returns both
register banks. It uses the existing Z80 CPU and disassembler. The language
frontend owns BASIC evaluation, allocation, argument descriptors, symbol
lookup and mapping addresses back to source. See [Z80 assembly](z80-assembly.md)
for the instruction codec and the standalone source frontend.

```js
import {assembleZ80} from 'cw-board/z80-assemble.js';
import {createZ80Call} from 'cw-board/z80-guest.js';

const {entry, bytes} = assembleZ80(`
    LD B,6
    LD HL,0
    LD DE,7
again: ADD HL,DE
    DJNZ again
    EXX
    LD HL,0
    RET`);
const memory = new Uint8Array(65536);
memory.set(bytes, entry);
const call = createZ80Call({memory, pc: entry, executable: [[entry, entry + bytes.length]]});
const first = call.step();
console.log(first.text, first.after.b); // LD B,$06 6
const last = call.run();
console.log(last.hl, last.hl_, last.result, last.cycles); // 0 42 42 190
```

## Call contract

- Supply a 65,536-byte `Uint8Array` and the entry address in `pc`. The caller
  retains the live array. Shared memory is refused. Writes remain visible
  across calls and after faults. The adapter reserves $FFFC–$FFFD for a
  synthetic return to $0300. Leave room below $FFFC for a descending stack.
- `executable` is a list of disjoint half-open `[start, end)` ranges. The
  default accepts $2000–$7FFF. Each whole instruction, including its
  operands, must fit within one range. Ranges cannot overlap the synthetic
  return frame. This bounds fetches only. All RAM is readable and writable.
- Set main pairs with `af`, `bc`, `de`, `hl` and alternate pairs with `af_`,
  `bc_`, `de_`, `hl_`. Use `ix` and `iy` for index registers. The low 16 bits
  of each input are used. IY defaults to the entry address. The other pairs
  default to zero. For a BBCZ80-style call the frontend packs the low bytes
  of the corresponding BASIC registers and passes a parameter-table address
  in IX.
- `snapshot()` includes the above pairs, individual main bytes, `pc`, `sp`,
  `i`, `r`, `im`, `iff1`, `iff2`, `steps`, `cycles`, `done` and `result`. A
  taken RET on the intact outer frame completes the call. A jump to $0300
  alone never completes it. The signed USR result is `(hl << 16) | hl_`.
  Before return, `result` is null.
- `step()` retires one instruction and returns the live disassembly
  (`text`, `length`, `bytes`), `before` and `after` snapshots and ordered
  `writes` of `{address, previous, value}`. Stack writes from guest code
  are included. `run(onStep)` reports those same events. `run()` skips
  trace allocation. Both forms return the final snapshot. The synthetic
  caller contributes no cycles or trace events.
- `maxInstructions` defaults to 100,000 and accepts 1 through 1,000,000.
  Stepping and running share one budget. A repeating block transfer is
  interruptible after each iteration. For UI cancellation run in a worker.

## Machine services and errors

The default guest admits 661 canonical encodings. Eight additional RST
forms need an explicit executable range at the selected restart vector.
Without that mapping, RST faults before changing the stack. The remaining
27 forms need machine services. These are HALT, RETI, RETN and 24 port
instructions, including block I/O. DI, EI and IM change local register
state. No interrupt or device events are delivered. Use a complete
machine for firmware, interrupt handlers and port access.

`Z80CallError` carries `code`, `pc` and `steps`. Setup validates `MEMORY`,
`ENTRY`, `RANGES`, `REGISTER` and `BUDGET`. During execution, `FETCH` reports
an invalid or truncated instruction fetch and `OPCODE` an unsupported
encoding. `IO`, `HALT`, `INTERRUPT` and `RST` identify missing services.
`RETURN` reports a bad frame, `RETURNED` a step after completion and
`LIMIT` an exhausted budget. A detached memory buffer causes `MEMORY`.

## Checks

```sh
node --test test/z80-asm.test.mjs test/z80-guest.test.mjs
```

These tests exercise the two edited BBCZ80 lesson bodies, register
exchanges, forward and backward branches, nested and conditional returns,
index addressing, changed instructions, write traces and error paths.
The single-instruction sweep checks all seven opcode pages, admitting
669 canonical encodings when vectors are mapped, refusing the 27
machine-only forms and rejecting 1,090 unsupported page positions. All
eight restart vectors are tested separately with and without mappings.
