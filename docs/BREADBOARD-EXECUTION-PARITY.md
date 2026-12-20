# Breadboard execution parity receipt (BASE-06 / ENG-05)

Generated 2026-12-18 on linux x64 with Node v24.22.1.
Re-run with `node scripts/execution-parity-report.mjs`, and verify parity
with `node --test test/execution-parity.test.mjs`.

## Parity bounds

- Event order: **exact-ordered**
- Writes: exact address, value and machine-cycle stamp
- Waits: exact wake cycle and count
- Outputs: exact final state / frame digest
- Faults: exact fault code and affected transaction
- Electrical: not claimed for ideal digital acceleration

## Workloads and devices

- **stack** — W65C02 @ 1 MHz + W65C22 VIA T1 + nested JSR/PHA/PLA stack. Verified subset: W65C02 WAI fast-forward to the nearest time-driven nextWake horizon. Veto: an advancing chip without nextWake vetoes the WAI fast-forward (one-cycle crawl).
- **raster** — W65C02 @ 1 MHz + TMS9918A text 40x24 VBLANK raster. Verified subset: W65C02 WAI fast-forward to TMS9918A VBLANK when IE is enabled. Veto: an advancing chip without nextWake vetoes the WAI fast-forward (one-cycle crawl).
- **large-computer** — Harris 80C286 memory board (PIC 8259A + PIT 8254A + 640 KiB RAM + interrupt workload). Verified subset: Harris 80C286 compiled ideal nets + memory/device scheduling + staged write journal + packed bus + drive layouts.

## Measured parity and throughput

Wall time, active throughput, stop latency and heap delta are single-run
observations on this host, not stable performance ceilings. `memoryBytes` is
the declared workload state footprint; `heapDeltaBytes` is an observed process
heap delta (GC may make it negative) and is not a leak claim. Stop latency is
the wall time from the target event to loop exit (one step boundary).

| Workload | Role | Steps/clocks | Elapsed ticks | Active ticks/s | Wall ms | Stop ms | State bytes | Heap delta |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| stack | reference | 4759 | 5020 | 439118 | 11.43 | 0.0153 | 65536 | 550800 |
| stack | accelerated | 92 | 5020 | 9001094 | 0.56 | 0.0026 | 65536 | 150136 |
| raster | reference | 83134 | 83335 | 1192196 | 69.90 | 0.0104 | 65536 | 2805592 |
| raster | accelerated | 94 | 83335 | 84652360 | 0.98 | 0.0017 | 65536 | 218824 |
| large-computer | reference | 3348 | 3348 | 6084 | 550.31 | 0.0212 | 720896 | 1616600 |
| large-computer | accelerated | 3348 | 3348 | 13535 | 247.35 | 0.0013 | 720896 | 3922904 |

## Deterministic parity checks

| Workload | Ordered events | Final state | Faults | Key evidence |
|---|---|---|---|---|
| stack | exact | exact | — | 5 WAI wakes; stack-page writes; same PC/SP/cycles; step calls 4759 → 92 |
| raster | exact | exact | — | 5 VBLANK wakes; exact TMS9918 frame digest; step calls 83134 → 94 |
| large-computer | exact | exact | exact (FLOATING) | 3348 clocks / 49 retired instructions; 135 ordered bus completions |

Only these declared subsets are offered as acceleration. Unsupported cases
(an advancing chip without `nextWake`, scheduling requested without the
compiled backend, missing READY wiring) are refused or fall back to reference
stepping by name; see `test/execution-parity.test.mjs`.

