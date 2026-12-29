# Portable CPU package candidate

`@crispstrobe/cpu-cores` provides one ESM entry point with named exports
for W65C02, NMOS 6502 and Z80, plus TypeScript declarations. The build
stages the existing implementation files and the MPL-2.0 and MIT texts, source notices and a SHA-256 inventory.
The tarball includes the three CPU cores and has zero runtime dependencies.

## Use from a separate project

From the repository root:

```sh
npm run pack:cpu-cores -- ./out
```

Install that tarball in the consumer project and import the cores:

```sh
npm install --ignore-scripts /path/to/out/crispstrobe-cpu-cores-0.4.1.tgz
```

```js
import {W65C02, NMOS6502, Z80} from '@crispstrobe/cpu-cores';
```

The [package README](../packages/cpu-cores/README.md) shows a memory bus
and a single-instruction example. TypeScript users can import
`MemoryBus`, `NMOS6502Bus` and `Z80Bus` from the same package name.

## Run a ROM with the installed command

Package version 0.2.0 adds `bw-cpu-run`. From a separate project, install
the 0.2.0 tarball and run:

```sh
printf '\251\052\205\020\333' > demo.bin
npm exec --offline -- bw-cpu-run --cpu w65c02 --steps 10 --peek 0x10 demo.bin
```

This W65C02 program loads 42, stores it at address 16 and executes STP.
The JSON result reports `halted`, three instructions, eight guest cycles,
and the value 42 at address 16. The command accepts decimal and
`0x`-prefixed addresses. It loads a raw image into zero-initialized RAM
and starts at the selected program counter. For reset-vector and
machine-level I/O execution, use the CPU API with a machine or bus.

A fresh offline installation of 0.2.0 ran W65C02, NMOS 6502 and Z80
programs through the npm executable. The checks covered WAI, STP, HALT,
budget exhaustion, repeated memory inspection, explicit entry, PC wrap
at 65535, and a full 64 KiB image. Nine rejection cases covered invalid
options, image bounds, empty or non-regular input, and unsupported
NMOS 6502 opcodes. The tested tarball SHA-256 was
`09f7c56abfb2a030590bb4572ca291eb4c7a24b47ccb64ea780075ed813ef21c`.

## Module Worker from the installed package

Version 0.3.0 adds the Worker entry and shares raw ROM execution between
the Worker and CLI. The Worker accepts typed load, run, snapshot, and
reset messages and replies with the matching request ID. The
[package README](../packages/cpu-cores/README.md#use-a-module-worker)
shows the URL and message format.

Build and install 0.3.0 in a separate project, then run this check from
the repository root with the installed Worker path:

```sh
deno run --no-config --allow-read scripts/probe-portable-cpu-worker.mjs \
  /path/to/consumer/node_modules/@crispstrobe/cpu-cores/worker.js
```

Deno 2.7.7 executed the installed module Worker on macOS arm64. The
probe exercised ROM transfer, the instruction limit, failed request
isolation, HALT, STP, WAI, reset, and NMOS fault recovery. The installed
Z80 Worker result and CLI output matched byte for byte. Deno also
type-checked a consumer using the exported Worker message types.

A windowless macOS 26.2 arm64 WebKit view loaded the installed Worker
and its dependencies over loopback HTTP. It loaded a six-byte Z80 ROM,
advanced three instructions and halted after 24 cycles. The register
and RAM results matched the installed CLI, including 42 at address
`0x4010`. The shipped tarball SHA-256 for both checks was
`2596f5543ae880865462e7d452b2ad317a59177531f61131d7d9f330d41aca30`.
The other browser engines and a CrispWright consumer remain open.

## Browser ROM runner

Version 0.4.0 bundles a static demonstration in `demo/`. It uses the
same Worker entry as an external consumer. Users can run the included
W65C02, NMOS 6502 and Z80 programs or load a local ROM with an explicit
load and entry address. The runner displays registers, guest cycles and
a chosen memory byte. It supports bounded batches, single instructions,
and reset. The [package README](../packages/cpu-cores/README.md#open-the-browser-rom-runner)
has local serving instructions.

A loopback HTTP test of the installed tarball ran in a windowless
macOS 26.2 arm64 WebKit view at 1040 and 360 CSS pixels. It exercised
stepping and reset, Z80 demo output and memory reads, a local ROM at a
separate entry address, rejection of an oversized image while retaining
the active program, and NMOS fault recovery. Neither viewport had
horizontal overflow. The tested 0.4.0 tarball SHA-256 was
`4a923d60a81341d4d77cf6f41275b999aab2df23ad7bce57b2bb6b7b7d3b201d`.
CrispWright integration and further browser qualification remain open.

## External consumer check for the original API package

Two builds using Node 26.4.0 and npm 11.17.0 on macOS arm64
produced identical tarballs. The package SHA-256 was
`deb914177e3f52371eee56ff21d555f8e9513664cfdd4c63a0177add42964aa0`.

The tarball installed offline into a fresh project as the sole dependency.
The [6502](PORTABLE-6502-PROBE.md) and [Z80](PORTABLE-Z80-PROBE.md)
fixtures used the package import in place of their source imports.
Both matched their source-reference JSON output byte for byte. Deno
2.7.7 type-checked a separate consumer using the declarations from the
installation, including checks for a wrong port callback type and a
machine-layer method on the Z80 core. Each constructor also ran when
loaded by relative URL from the packaged ESM entry point in Deno.

This is a local package candidate. Registry publication, a CrispWright
consumer of this artifact, and machine-level APIs remain separate
milestones.
