# cw-board

The circuit-simulation and emulated-board engine behind CrispWright. It connects
a microcontroller's firmware pin activity to a netlist, solves the electrical
behaviour, updates device models, and exposes readings for a circuit editor or
command-line instruments. It runs in the browser and in Node.js as an ES-module
package.

The user interface lives in
[cw-circuit-ui](https://github.com/CrispStrobe/cw-circuit-ui); this repository
owns the shared engine behaviour, the component models, and the
emulator/debugger integration.

## Install and use

Use Node.js 20 or newer. Consumers install the package at an exact Git revision:

```json
{
  "dependencies": {
    "cw-board": "github:CrispStrobe/cw-board#<full-commit-sha>"
  }
}
```

Replace the placeholder with a full commit SHA and commit your lockfile. The
package loads directly as JavaScript modules. It depends on `avr8js`,
`esp8266js`, and `rp2040js`. Some targets also require external artifacts.

```js
import { BoardImpl, inferNetlist } from 'cw-board';

const { parts, nets } = inferNetlist({
  pins: [
    { name: 'led1', port: 1, bit: 0, direction: 'output', activeLow: true },
  ],
});

const board = new BoardImpl(5.0);
board.setNetlist(parts, nets);
board.setPin('P1.0', 'quasi', false);
board.advanceTo(25_000_000n); // 25 ms of simulation time

console.log(board.getRenderState().leds);
```

The inferred circuit is a starting point; an application can supply an explicit
netlist instead. Register optional device models with `registerAllDevices()` (or
the individual registration functions) before using those kinds. See
[public exports](src/index.js), [netlist types](src/types.js),
[netlist builder](src/builder.js) and the [Board API](src/board.js).

## Circuit capabilities

- Modified nodal analysis, with specialised solution paths for supported circuits.
- Resistors, capacitors, inductors, independent and controlled sources, supported
  semiconductor models, op-amps and regulator models.
- Registered logic, display, sensor, control, motor and other device models.
- MCU pin drive / pull-up behaviour, wiring checks and current-budget diagnostics.
- Simulation-clock advancement, oscilloscope sampling, signed terminal currents
  and meter histories, plus supported DC operating-point and AC/sweep APIs.

Model capabilities are not uniform — a display's protocol model, an op-amp's
electrical model and a controller's instruction core have different contracts.
See the [device census](DEVICE-CENSUS.md), [parts notes](PARTS-TARGET.md) and the
individual [device implementations](src/devices). For graphical instruments,
import/export and CLI measurement, use
[cw-circuit-ui](https://github.com/CrispStrobe/cw-circuit-ui); the engine itself
provides no file-format or UI layer.

For reproducible instrument captures and their model, clock and work limits,
see the [CLI instrument guide](https://github.com/CrispStrobe/cw-circuit-ui/blob/master/docs/CLI-INSTRUMENTS.md).
Qualification applies to the recorded model and source identity, not every
imported circuit or every behaviour of the corresponding physical component.

## Firmware and debugging

Adapters and composable machines cover **8051, AVR, RP2040, Z80, 6502, RISC-V,
8086/8088 and 80286**; the **80386 AT path is experimental**. Additional ARM and
other targets depend on the selected backend and available artifacts — they are
not all included simply by installing this package.

Debugger integrations provide target-specific execution control, breakpoints,
inspection and, where supported, recording and replay; the features and
peripheral coverage vary by target. See the
[target factory](src/debug-target-factory.js), the
[debug session](src/debug-session.js), the
[replay surface](docs/DEBUG-TARGET-REPLAY-SURFACE.md) and — for the experimental
x86 work — the [80386 guide](docs/I80386-EXPERIMENTAL.md), the
[x86 loading guide](docs/X86-LOADING-GUIDE.md) and the
[x86 checkpoint and next lanes](docs/X86-NEXT-LANES.md).

## Choose a workflow

| I want to | Start here |
| --- | --- |
| Simulate a circuit in Node or in a browser host | [Build and read a netlist](docs/WORKFLOWS.md#build-and-read-a-netlist) |
| Connect firmware to a circuit or run a guest artifact | [Select a machine and load an artifact](docs/WORKFLOWS.md#select-a-machine-and-load-an-artifact) |
| Assemble guest code offline or embed a codec in a language frontend | [Z80](docs/z80-assembly.md) and [6502 or W65C02](docs/m6502-assembly.md) |
| Add a debugger or record and replay inputs | [Integrate a debugger](docs/WORKFLOWS.md#integrate-a-debugger) |
| Reproduce an engine problem or compare a model against a reference | [Develop and verify](docs/WORKFLOWS.md#develop-and-verify) |

## License and affiliation

MPL-2.0 — see [LICENSE](LICENSE) and the [third-party notices](THIRD-PARTY.md).

cw-board is an independent project. It is not affiliated with, authorized by, or
endorsed by any of the companies whose processors, boards or file formats it
models or names for compatibility (among them Arduino, Raspberry Pi and STC, and
the circuit formats supported through cw-circuit-ui). Those names are used only
to identify compatible hardware and formats; all trademarks belong to their
respective owners.
