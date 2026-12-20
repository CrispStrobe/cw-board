# cw-board workflows

Use these workflows from an engine checkout or an application that imports
the package. The [README](../README.md#install-and-use) has the package pin and
first LED example.

## Build and read a netlist

1. Use [netlist inference](../src/infer-netlist.js) for a declared set of
   controller pins, or supply explicit parts and nets to
   `BoardImpl.setNetlist(parts, nets)`. Each net joins part/terminal pairs.
2. Register the optional devices required by the circuit. Use the same part
   kinds and terminal names in the netlist and the host's UI.
3. Apply pin changes, then advance to a known simulation timestamp in
   nanoseconds. For a trace, attach a probe before advancing. Read the probe
   history or a render-state snapshot after advancing.
4. Save the original netlist, source changes, timestamps and readings when
   comparing a result. The [divider and inductor test cases](../test/transient-probe.test.js)
   show explicit netlists and time stepping. Use the
   [instrument CLI](https://github.com/CrispStrobe/cw-circuit-ui/blob/master/docs/CLI-INSTRUMENTS.md)
   when starting from a circuit file.

For a new device model, check the [device census](../DEVICE-CENSUS.md) and
the circuit builder's [netlist types](../src/types.js). Keep electrical pin
behavior, rendered state and firmware-facing behavior in the tests that observe
each of them.

## Select a machine and load an artifact

Identify the CPU, machine and artifact format before choosing a runner. A ROM,
a firmware image, a directly loaded DOS program and a boot disk each have
their own loader and startup behavior.

| Input | Workflow |
| --- | --- |
| Board firmware connected to a netlist | Check the adapter and pin mapping in the [public exports](../src/index.js) and use the exact board's firmware contract. |
| CP1 ROM | [CP1 firmware contract](CP1-FIRMWARE-CONTRACT.md) |
| 8051 firmware | [BW8051-1 firmware route](BW8051-1-FIRMWARE.md) |
| DOS programs or x86 boot media | [x86 user paths](X86-USER-PATHS.md) and [loading guide](X86-LOADING-GUIDE.md) |
| Historical x86 boot and filesystem scenarios | [Historical source and fixture checkpoint](I80386-HISTORICAL-SOURCE-CONTEXTS.md) |

Keep the program bytes and any required ROM, BIOS or disk image identities
with the machine configuration when recording a reproduction.

## Integrate a debugger

Use the [debug target factory](../src/debug-target-factory.js) for the loaded
machine. Query the target's capabilities before enabling controls such as
stepping, breakpoints, input replay or memory inspection. Route connection
and execution state through the [debug session](../src/debug-session.js).
The [replay contract](DEBUG-TARGET-REPLAY-SURFACE.md) documents how targets
report accepted inputs and how runners replay them.

## Develop and verify

Install the Node dependencies and run the test suites from the checkout.

```sh
npm ci
npm test
node scripts/oracle-census.mjs
```

For an engine regression, keep the test close to the board, device or target
that owns the behavior. Capture the smallest reproducible input, the expected
observation, and the actual result. The oracle census reports which independent
tools are available. See [verification](../VERIFICATION.md) for what the
different test runs establish and [contributor lanes](../LANES.md) for package
ownership and adoption.

Use [benchmark receipts](receipts) for recorded fixtures, hosts, and comparison
results. The [target handoff](TARGET-NEXT-LANES.md) tracks work in progress and
the [ACK language plan](ACK-LANGUAGE-PLAN.md) tracks compiler and guest ABI
qualification.
