#!/usr/bin/env node
// BASE-06: run the stack, raster and large-computer parity workloads and
// print a Markdown receipt. Measurement wall times are host-run observations;
// parity, ordered events, bounds and step counts are deterministic.
import os from 'node:os';
import { runAllParityWorkloads, PARITY_BOUNDS } from './lib/breadboard-execution-parity.mjs';

const results = runAllParityWorkloads();
const fmt = (v, digits = 3) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—');
const rows = [];
for (const r of results) {
  for (const role of ['reference', 'accelerated']) {
    const run = r[role];
    const m = run.metrics;
    const steps = m.stepCalls ?? m.clocks;
    rows.push(`| ${r.kind} | ${role} | ${steps} | ${m.measurement.elapsedTicks} | ${fmt(m.measurement.activeTicksPerSecond, 0)} | ${fmt(m.wallMS, 2)} | ${fmt(m.stopLatencyMS, 4)} | ${m.memoryBytes} | ${m.heapDeltaBytes ?? '—'} |`);
  }
}
console.log(`# Breadboard execution parity receipt (BASE-06 / ENG-05)

Generated ${new Date().toISOString().slice(0, 10)} on ${os.platform()} ${os.arch()} with Node ${process.version}.
Re-run with \`node scripts/execution-parity-report.mjs\`, and verify parity
with \`node --test test/execution-parity.test.mjs\`.

## Parity bounds

- Event order: **${PARITY_BOUNDS.eventOrder}**
- Writes: ${PARITY_BOUNDS.writes}
- Waits: ${PARITY_BOUNDS.waits}
- Outputs: ${PARITY_BOUNDS.outputs}
- Faults: ${PARITY_BOUNDS.faults}
- Electrical: ${PARITY_BOUNDS.electrical}

## Workloads and devices

- **stack** — ${results.find(r => r.kind === 'stack').device}. Verified subset: ${results.find(r => r.kind === 'stack').verifiedSubset}. Veto: ${results.find(r => r.kind === 'stack').veto.reason}.
- **raster** — ${results.find(r => r.kind === 'raster').device}. Verified subset: ${results.find(r => r.kind === 'raster').verifiedSubset}. Veto: ${results.find(r => r.kind === 'raster').veto.reason}.
- **large-computer** — ${results.find(r => r.kind === 'large-computer').device}. Verified subset: ${results.find(r => r.kind === 'large-computer').verifiedSubset}.

## Measured parity and throughput

Wall time, active throughput, stop latency and heap delta are single-run
observations on this host, not stable performance ceilings. \`memoryBytes\` is
the declared workload state footprint; \`heapDeltaBytes\` is an observed process
heap delta (GC may make it negative) and is not a leak claim. Stop latency is
the wall time from the target event to loop exit (one step boundary).

| Workload | Role | Steps/clocks | Elapsed ticks | Active ticks/s | Wall ms | Stop ms | State bytes | Heap delta |
|---|---|---:|---:|---:|---:|---:|---:|---:|
${rows.join('\n')}

## Deterministic parity checks

| Workload | Ordered events | Final state | Faults | Key evidence |
|---|---|---|---|---|
| stack | ${results[0].parity.events.equal ? 'exact' : 'DIFFER'} | ${results[0].parity.state.equal ? 'exact' : 'DIFFER'} | — | 5 WAI wakes; stack-page writes; same PC/SP/cycles; step calls ${results[0].reference.metrics.stepCalls} → ${results[0].accelerated.metrics.stepCalls} |
| raster | ${results[1].parity.events.equal ? 'exact' : 'DIFFER'} | ${results[1].parity.state.equal ? 'exact' : 'DIFFER'} | — | 5 VBLANK wakes; exact TMS9918 frame digest; step calls ${results[1].reference.metrics.stepCalls} → ${results[1].accelerated.metrics.stepCalls} |
| large-computer | ${results[2].parity.events.equal ? 'exact' : 'DIFFER'} | ${results[2].parity.state.equal ? 'exact' : 'DIFFER'} | ${results[2].parity.faults.equal ? 'exact (' + results[2].parity.faults.code + ')' : 'DIFFER'} | ${results[2].reference.metrics.clocks} clocks / ${results[2].reference.metrics.retired} retired instructions; ${results[2].reference.events.length} ordered bus completions |

Only these declared subsets are offered as acceleration. Unsupported cases
(an advancing chip without \`nextWake\`, scheduling requested without the
compiled backend, missing READY wiring) are refused or fall back to reference
stepping by name; see \`test/execution-parity.test.mjs\`.
`);
