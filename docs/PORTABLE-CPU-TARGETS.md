# Cross-build the 6502 and Z80 probes

The build script emits the two standalone CPU probes with Deno. Both
contain their fixture and CPU modules. The result is a single console
executable per fixture. Run these commands from the repository root:

```sh
sh scripts/build-portable-cpu-probes.sh x86_64-unknown-linux-gnu out/linux-x64
sh scripts/build-portable-cpu-probes.sh x86_64-pc-windows-msvc out/windows-x64
```

Deno downloads a runtime for each target on its first build. Use the same
source checkout to generate the reference output:

```sh
node scripts/probe-portable-6502.mjs > 6502.json
node scripts/probe-portable-z80.mjs > z80.json
```

Run the respective executables on the target system from a directory
with no source modules. Check both exit codes and compare the emitted JSON
to the reference. If the shell converts line endings, normalize only the
final newline before comparing. The [6502 probe](PORTABLE-6502-PROBE.md) and
[Z80 probe](PORTABLE-Z80-PROBE.md) describe what the fixtures assert.

## Build evidence

Deno 2.7.7 built all four executables on macOS arm64. The ELF files use the
GNU/Linux x86-64 dynamic loader. Both Windows files are x86-64 PE32+
console executables. The on-demand Windows workflow builds both probes
with Deno 2.7.7 and compares their output to the reference hashes after
relocation. The first run is pending. Installation remains a separate check.
[Windows probe run](https://github.com/CrispStrobe/cw-board/actions/runs/49640643845)

| Target | 6502 bytes | Z80 bytes |
| --- | ---: | ---: |
| GNU/Linux x86-64 | 95,627,435 | 95,633,741 |
| Windows x64 | 94,583,133 | 94,589,439 |

Both GNU/Linux executables exited with status 0 in a diskless Debian 13
x86-64 guest under QEMU 11.0.2 with TCG on macOS arm64. The guest booted
the checksum-verified Debian netboot kernel and initramfs. An appended
initramfs contained the executables and a short init script. The script
launched each executable from `/tmp` with a clean environment and
recorded its output and exit status over the serial console. The guest
had one virtual CPU, 896 MiB of RAM, and no disk or network devices.
[Debian netboot images](https://deb.debian.org/debian/dists/trixie/main/installer-amd64/current/images/netboot/debian-installer/amd64/)

On Linux 6.12.117+deb13-amd64, the full JSON lines matched the Node 26.4.0
reference from macOS byte for byte:

| Fixture | Output SHA-256 |
| --- | --- |
| 6502 and W65C02 | `322b3b6074158f4c8a4167b458d7fd0bc1fccf15ea5f21b78baf54543a54a91c` |
| Z80 | `bfd639d04b03ec270572c6db09802cdd1b468ac2de67a0936f6a3f29d15615b6` |
