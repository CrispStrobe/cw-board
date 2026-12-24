# Experimental Intel386 DX bus with dynamic sizing

These are the bus phases of the
[wired 386DX plan](https://github.com/CrispStrobe/brickwright/blob/main/docs/TARGET-EMULATOR-PERFORMANCE.md#wired-386dx-breadboard).
It models one outstanding transfer on a 32-bit bus, optionally with the
address of the next one pipelined, with dynamic 16-bit sizing, memory code, memory data and I/O read/write status. The host
supplies the transfer and the processor reset input. The ROM fixtures read
the reset-vector address through connected 32-bit and 16-bit digital nets.

## Clock and wire contract

Call `part()` for the ideal digital terminals, `submit()` for a physical
transfer and `beginPhase(read)` for the outputs. Drive them into
`DigitalCircuit` and settle the nets before calling `endPhase(read)`.
The return is either a completed transfer or `null`. The read callback
samples the resolved nets. The result value is unshifted and little-endian.

T1 drives A2–A31, active-low byte enables and status, and asserts ADS#.
T2 keeps the address and status stable and samples READY# at the end of
phase two. An unacknowledged T2 repeats. CPU data pins float during reads.
Every external data line must be defined when acknowledging a read, even
when some byte enables are inactive. Writes drive all 32 data lines from
T1 phase two through phase one of the following state after acknowledgement.
These rules follow sections 5.2.6 and 5.4.3.2 and figures 5-11 through 5-13
of the [Intel386 DX datasheet](https://datasheets.chipdb.org/Intel/x86/386/datashts/23163011.pdf).

The bus accepts one to four consecutive byte lanes within one aligned
word. Instruction-side decomposition of operands that span multiple
words belongs to the future CPU adapter.

An acknowledged BS16# cycle uses D0–D15. Upper-only writes mirror the
upper logical data on those pins even before the target asserts BS16#.
When both halves are enabled, the first acknowledgement transfers the
lower bytes and a new T1 carries the same address with BE0#/BE1#
deasserted. The target must acknowledge READY# and assert BS16# again.
Only the last acknowledgement returns a request completion. A target
observes and commits its physical writes at each acknowledgement.
The completion's wait count sums the repeated T2 periods across both
beats. The remap follows sections 5.3.4 and 5.4.3.3, figure 5-14, and
table 5-1 of the datasheet above.

RESET cancels a pending transfer, drops any latched partial read and
recovers from a circuit input fault. It cannot undo writes already
acknowledged by an external device. The phase caller owns clock ordering
and the power-on delay. CLK2 pulse widths, reset self-test and idle electrical
characteristics need separate qualification.

## Interrupt acknowledge

Call `submitInterruptAcknowledge()` at an idle phase boundary to issue a
pair of locked bus cycles. The first cycle selects address 4 and the
second selects address 0. Both select BE0# and use the interrupt status
encoding. There are four idle bus states between the cycles and LOCK#
remains asserted throughout. READY# can extend each cycle independently.
The first receipt has no vector. The second samples only D0–D7; both
ignore BS16#. RESET releases LOCK# and cancels any remaining cycle.

The bus-controller helper `decodeI80386DXInterruptAcknowledge(read)`
decodes the start of each beat from solved ADS#, LOCK#, status, address
and byte-enable signals. These timings follow figure 5-22 of the
[Intel386 DX datasheet](https://media.digikey.com/pdf/Data%20Sheets/Intel%20PDFs/Intel386%20DX.pdf#page=87).

Run `node --test test/i80386dx-inta.test.mjs` for the two solvers and
the connected 8259 fixture. The same bus logic serves the
[boot CPU's optional wired interrupt lesson](I80386DX-BOOT-CPU.md#optional-wired-cpu-interrupt-lesson).

## Bus ownership

Pass `hold: true` to enable the bus HOLD input. It is sampled at an
idle phase boundary. A pending transfer, both halves of a split
BS16# access, and any locked sequence complete before HLDA rises.
During the grant the CPU releases the address, data and control nets.
Deasserting HOLD returns the bus to idle before the next submission.
RESET cancels the grant, and a still-asserted request is honoured again
when RESET is released. See section 5.5 of the
[Intel386 DX datasheet](https://media.digikey.com/pdf/Data%20Sheets/Intel%20PDFs/Intel386%20DX.pdf#page=90).

The hold test connects a second driver to the same solved nets and
checks that it can drive them during the grant. It also checks
READY# waits, the locked interrupt pair, and an NMI latched while
the CPU has released the bus.

For a locked memory sequence, submit its first operand cycle with
`locked: true`. LOCK# stays asserted between operand cycles. Call
`releaseLock()` after the final cycle acknowledges to make HOLD
eligible at the next bus boundary. RESET clears the lock.
[Intel 80386 bus locking](https://www.read.seas.harvard.edu/~kohler/class/04f-aos/ref/i386/s11_02.htm).

## Address pipelining

Pass `nextCycle` to enable NA#. The bus calls it for the request which will
follow the open one, or `null` when that is not certain. When NA# is sampled
low in T2 and a next request exists, the bus drives its address, status and
ADS# while the open transfer still waits for its data (T2P). After READY# it
continues in T1P without a T1. Without a next request it stays in T2I.
Section 5.4.3.4 of the datasheet above describes these states.

BS16# and NA# are not accepted in the same cycle, and a locked sequence or
HOLD is honoured as before. Receipts carry `pipelined` when the option is on.

On the board, `pipelining: true` adds a transparent address latch. A cycle
from idle then takes one wait state, six phases, and a pipelined one takes
none, four phases. The CPU model has no prefetch queue and fetches code byte
by byte, so it seldom knows its next cycle in time: 567 of about 10,000 cycles
in the protected-mode test program were pipelined. The stock board has no
waits at all, so a pipelined board needs more phases than it. The option is there
to wire and observe the protocol. It runs on the nets, without direct batches.

## Verification

Run `node --test test/i80386dx-pipelining.test.mjs` for the pipelined states.

Run `node --test test/i80386dx-bus.test.mjs`. The fixture uses
`DigitalCircuit` and an original constant ROM responder. It checks the
active-low lane signals, the fetched bytes, READY# holds, write-data
holdover, upper-lane duplication, both beats of a split transfer and reset
cancellation. Disconnecting a ROM data line must produce a floating-net
fault at acknowledgement.
