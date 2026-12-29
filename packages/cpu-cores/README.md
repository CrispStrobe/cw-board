# Brickwright CPU cores

An ESM package for the W65C02, documented-opcode NMOS 6502 and
instruction-stepped Z80 cores from bw-board. It includes TypeScript
declarations and uses synchronous bus callbacks supplied by the caller.

```js
import {W65C02} from '@crispstrobe/cpu-cores';

const memory = new Uint8Array(0x10000);
memory[0x0200] = 0xe8; // INX
memory[0xfffd] = 0x02; // Reset vector is $0200.

const cpu = new W65C02({
    read: address => memory[address],
    write: (address, value) => { memory[address] = value; }
});
cpu.reset();
const cycles = cpu.step();
console.log(cpu.x, cycles); // 1 2
```

All three cores expose registers and a cycle counter. Callers own RAM,
program loading, step budgets and peripheral timing. The 6502 cores
provide reset and interrupt entry points. NMOS 6502 can report dummy
reads through an optional callback. Z80 exposes its port callbacks and
interrupt-enable register state. The Z80 machine layer owns interrupt
delivery and handling of HALT. Access callbacks use 16-bit addresses and
byte values.

From the bw-board checkout, build the local package tarball:

```sh
npm run pack:cpu-cores -- ./out
```

In a separate project, install the resulting tarball with `npm install`.
For a browser module, serve the package directory and import `index.js`.
Memory callbacks, guest programs, and any machine devices are supplied
by the application. See NOTICE.md for source and licensing details.

## Run a raw ROM from the command line

After installing the package, run its local npm executable:

```sh
npm exec --offline -- bw-cpu-run --cpu w65c02 --load 0x0200 --steps 100 --peek 0x10 program.bin
```

Choose `w65c02`, `nmos6502`, or `z80`. The loader starts at
`0x0200` by default. The initial program counter defaults to the load
address, with `--start` available for a different entry point. Execution
starts directly at that address. The instruction budget defaults to
1,000. Repeat `--peek` to read additional RAM bytes after execution.

The command emits one JSON result with the stop reason, executed steps,
guest cycles, registers and requested memory bytes. It stops at HALT,
STP, WAI, or the instruction budget. Unsupported operations and invalid
input return a nonzero exit status. The runner provides memory and the
core's default I/O behavior.

## Use a module Worker

Serve the installed package directory, including `src/`, from the
application's origin. Use the URL of its `worker.js` entry point:

```js
const worker = new Worker('/vendor/cpu-cores/worker.js', {type: 'module'});
worker.onmessage = ({data}) => {
    if (!data.ok) {
        console.error(data.error);
        return;
    }
    if (data.id === 1) {
        worker.postMessage({id: 2, command: 'run', steps: 100, peek: [0x10]});
    } else {
        console.log(data.result);
        worker.terminate();
    }
};
const rom = Uint8Array.of(0xa9, 0x2a, 0x85, 0x10, 0xdb);
worker.postMessage({id: 1, command: 'load', cpu: 'w65c02', rom}, [rom.buffer]);
```

Every request gets one response carrying its `id`. Commands are
`load`, `run`, `snapshot` and `reset`. Load accepts the same CPU,
load address and entry address as the CLI. A run executes up to 100,000
instructions per request and returns its executed instruction count
and the cumulative guest cycles. Snapshot reads state without
advancing the CPU. Reset reloads the original image, clears other RAM
and restarts from the configured entry. After an execution fault, inspect
the state with snapshot and then reset or load a new image. A failed
load leaves the previous session available. All commands accept `peek`
addresses for reading RAM.

TypeScript consumers can import `CpuWorkerRequest`, `CpuWorkerResponse`
and `CpuWorkerResult` from `@crispstrobe/cpu-cores/worker`.

## Open the browser ROM runner

Version 0.4.0 includes a static runner in `demo/`. From the project
where the tarball is installed, serve the package directory:

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory node_modules/@crispstrobe/cpu-cores
```

Open `http://127.0.0.1:8000/demo/`. Choose a built-in demo or a local ROM,
then run an instruction batch, step once, or reset. The page shows the
loaded CPU, registers, cycles and a selectable RAM byte. The ROM stays
in the browser. To embed the page, serve the whole package directory
and point an iframe at its `demo/` route.

## Offline vendoring

Pin the archive digest separately. After extraction, run
`shasum -a 256 -c SHA256SUMS` in the package directory to check its files.
Keep LICENSE, LICENSE-MIT, NOTICE.md and source notices with the package.
The internal inventory alone cannot authenticate a download.
