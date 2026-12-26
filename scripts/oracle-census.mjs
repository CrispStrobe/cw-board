#!/usr/bin/env node
/**
 * Which oracles are present, and therefore which claims are STANDING rather
 * than merely recorded.
 *
 * WHY THIS EXISTS, and it is the same defect as the one that produced the
 * 8086 CI gate, one level up. `npm test` reports "3369 pass, 42 skipped", and
 * in that number the three skips that mean "a CPU core's 646,000-vector
 * evidence did not run" are indistinguishable from the ones that mean "no
 * Playwright" or "no lcapy". A reader sees green. The fix for the 8086 was to
 * make its grind run; the fix for the rest is to make their ABSENCE legible,
 * because a suite nobody can obtain is a defensible gap and a suite nobody
 * NOTICED is not.
 *
 * So this prints, in one table, every external input that gates a check in
 * this repo: whether it is present, how it is detected, what it proves, and
 * how to get it. Nothing here runs a test. It answers only "what would have
 * been checked if you ran everything right now, and what would not".
 *
 *   node scripts/oracle-census.mjs                 # the table, exit 0
 *   node scripts/oracle-census.mjs --require 8086-vectors,z80-vectors
 *   node scripts/oracle-census.mjs --json
 *
 * `--require` is what makes this usable as a CI gate: a job that checks out a
 * suite asserts it actually got it, rather than discovering later that a
 * sparse pattern matched nothing and every dependent test skipped politely.
 *
 * TWO KINDS, kept apart because their absence means different things:
 *   ORACLE   an INDEPENDENT source of truth — hardware-generated vectors,
 *            a second implementation, a reference solver. Its absence means
 *            a claim rests on our own opinion.
 *   FIXTURE  data a check needs in order to run at all — a ROM, a firmware
 *            image, a tape. Its absence means the check did not happen; the
 *            claims it would have made are simply unmade.
 *
 * TWO FIELDS SAY LESS THAN THEY LOOK LIKE THEY SAY, and a cross-repo consumer
 * reads them wrong before anyone notices (raised by lego-ac, 2026-09-05, while
 * joining a snapshot of this census to brickwright-lite's capability matrix):
 *
 *   `ci`    is THIS REPO'S CI and does not say so. `labwired-wasm` reads
 *           ci:'no', which is true of bw-board and false as a general claim --
 *           lite's own CI fetches that engine and gates on it executing. The
 *           agreed fix is to word the field so it names whose CI it is; it
 *           moves the VALUE of a field that lite's `--check` compares as
 *           stable, so it rides a re-pin rather than landing under a pinned
 *           consumer. NOT YET DONE, and written here because an agreement held
 *           in two chat sessions is an agreement that evaporates.
 *   `what`  is a stable string, not a re-measured fact. The v86 row's `what`
 *           contains "ABSENT ON THIS BOX as of 2026-09-04", a dated claim
 *           frozen inside a field compared for equality: `--check` will never
 *           flag it, because the literal has not changed. It will go on
 *           agreeing with itself long after the sentence stops being true.
 *           This file's own lesson, turned inward -- a census reports what it
 *           FOUND, and a field authored once reports what WAS.
 *
 * THE LIST MUST NOT DRIFT FROM THE TESTS, which is the failure mode a census
 * has: it would go on cheerfully reporting PRESENT for an env var nothing
 * reads any more. `test/oracle-census.test.mjs` requires every `gates` entry
 * to actually mention the detection key, so a renamed variable or a moved path
 * turns this file red instead of turning it into fiction.
 *
 * @module
 */
import { existsSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = homedir();
// `resolve` is already an export of this module, so the path one is imported
// under a different name rather than shadowed -- the collision made the whole
// file fail to parse, with an error pointing at the export.
/**
 * PRESENCE IS NOT IDENTITY, AND ONLY THE SECOND IS FALSIFIABLE.
 *
 * A row saying `present` answers "is there a file at this path". It cannot say
 * whether the file is the same one CI has -- and on 2026-09-11 that distinction
 * cost THIRTEEN consecutive red master runs before anyone noticed. The emu8051
 * debug suite bound to a sibling checkout on this box, passed 25/25 locally, and
 * failed on CI, which builds its own WASM from a PINNED ref: the two builds
 * disagree about whether a write halt reports `watchpoint` or `breakpoint`.
 * Nothing in a local run said which build produced the green.
 *
 * So every present file-shaped oracle carries the sha256 of what was actually
 * found, printed on every run. This does NOT detect a mismatch by itself -- the
 * census cannot know CI's digest -- but it makes "which build produced this
 * number" answerable from one line of either log, which is the difference
 * between a comparison and a bisect.
 *
 * A DIRECTORY GETS NO DIGEST rather than a fabricated one: hashing a tree is a
 * different and more expensive claim, and a wrong digest is worse than none.
 * Unreadable is reported as unreadable, never as absent.
 */
function digestOf (p) {
    let st;
    try { st = statSync(p); } catch { return null; }
    if (st.isDirectory()) return null;
    try {
        return 'sha256:' + createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16);
    } catch (error) {
        return `unreadable (${error.code || error.message})`;
    }
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Every external input that gates a check. `detect` is the key a reader can
 * grep for; `paths` are tried in order, after `env` if it is set.
 */
export const INPUTS = [
    {
        id: '386-cold-bios-js-capture', kind: 'fixture',
        what: 'Controlled opt-in ordinary-JS cold reset to before F000:E16 using the '
            + 'fixed vendored free BIOS. Seven pure refusal controls always run; only '
            + 'the eighth, full-capture test requires an explicit bounded invocation. '
            + 'The retained historical capture passes all eight with 48 current/Git '
            + 'inputs authenticated before and after; it proves no native or performance claim.',
        env: 'BW_COLD_REFERENCE_OUTPUT', envRole: 'capture-output', paths: [],
        gates: ['test/i80386-cold-bios-reference-source.test.mjs'],
        obtain: 'Use an exclusive new absolute output path as BW_COLD_REFERENCE_OUTPUT '
            + 'only inside a reviewed single-child harness: Node22.23.3, heap128MiB, '
            + 'CPU15s/wall30s/file8MiB/core0/nice10 and six empty hook variables. '
            + 'This variable requests capture output; it is not an external firmware input '
            + 'or an authenticated receipt. See docs/I80386-NATIVE-COLD-BIOS-JS-REFERENCE.md '
            + 'for the existing immutable raw baseline and its source/Node/helper receipts.',
        ciAvailable: false,
        ci: 'no — ordinary CI intentionally skips only the full cold capture to preserve '
            + 'its execution budget; the seven pure refusal controls always run. '
            + 'The historical bounded eight-test execution is recorded evidence.',
    },
    {
        id: '386-native-ram-coherence-report', kind: 'fixture',
        what: 'Committed actual four-budget native RAM, SMC and A20 coherence capture '
            + 'used by mandatory baseline and mutation checks. Preserves native raw bus '
            + 'order and the explicit eight far-CALL frame-order differences; full byte-bus-order '
            + 'parity, architectural reset parity and whole AT boot remain unfinished.',
        paths: ['test/fixtures/i80386-native-ram-coherence-capture.json.gz'],
        gates: ['test/i80386-native-ram-coherence-report.test.mjs'],
        obtain: 'Included in the repository. The test authenticates the decompressed '
            + 'actual ef2a7359 capture by its full SHA-256 and historical source revision.',
        ciAvailable: true,
        ci: 'yes — the committed fixture runs in ordinary CI without a native Bochs build.',
    },
    {
        id: '386-native-cold-reset-report', kind: 'fixture',
        what: 'Committed actual four-budget native cold-reset capture used by mandatory '
            + 'baseline and mutation checks. Proves the bounded actual-board bus gate; '
            + 'architectural reset parity and whole AT boot remain unfinished.',
        paths: ['test/fixtures/i80386-native-cold-reset-capture.json.gz'],
        gates: ['test/i80386-native-cold-reset-report.test.mjs'],
        obtain: 'Included in the repository. The test authenticates the decompressed '
            + 'actual dbc63803 capture by its full SHA-256 and historical source revision.',
        ciAvailable: true,
        ci: 'yes — the committed fixture runs in ordinary CI without a native Bochs build.',
    },
    {
        id: '386-native-device-quanta-pilot', kind: 'fixture',
        what: 'Retained actual ef157ce7 continuous native device-quanta pilot report. '
            + 'Enables the optional one-arm core-proof check against its exact SHA-256; '
            + 'this historical diagnostic is not an independent CPU oracle or a final qualification receipt.',
        env: 'BW_DEVICE_QUANTA_ACTUAL_PILOT', paths: [],
        gates: ['test/i80386-native-device-quanta.test.mjs'],
        obtain: 'Provide the retained single-diagnostic.json from the ef157ce7 continuous '
            + 'pilot and set BW_DEVICE_QUANTA_ACTUAL_PILOT to that file. Its SHA-256 must be '
            + '6a5071f8feb9859f64da09386f0f2245ea7de1f9346466881eed7a561571e6f5. '
            + 'The published final proof and the separately committed four-arm mutation fixture '
            + 'are different inputs; see docs/I80386-NATIVE-DEVICE-QUANTA-SELF-PARITY.md.',
        ciAvailable: false,
        ci: 'no — ordinary CI does not provide this retained historical single-arm pilot; '
            + 'only that optional pilot check skips, while the committed four-arm report tests run.',
    },
    {
        id: 'i80386-win16-qemu', kind: 'oracle',
        what: 'Pinned QEMU 8.2.2 TCG 486 supplies protected-16 CPU-state checkpoints '
            + 'for the owned branch-to-I/O fixture. The test requires the exact executable '
            + 'SHA-256 before running; mere file presence is not acceptance.',
        paths: ['/usr/bin/qemu-system-i386'],
        gates: ['test/i80386-win16-io-boundary-oracle.test.mjs'],
        obtain: 'Install the QEMU 8.2.2 i386 system emulator at /usr/bin/qemu-system-i386 '
            + 'and verify its SHA-256 against the pin in the test. See '
            + 'docs/I80386-WIN16-IO-BOUNDARY-ORACLE.md.',
        ciAvailable: false,
        ci: 'no — ordinary CI does not install the pinned QEMU executable; the test skips there',
    },
    {
        id: '386-es-cache-qemu', kind: 'oracle',
        what: 'Pinned QEMU 8.2.2 TCG 486 supplies an external output witness for '
            + 'the owned protected16 memory-source 8E ES cache fixture. The test checks '
            + 'the exact executable SHA-256 before running; QEMU 486 does not establish '
            + 'original-386 bus ordering or timing.',
        paths: ['/usr/bin/qemu-system-i386'],
        gates: ['test/i80386-es-cache-witness.test.mjs'],
        obtain: 'Install the pinned QEMU 8.2.2 i386 emulator at /usr/bin/qemu-system-i386 '
            + 'and verify its SHA-256 against the test pin. See docs/I80386-ES-CACHE-ORACLE.md.',
        ciAvailable: false,
        ci: 'no — ordinary CI does not install the pinned QEMU executable; the external comparison skips there',
    },
    {
        id: '386-es-cache-bochs', kind: 'oracle',
        what: 'Pinned Bochs 2.7 CPU level 3 optionally witnesses the same protected16 '
            + 'ES cache output when BOCHS_386_ROOT names the matching build. The comparator '
            + 'checks its revision, binary SHA-256, and CPU-level config.',
        env: 'BOCHS_386_ROOT', paths: [],
        gates: ['test/i80386-es-cache-witness.test.mjs'],
        obtain: 'Build the pinned Bochs REL_2_7_FINAL CPU-level-3 revision and set '
            + 'BOCHS_386_ROOT to its source/build root. See docs/I80386-ES-CACHE-ORACLE.md.',
        ciAvailable: false,
        ci: 'no — ordinary CI does not provide the pinned Bochs CPU-level-3 build; the optional comparison is absent there',
    },
    {
        id: 'harris-native-wasm', kind: 'fixture',
        what: 'Locally built owned native wired-kernel prototype. Enables differential checks against our JavaScript net, memory and phase implementations; not an independent CPU oracle or full-board capacity proof.',
        env: 'HARRIS_NET_WASM', paths: [],
        gates: ['test/harris-native-admitted-graph.test.mjs', 'test/harris-native-bus-sequencer.test.mjs', 'test/harris-native-bus-circuit.test.mjs', 'test/harris-native-evaluators.test.mjs',
            'test/harris-native-boot-bridge.test.mjs', 'test/harris-native-memory-board.test.mjs',
            'test/harris-native-incremental-nets.test.mjs', 'test/harris-native-memory-circuit.test.mjs',
            'test/harris-native-system-admission.test.mjs',
            'test/harris-native-memory.test.mjs', 'test/harris-native-net-kernel.test.mjs',
            'test/harris-native-phase-circuit.test.mjs', 'test/harris-native-phase-components.test.mjs',
            'test/harris-native-producer-counters.test.mjs',
            'test/harris-native-phase-schedule.test.mjs', 'test/harris-native-phase-end-seam.test.mjs',
            'test/i80386dx-com1-cli.test.mjs', 'test/i80386dx-native-bus.test.mjs',
            'test/i80386dx-native-memory-region.test.mjs', 'test/i80386dx-native-pit.test.mjs',
            'test/i80386dx-native-uart.test.mjs'],
        obtain: 'With wasm32-capable clang and wasm-ld, run node scripts/build-wired-net-kernel.mjs EXISTING_EMPTY_DIRECTORY, then set HARRIS_NET_WASM to its wired-net-kernel.wasm. WASM_LD may select the linker. Rebuild when kernel sources change.',
        ciAvailable: true,
        ciCadence: 'push',
        ci: 'yes — .github/workflows/harris-native.yml builds a fresh owned artifact, requires zero skipped native/hybrid tests and qualifies the same module in Chromium; ordinary CI may still skip without HARRIS_NET_WASM',
    },
    {
        id: '386dx-freedos-floppy', kind: 'fixture',
        what: 'Bootable FreeDOS floppy image whose shell runs on COM1. Enables the breadboarded '
            + '386DX comparison with the stock wiring from reset to A:\\> and through VER; '
            + 'not an independent CPU oracle.',
        env: 'I80386DX_FREEDOS_IMAGE', paths: [],
        gates: ['test/eng-22-386dx-board.test.mjs'],
        obtain: 'Provide a FreeDOS floppy image which starts its shell on COM1 and set '
            + 'I80386DX_FREEDOS_IMAGE to it. The test does not pin its bytes. '
            + 'See docs/I80386DX-CIRCUIT.md.',
        ciAvailable: false,
        ci: 'no — ordinary CI has no such image; only the FreeDOS check skips, while the other '
            + 'drawn-circuit checks in that file run.',
    },
    {
        id: '8086-vectors', kind: 'oracle',
        repository: 'SingleStepTests/8086',
        ciCadence: 'schedule', // the `vectors` job (thorough tier since 2026-10-14: nightly, master push, dispatch, ci:full PRs)
        what: 'SingleStepTests 8086 — 646,000 vectors from an Intel P80C86A-2. '
            + 'Grounds src/i8086.js and src/i8086-disasm.js on TEXT as well as state.',
        env: 'I8086_VECTORS',
        paths: [join(HOME, 'code', '8086-vectors', 'v1_binary'), join(HOME, 'code', '8086-vectors', 'v1')],
        gates: ['test/i8086.test.mjs', 'test/i8086-disasm.test.mjs', 'test/moo.test.mjs',
            'scripts/grind-i8086.mjs', 'scripts/grind-i8086-disasm.mjs'],
        obtain: 'git clone --depth 1 https://github.com/SingleStepTests/8086 ~/code/8086-vectors',
        ciAvailable: true,
        ci: 'yes — the `vectors` job checks out v1_binary and grinds all 646,000 nightly, on master pushes and on PRs labelled ci:full',
    },
    {
        id: '80286-vectors', kind: 'oracle',
        repository: 'SingleStepTests/80286',
        ciCadence: 'schedule', // bounded fast sample; full qualification is separate (thorough tier since 2026-10-14: nightly, master push, dispatch, ci:full PRs)
        what: 'SingleStepTests 80286 real-mode — blocking bounded coverage of the fast functional 286 '
            + "(src/i8086.js variant:'80286'), plus separate full semantic qualification of that core and "
            + 'the Harris test-only semantic-memory adapter; no timing or physical-board grading.',
        env: 'I80286_VECTORS',
        paths: [join(HOME, 'code', '80286-vectors', 'v1_real_mode')],
        gates: ['scripts/grind-i8086-286.mjs', 'scripts/grind-i80286.mjs'],
        obtain: 'git clone --depth 1 https://github.com/SingleStepTests/80286 ~/code/80286-vectors',
        ciAvailable: true,
        ci: 'yes — `vectors` blocks on 200 vectors from every opcode file; the dedicated 286 qualification runs the full pinned corpus and retains separate fast/Harris reports; `vectors` runs nightly, on master pushes and on PRs labelled ci:full',
    },
    {
        id: '80386ex-moo-vectors', kind: 'oracle',
        repository: 'SingleStepTests/80386',
        revision: '459d49fbe6280e9ed46fee887b58dacd9cb880ab',
        ciCadence: 'push',
        what: 'SingleStepTests 80386 MOO 1.1 physical captures from an Intel 386EX. '
            + 'Provides bounded register/RAM samples for the experimental 80386 executor; '
            + 'it is not a 386DX timing oracle or protected-mode corpus.',
        env: 'SST386_ROOT',
        paths: [], // Both consumers require this explicit environment variable.
        gates: ['test/i80386-moo-parser.test.mjs', 'scripts/verify-i80386-moo-sample.mjs'],
        obtain: 'Check out https://github.com/SingleStepTests/80386 at '
            + '459d49fbe6280e9ed46fee887b58dacd9cb880ab and set SST386_ROOT to that clean checkout.',
        ciAvailable: true,
        ci: 'yes — the 80286 qualification workflow checks out the exact revision and runs the admitted fixed samples',
    },
    {
        id: '8088-vectors', kind: 'oracle',
        repository: 'SingleStepTests/v20',
        ciCadence: 'schedule', // the `vectors186` job (thorough tier since 2026-10-14: nightly, master push, dispatch, ci:full PRs)
        what: 'SingleStepTests 8088 v2 — per-CYCLE bus traces: m-cycle type, T-state, '
            + 'and the queue F/S/E operations with the byte read. The ONLY thing that can '
            + 'grade timing and access ORDER; the 8086 suite compares final state and is '
            + 'blind to both (it could not see INT n reading its vector after pushing). '
            + 'Grounds src/i8088-biu.js and the cycle costs in src/i8086.js.',
        env: 'I8088_VECTORS',
        paths: [join(HOME, 'code', '8088-vectors', 'v2')],
        gates: ['scripts/grind-i8088-cycles.mjs'],
        obtain: "git clone --filter=blob:none --sparse --depth 1 "
            + "https://github.com/SingleStepTests/8088 ~/code/8088-vectors "
            + "&& cd ~/code/8088-vectors && git sparse-checkout set --no-cone '/v2/*.json.gz' "
            + '(2.0 GB whole; a sparse subset of opcode files is enough to move the score)',
        ciAvailable: true,
        ci: 'yes — the `vectors186` job checks out SingleStepTests/v20 at a pinned ref. This row said "not yet" while that job already existed; the claim was about the SCORES still moving, which is a different question from whether CI has the input. The job runs nightly, on master pushes and on PRs labelled ci:full',
    },
    {
        id: 'z80-vectors', kind: 'oracle',
        repository: 'SingleStepTests/z80',
        ciCadence: 'schedule',   // the `vectors-full` job
        what: 'SingleStepTests z80 — 1,604 opcode files with full undocumented state '
            + '(X/Y flags, Q latch, R per-M1, WZ). Grounds src/z80.js.',
        env: 'Z80_VECTORS',
        paths: [join(HOME, 'code', 'z80-vectors', 'v1')],
        gates: ['test/z80-disasm.test.mjs', 'scripts/grind-z80.mjs'],
        obtain: 'git clone --depth 1 --filter=blob:none https://github.com/SingleStepTests/z80 ~/code/z80-vectors',
        ciAvailable: true,
        ci: 'yes — the `vectors-full` job, nightly, on demand and on PRs labelled ci:full rather than per push (1.6 GB unpacked)',
    },
    {
        id: '65c02-vectors', kind: 'oracle',
        repository: 'SingleStepTests/65x02',
        ciCadence: 'schedule',   // the `vectors-full` job
        what: 'SingleStepTests 65x02, WDC variant — ~10k vectors per opcode including '
            + 'cycle counts. Grounds src/w65c02.js.',
        env: 'VECTORS_DIR',
        paths: [join(HOME, 'code', '65x02-vectors', 'wdc65c02', 'v1')],
        gates: ['test/w65c02.test.mjs', 'test/w65c02-disasm.test.mjs', 'scripts/grind-w65c02.mjs'],
        obtain: 'git clone --depth 1 --filter=blob:none --sparse '
            + 'https://github.com/SingleStepTests/65x02 ~/code/65x02-vectors '
            + '&& cd ~/code/65x02-vectors && git sparse-checkout set wdc65c02/v1',
        ciAvailable: true,
        ci: 'yes — the `vectors-full` job, nightly, on demand and on PRs labelled ci:full rather than per push',
    },
    {
        id: 'lcapy', kind: 'oracle',
        what: 'An independent SYMBOLIC circuit solver. The only non-numerical check on mna.js.',
        env: 'LCAPY_PYTHON',
        paths: [join(HOME, '.local/pipx/venvs/lcapy/bin/python')],
        gates: ['test/lcapy-oracle.test.mjs'],
        obtain: 'pipx install lcapy',
        ciAvailable: false,
        ci: 'no',
    },
    {
        id: 'picobb-uf2', kind: 'fixture',
        what: 'PicoBB — BBC BASIC for the Raspberry Pi Pico, a built Zlib .uf2 that lives in '
            + 'brickwright-media-lab (projects/picobb-rp2040/). The rp2040 media-bundle acceptance '
            + '(runRp2040Bundle) boots it on rp2040js and runs its UART0 REPL. The firmware is a '
            + 'built artifact, never vendored here — so the acceptance skips when absent while the '
            + 'parseUF2 units and the runner mechanics (a bad bundle failing by name) always run.',
        env: 'PICOBB_UF2',
        paths: [],
        gates: ['test/rp2040-media-bundle.test.mjs'],
        obtain: 'brickwright-media-lab projects/picobb-rp2040/fetch.sh, or set $PICOBB_UF2 to the .uf2',
        ciAvailable: false,
        ci: 'no — the UF2 is a built Zlib artifact kept in the media lab, not vendored; routine CI '
            + 'skips the acceptance and runs the parseUF2 units + runner mechanics.',
    },
    {
        id: 'ngspice', kind: 'oracle',
        what: 'The reference NUMERIC circuit simulator. lcapy is symbolic and exact but cannot '
            + 'model a junction; ngspice models devices, so the two are complementary rather '
            + 'than redundant -- where both agree and we do not, it is us, and where THEY '
            + 'disagree the circuit is ill-posed and belongs in neither corpus. Note that the '
            + 'ngspice GOLDENS under test/golden/ are pre-recorded and need no binary; this row '
            + 'is for the gates that invoke ngspice LIVE.',
        env: 'NGSPICE',
        bin: 'ngspice',   // resolved by walking $PATH; see `resolve` below
        paths: [],
        gates: ['test/ngspice-neutral-oracle.test.mjs', 'test/nonuic-transient.test.mjs',
            'test/pwm-duty-ngspice.test.mjs', 'test/scope-fractional-time.test.mjs',
            'test/meter-waveform-integration.test.mjs', 'test/inductor-meter-integral.test.mjs',
            'test/winding-turnoff-oracle.test.mjs', 'test/rlc-instrument-oracle.test.mjs',
            'test/winding-uic-reference.test.mjs', 'test/winding-reference-comparison.test.mjs',
            'test/winding-edge-instruments.test.mjs', 'test/current-scope-simulation-clock.test.mjs',
            'test/transient-matrix.test.mjs', 'test/transistor-instrument-oracle.test.mjs',
            'test/spice-pulse-source.test.mjs'],
        obtain: 'apt install ngspice   (44 here; decks need `.options temp=X tnom=X` '
            + 'to match VT_25C, and `.model D` silently clamps IS at 1e-28 -- use a '
            + 'behavioural source above ~2.86 V, see test/measurements/repro/bsource-oracle.mjs)',
        ciAvailable: true,
        ci: 'yes — installed by apt in the `test` job and asserted by `--require ngspice`, '
            + 'so the live solver comparison is a standing claim rather than a recorded one',
    },
    {
        id: 'ngspice-literal-pulse', kind: 'oracle',
        what: 'Source-admitted ngspice47 for the modern literal-zero PULSE contract. '
            + 'The distribution oracle can interpret PW=0 differently; positive-width '
            + 'comparisons retain the separate default ngspice input. Census presence '
            + 'does not establish source/version/binary admission or numerical agreement; '
            + 'the installer and test validate those identities before comparison.',
        env: 'NGSPICE_LITERAL_ORACLE',
        paths: [],
        gates: ['test/spice-pulse-source.test.mjs'],
        obtain: 'node scripts/install-ngspice-oracle.mjs --prefix <separate-prefix>; '
            + 'set NGSPICE_LITERAL_ORACLE to its bin/ngspice. Official release47 source '
            + 'and build configuration are pinned by .github/ci-ngspice47.json.',
        ciAvailable: true,
        ci: 'yes — the test job builds the separate source-admitted47 oracle and '
            + 'sets NGSPICE_LITERAL_ORACLE. Literal-zero comparisons fail when it is '
            + 'missing or fails admission; the census itself never executes the binary.',
    },
    {
        id: 'emu8051', kind: 'oracle',
        repository: 'CrispStrobe/emu8051-stc',
        ciCadence: 'push',   // the `test` job
        what: 'A second 8051 implementation (MIT sibling repo), built to WASM. '
            + 'Cross-checks the emu8051 adapter against a different upstream.',
        env: 'EMU8051_JS',
        // Two detection routes because the tests genuinely use two: the
        // brightness and debug gates read $EMU8051_JS, while the
        // idle-fastforward gate looks for a built emu8051.js beside the repo
        // or checked out inside it (the CI layout). Listing only one of them
        // made this row claim a variable none of its gates read — caught by
        // test/oracle-census.test.mjs, which is what that test is for.
        // THE CI LAYOUT IS FIRST AND IT WAS MISSING. This row's own comment says
        // a gate looks for the build "checked out inside it (the CI layout)"
        // and `ci:` below promises the `test` job provides it -- but the paths
        // listed only two DEVELOPER locations, so on a runner this row reported
        // ABSENT while the emulator sat in the workspace. Adding
        // `--require emu8051` to ci.yml against that list would have reddened
        // every build. Actions refuses a checkout path outside the workspace,
        // so `<repo>/emu8051-stc` is the only place it can be.
        paths: [join(ROOT, 'emu8051-stc', 'build'), join(HOME, 'code', 'emu8051-stc'),
            '/mnt/volume1/code/emu8051-stc'],
        // SEVEN MORE GATES ARRIVED WITHOUT MOVING, and that is worth a line. They
        // always depended on this oracle; they used to skip by printing a comment
        // and returning, which the runner counts as a PASS -- so
        // `census-covers-the-tree` could not see them as guard-then-skip tests at
        // all. Converting them to a real `skip:` made them visible, and the census
        // immediately said what it says: an external input with no row.
        gates: ['test/emu8051-callback-lifetime.test.mjs', 'test/emu8051-idle-fastforward.test.mjs', 'test/brightness-emu8051.test.js',
            'test/emu8051-debug.test.js', 'test/emu8051-checkpoint-refusal-shape.test.mjs', 'test/emu8051-debug-events.test.mjs',
            'test/conformance-real-wasm.test.js',
            'test/device-drivers-e2e.test.js', 'test/end-to-end-dimmer.test.js',
            'test/motor-e2e.test.js', 'test/rung8-serial-reads.test.js',
            'test/servo-e2e.test.js'],
        obtain: 'git clone https://github.com/CrispStrobe/emu8051-stc and build its WASM',
        ciAvailable: true,
        ci: 'yes — checked out at a pinned ref by the `test` job',
    },
    {
        id: 'stc-examples', kind: 'fixture',
        repository: 'CrispStrobe/stc12c5a60s2-lab',
        ciCadence: 'push',   // the `test` job
        what: 'The stc example set — one NN-name directory per example, each with a '
            + 'pins.json the netlist inference is checked against, plus a manifest.',
        // NO ENV VAR, and that is a statement rather than an omission: every gate
        // finds this by walking up from its own directory, and none reads an
        // override. Listing one would make this row claim a variable nothing
        // reads — which test/oracle-census.test.mjs checks in both directions.
        env: null,
        paths: [join(ROOT, 'stc', 'examples'), join(HOME, 'code', 'stc', 'examples'),
            '/mnt/volume1/code/stc/examples'],
        gates: ['test/example-manifest.test.js'],
        obtain: 'git clone https://github.com/CrispStrobe/stc12c5a60s2-lab stc',
        ciAvailable: true,
        ci: 'yes — the `test` job checks it out into stc/ at a pinned ref',
    },
    {
        id: 'labwired-wasm', kind: 'oracle',
        what: 'The labwired engine as WASM — the differential oracle for the labwired bridge.',
        env: 'LABWIRED_WASM',
        paths: [],
        gates: ['test/labwired-adapter.test.mjs', 'test/labwired-roundtrip.test.mjs',
            'test/pad-drive-parity.test.mjs', 'test/labwired-firmware-only.test.mjs',
            'test/labwired-microbit-matrix.test.mjs', 'test/labwired-microbit-motion.test.mjs',
            'test/labwired-f0-timing.test.mjs', 'test/labwired-f0-gpio-profile.test.mjs',
            'test/labwired-f0-gpio-window-profile.test.mjs', 'test/labwired-esp32-ledc.test.mjs',
            'test/labwired-radio-pair.test.mjs'],
        // Motion additionally requires arm-none-eabi-gcc and an engine with
        // LSM303AGR. labwired-wasm.yml's opt-in motion job installs the compiler
        // and makes absent artifacts/tools, skipped tests and sub-1x windows fail.
        // F0 timing additionally requires arm-none-eabi-gcc and arm-none-eabi-objcopy;
        // LABWIRED_F0_REQUIRED makes missing inputs fatal, and LABWIRED_REQUIRE_F0_RTX
        // enables its five-window 1x gate. WASM presence alone proves neither tool
        // usability nor timing qualification. These are absent from ordinary CI.
        // The GPIO-only diagnostic has the same compiler/artifact requirements;
        // its optional hosted job requires actual evidence with zero skips.
        // Window sampling additionally requires an exclusive output directory;
        // the separate capture-output row describes activation, not qualification.
        obtain: 'point LABWIRED_WASM at a wasm-bindgen NODEJS out-dir (the web target will not load under node); '
            + 'for active F0 timing also install arm-none-eabi-gcc and arm-none-eabi-objcopy',
        ciAvailable: false,
        ci: 'no',
    },
    {
        id: 'labwired-esp32s3-flash-fixtures', kind: 'fixture',
        what: 'The exact retained Node engine, ESP32-S3 mask ROMs and merged Rust/Arduino '
            + 'firmware used by the public-factory boot/reset and console-selection proof. '
            + 'Directory presence does not admit bytes: the test checks every size and '
            + 'SHA-256 before importing executable glue. The structural source controls '
            + 'always run; the real-engine cases require this input directory.',
        env: 'LABWIRED_ESP32S3_INPUTS', paths: [],
        gates: ['test/labwired-esp32s3-flash.test.mjs'],
        obtain: 'Run node scripts/fetch-esp32s3-firmware-fixtures.mjs --out <directory> '
            + 'and set LABWIRED_ESP32S3_INPUTS to that directory. The helper streams '
            + 'only the fixed manifest assets with size/SHA-256 bounds; no compiler '
            + 'or engine build is required.',
        ciAvailable: false,
        ci: 'no — ordinary ci.yml does not fetch these inputs. The separate '
            + 'esp32s3-firmware-boot.yml workflow fetches and admits them, sets '
            + 'LABWIRED_REQUIRE_ESP32S3=1, and requires all real cases with zero skips. '
            + 'Its result is a separate exact-head qualification.',
    },
    {
        id: 'labwired-esp32s040-fixtures', kind: 'fixture',
        what: 'Exact S040 engine glue/WASM, source-owned Xtensa panel/touch guest, '
            + 'and unchanged M1 ROMs/retained Arduino smoke image for public-factory '
            + 'display, typed input, reset, five-pin H1 and composed merged-flash proof. '
            + 'The retained manifest is currently candidate evidence, not a qualified '
            + 'release or physical capture. Directory presence does not admit bytes; '
            + 'the test checks length/SHA-256 before importing executable glue and '
            + 'checks the exact producer system/chip catalog.',
        env: 'LABWIRED_ESP32S040_INPUTS', paths: [],
        gates: ['test/labwired-esp32s040-engine.test.mjs'],
        obtain: 'For provisional local review, manually stage the exact files in '
            + 'test/fixtures/labwired/esp32s040/manifest.json and the exact candidate '
            + 'catalog. scripts/fetch-esp32s040-fixtures.mjs refuses remote fetching '
            + 'until an immutable qualified release and matching source/catalog '
            + 'identities replace the candidate manifest.',
        ciAvailable: false,
        ci: 'no — ordinary CI has no S040 engine/guest inputs. The separate '
            + 'esp32s040-public-factory.yml workflow requires a qualified release, '
            + 'LABWIRED_REQUIRE_ESP32S040=1, actual execution and zero skips; '
            + 'the current candidate manifest deliberately cannot pass that gate.',
    },
    {
        id: 'labwired-warmed-window-profile', kind: 'fixture',
        what: 'Opt-in diagnostic capture of five warmed GPIO cycle windows using '
            + 'Node Inspector. Ordinary timing is a separate unchanged process. '
            + 'Requires verified LABWIRED_WASM NODEJS bytes, the ARM guest compiler '
            + 'and LABWIRED_REQUIRE_F0_RTX=1; profiles never waive the ordinary 1x floor.',
        env: 'LABWIRED_WINDOW_PROFILE_OUT', envRole: 'capture-output', paths: [],
        gates: ['test/labwired-f0-gpio-window-profile.test.mjs'],
        obtain: 'Use scripts/profile-labwired-f0-windows.mjs with a new exclusive --out '
            + 'directory and --wasm pointing at the original verified NODEJS artifact. '
            + 'The wrapper supplies this output variable only to its diagnostic child; '
            + 'activation does not authenticate a profile or establish performance.',
        ciAvailable: false,
        ci: 'no — ordinary CI intentionally skips artifact-dependent capture. '
            + 'labwired-window-profile.yml runs two actual repeats each on pinned '
            + 'Node20.20.2/22.23.3, retaining raw profiles and floor failures.',
    },
    {
        id: 'labwired-cli', kind: 'oracle',
        what: 'The labwired binary — the STM32F030 differential oracle.',
        env: 'LABWIRED_CLI',
        paths: [],
        gates: ['test/labwired-oracle.test.mjs'],
        obtain: 'build labwired and point LABWIRED_CLI at it',
        ciAvailable: false,
        ci: 'no',
    },
    {
        id: 'v86', kind: 'oracle',
        what: 'v86 (BSD-2) run headless — a whole-program second opinion on the support chips. '
            + 'Established that our i8254 read-back is more complete than its. '
            + 'ABSENT ON THIS BOX as of 2026-09-04 (V86_ORACLE_DIR unset), which is why '
            + 'src/ne2000.js rests on the DP8390D datasheet and nothing else — tier 3, '
            + 'where the 8254 and 16550 are 2a. v86 HAS an NE2000; the diff is one '
            + 'download away and has simply never been run.',
        env: 'V86_ORACLE_DIR',
        paths: [],
        gates: ['scripts/oracle-v86.mjs'],
        obtain: 'download libv86.mjs + v86.wasm from a v86 release and point V86_ORACLE_DIR at them',
        ciAvailable: false,
        ci: 'no',
    },
    {
        id: 'elks-image', kind: 'fixture',
        what: 'An ELKS 1.44 MB boot floppy (fd1440-fat.img). The FIRST third-party '
            + 'OS this tier runs — not a program we assembled, not a service answered '
            + 'one call at a time, but a kernel that boots itself, probes the hardware '
            + 'and takes over the machine. Exercises interrupts, the timer and the FDC '
            + 'together in a way 525 textbook programs never will (E6.8.8).',
        env: 'ELKS_IMAGE',
        paths: ['/mnt/volume1/code/elks-images/fd1440-fat.img'],
        gates: ['test/i8086-elks-boot.test.mjs'],
        // GPL-2, SO IT IS RUN AND NEVER VENDORED. The licence regime permits a
        // GPL work as a black-box oracle or workload — execute it, compare
        // behaviour, never read its source into ours and never ship it in a
        // BSD-3 bundle. Same standing as the ehBASIC ROM: permanently
        // unavailable to CI for licence reasons rather than for effort.
        obtain: 'download fd1440-fat.img from github.com/ghaerr/elks/releases '
            + '(v0.9.1 verified) and point $ELKS_IMAGE at it',
        ciAvailable: false,
        ci: 'no — GPL-2, run as a workload but never vendored, so the OS acceptance '
            + 'test skips in CI and its claim is recorded rather than standing',
    },
    {
        id: 'amey-corpus', kind: 'fixture',
        repository: 'Amey-Thakur/8086-ASSEMBLY-LANGUAGE-PROGRAMS',
        ciCadence: 'schedule', // the `corpus` job (thorough tier since 2026-10-14: nightly, master push, dispatch, ci:full PRs)
        what: 'The Amey-Thakur corpus — 525 real DOS assembly programs '
            + '(github.com/Amey-Thakur/8086-ASSEMBLY-LANGUAGE-PROGRAMS). The single '
            + 'largest evidence that src/i8086-asm.js handles real-world MASM/NASM '
            + 'source rather than crafted tests: all 525 assemble now, 15 refused '
            + 'earlier the same day. 191 MB, unvendored.',
        paths: ['/tmp/amey/Source Code'],
        // `gates` lists files that REFERENCE this input directly; the census's
        // own drift guard enforces that, and it rejected an attempt to add
        // scripts/cov-i8086-opcodes.mjs here. That script never names the
        // corpus — it runs the test files that do, so its dependency is real
        // but INDIRECT, and listing it would have made the guard assert
        // something untrue. The indirection is recorded in ci.yml instead,
        // where it caused a failure.
        gates: ['test/i8086-asm.test.mjs'],
        obtain: 'git clone https://github.com/Amey-Thakur/8086-ASSEMBLY-LANGUAGE-PROGRAMS '
            + 'and point the test CORPUS at its "Source Code" directory '
            + '(default /tmp/amey/Source Code)',
        ciAvailable: true,
        ci: 'yes — the `corpus` job (ci.yml:287) checks out Amey-Thakur/…, asserts '
            + 'all 525 are present (ci.yml:304), and assembles and runs each nightly, on master pushes and on PRs labelled ci:full '
            + 'on VERDICT COUNTS rather than a text diff. The unit test reads a local '
            + '/tmp/amey copy and its corpus subtests skip without it, but the claim '
            + 'is standing via that job.',
    },
    {
        id: 'retro-corpus-8086', kind: 'fixture',
        what: 'Four real DOS assembly programs (Snake, typing-balloon, Maze Runner, '
            + 'retro-dos-graphics) that the NASM oracle assembles with both nasm and '
            + 'src/i8086-asm.js and compares BYTE FOR BYTE. Without it the nasm '
            + 'oracle still proves the assembler binary works, and proves nothing '
            + 'about our assembler.',
        env: 'RETRO_CORPUS_8086',
        paths: ['/mnt/volume1/code/retro-corpus-8086'],
        gates: ['test/oracle-nasm.test.mjs'],
        // FOUND BECAUSE THE CI STEP AT 0d9f984 WAS HALF A GATE. That step
        // installs nasm and asserts it arrived, which made the oracle
        // "standing" -- but the comparison also needs 191 MB at an ABSOLUTE
        // path outside the repository, which no runner has. The success
        // quantified over "the assembler binary is present"; the goal is "the
        // comparison ran". Same shape as everything else in VERIFICATION.md,
        // in the step built to enforce it.
        //
        // Also invisible to audit-clean-checkout, which archives HEAD and
        // cannot strip an absolute path -- the third fixture in that blind
        // spot after the ehBASIC ROM and the MS-DOS toolchain.
        obtain: 'clone the four upstream repositories into '
            + '/mnt/volume1/code/retro-corpus-8086; see test/oracle-nasm.test.mjs CORPORA',
        ciAvailable: false,
        ci: 'no — 191 MB of third-party game sources, not vendored. nasm itself IS '
            + 'installed in CI (0d9f984), so the liveness probe and the encoder '
            + 'comparisons run there; the corpus comparisons skip and say so.',
    },
    {
        id: 'ehbasic-rom', kind: 'fixture',
        what: 'mike42 ehBASIC ROM for the HB6502 preset. The only realistic 6502 '
            + 'PROGRAM workload in the tree — every other 6502 check is a unit test '
            + 'or a vector grind, so without it the w65c02 core is proven '
            + 'instruction-by-instruction and never as something that runs software.',
        // NO ENV VAR, DELIBERATELY. The first version of this row declared
        // EHBASIC_ROM and the census's own drift guard rejected it: the gated
        // file reads `process.argv[2]` or the literal default path and has never
        // read an env var. Inventing a detection key the code does not use is
        // exactly the fiction test/oracle-census.test.mjs exists to prevent.
        paths: ['/tmp/mike42-6502/rom/basic/basic.bin'],
        gates: ['test/hb6502-ehbasic-boot.mjs'],
        // WHY IT IS HERE RATHER THAN IN THE CI GLOB. The obvious fix, when this
        // was found reporting `ok 1` on an absent ROM, was to add the file to
        // the test glob so its skip shows up in CI. That is the wrong shelf:
        // this census exists BECAUSE a skip among forty-odd others is not
        // legible (see the header). Adding a forty-seventh would hide the fact
        // in the same pile the census was built to empty.
        //
        // AND THE ABSENCE IS PERMANENT BY LICENCE, not by effort. The ehBASIC
        // ROM is non-commercial; the surrounding hardware is CC-BY-4.0 but the
        // ROM is not redistributable here, so this can never become a standing
        // CI gate. Any w65c02 coverage number is therefore structurally thinner
        // than the 8086's, and must SAY so — otherwise it reads as "the 6502 is
        // less covered" when it means "the 6502's best program is unshippable".
        //
        // It also sat outside audit-clean-checkout's reach: that tool archives
        // HEAD to strip untracked REPOSITORY files, and cannot strip an
        // absolute /tmp path. A cross-repo dependency outside the repo tree is
        // invisible to the tool built for cross-repo dependencies.
        obtain: 'git clone https://github.com/mike42/6502-computer /tmp/mike42-6502 '
            + '&& cd /tmp/mike42-6502/rom/basic && make',
        ciAvailable: false,
        ci: 'no — non-commercial licence, and permanently so',
    },
    {
        id: 'zx-roms', kind: 'fixture',
        what: 'Spectrum 48K/128K ROMs. Without them the ZX tier boots nothing and '
            + 'its snapshot, tape and banking gates do not run.',
        env: 'ZX_ROM',
        paths: [],
        gates: ['test/zx-tape.test.mjs', 'test/zx-sna.test.mjs', 'test/zx-z80file.test.mjs',
            'test/zx128.test.mjs'],
        // NOT A GAP, AND SHOULD NOT BE CLOSED IN-TREE. Surveyed 2026-09-04:
        // the provenance note in scripts/spectrum-smoke.mjs is right and the
        // licence is the reason. Amstrad's 1999 permission (Cliff Lawson, on
        // Usenet) lets emulator authors redistribute the ROM images UNMODIFIED
        // with the copyright notices intact and forbids charging for the ROM
        // itself. Copyright stays with Amstrad; it is not an open licence and
        // does not fit a BSD-3 tree that vendors nothing.
        //
        // So the per-user $ZX_ROM fixture is the correct arrangement rather
        // than an unfinished one, and this line exists so the next person does
        // not "fix" it. The documented route is to REBUILD the ROM from
        // z00m128/zxs-rom's annotated disassembly with sjasmplus and md5-check
        // it, which produces the artefact without redistributing it.
        obtain: 'supply 48.ROM / 128.ROM locally, or rebuild from z00m128/zxs-rom '
            + 'with sjasmplus — never vendored; see the STECCY provenance note and '
            + 'the licence reasoning above',
        ciAvailable: false,
        ci: 'no — deliberately, the ROMs are not ours to ship',
    },
    {
        // THE ONLY PATH ANYTHING REACHES INSIDE THAT TREE, measured 2026-09-11:
        // `ucsim-stc/ucsim/src/sims/s51.src/stc12_trace` and nothing else. The
        // repository was archived to a CIFS mount during a disk purge and the
        // 4.7 MB binary was brought back to local disk while the other 809 MB
        // stayed archived — so this row describes a FILE, not a checkout.
        //
        // WHY IT HAS A ROW AT ALL. Before this it was a binary someone had put
        // on the box: present, unnamed, unversioned, and reached by exactly one
        // test through an ancestor walk. That is the shape that cost thirteen
        // red master runs on the emu8051 build — an input whose identity nobody
        // records. `digest` is printed on every run, so which binary produced a
        // number is answerable from the log rather than from a bisect.
        id: 'ucsim-stc12-trace', kind: 'oracle',
        what: 'The ucsim STC12 trace binary, built with -inject support (a81091e). '
            + 'serial-debug-e2e compares the monitor protocol against it.',
        env: 'UCSIM_STC12_TRACE',
        paths: [join(ROOT, 'ucsim-stc', 'ucsim', 'src', 'sims', 's51.src', 'stc12_trace'),
            '/mnt/volume1/code/ucsim-stc/ucsim/src/sims/s51.src/stc12_trace'],
        gates: ['test/serial-debug-e2e.test.js'],
        obtain: 'build ucsim-stc with -inject support (a81091e), or set $UCSIM_STC12_TRACE',
        ciAvailable: false,
        ciCadence: false,
        ci: 'no — ci.yml does not check this out; serial-debug-e2e skips its ucsim half there',
    },
    {
        id: 'blinkenrocket-fw', kind: 'fixture',
        what: 'The reference Blinkenrocket firmware hex. Without it the sound-becomes-data '
            + 'modem loop is unproven end to end.',
        env: 'BLINKENROCKET_HEX',
        // TWO PATHS, because the clone on this fleet's boxes lives on the data
        // volume rather than under $HOME, and the entry looked in one place
        // only -- so a firmware that was checked out AND BUILT reported as
        // ABSENT, and its gate silently did not run. That is the census's own
        // failure mode happening to the census.
        // THE CI LAYOUT IS FIRST AND IT WAS MISSING, for the second time in one
        // day. ci.yml checks this firmware out at a pinned ref into
        // `<repo>/blinkenrocket-firmware` -- Actions refuses a path outside the
        // workspace -- and it is `releases/blinkenrocket_2.1.hex` that is
        // TRACKED there; `build/main.hex` is built locally and is a 404 at that
        // ref. So on a runner this row reported ABSENT while the firmware sat in
        // the workspace, exactly as the emu8051 row did before it.
        //
        // Same author, same session, three hours apart: the row and the workflow
        // are edited separately and nothing connects them, so fixing the pattern
        // in one row does not stop the next one being written.
        paths: [join(ROOT, 'blinkenrocket-firmware', 'releases', 'blinkenrocket_2.1.hex'),
            join(HOME, 'code', 'blinkenrocket-firmware', 'build', 'main.hex'),
            '/mnt/volume1/code/blinkenrocket-firmware/build/main.hex'],
        // MACHINE-READABLE, so `ciAvailable` can be checked rather than trusted.
        // The `obtain` prose below says "build blinkenrocket-firmware", which no
        // scan can match against ci.yml's `repository:` line.
        repository: 'CrispStrobe/blinkenrocket-firmware',
        ciCadence: 'push',   // the `test` job
        gates: ['test/blinkenrocket-modem-e2e.test.mjs',
            // Same oracle, second gate: the lookup test proves the ancestor walk
            // REACHES this firmware from a worktree, where a fixed depth cannot.
            'test/sibling-checkout-lookup.test.mjs'],
        obtain: 'build blinkenrocket-firmware; see the REF WARNING below',
        // REF WARNING, and it is not a detail. This entry said "build at ref
        // 140e2931". THAT COMMIT COULD NOT BE FOUND: not in the local clone,
        // and not in CrispStrobe/, ChrisVeigl/ or blinkenrocket/ upstreams via
        // the GitHub commit API. The artefact actually present was built from
        // `813e265`.
        //
        // The path is widened so the gate RUNS, and the pin is left unresolved
        // rather than quietly re-pointed at 813e265: substituting a different
        // build for a named one is how a fixture stops meaning what its
        // reader thinks it means. Whoever wrote 140e2931 should say what it
        // was, or the pin should be replaced deliberately with a ref that
        // exists.
        ciAvailable: true,
        ci: 'yes — checked out at a pinned ref by the `test` job since 2026-09-10, which is what makes the modem end-to-end run there rather than skip',
    },
    {
        id: 'smlrc', kind: 'oracle',
        what: 'SmallerC (smlrc) — a small INDEPENDENT C compiler. Its verbatim '
            + '`smlrc -seg16` output is the fixture test/fixtures/smallerc/acc.asm '
            + 'that the 186 assembler round-trips, so re-running smlrc proves the '
            + 'fixture still reflects the compiler rather than a snapshot of it. '
            + 'Independent tool, not our own opinion; it drives LEAVE, PUSH imm and '
            + 'three-operand IMUL.',
        env: 'SMLRC',
        paths: [],
        gates: ['test/i8086-asm-186.test.mjs'],
        obtain: 'gcc -w -o smlrc <SmallerC>/v0100/smlrc.c, then point $SMLRC at it',
        ciAvailable: false,
        ci: 'no — not vendored or built in CI; $SMLRC is a local build, so the 186 '
            + 'driver skips there',
    },
    {
        id: 'avr-compile-service', kind: 'service',
        what: 'An HTTP AVR-compile endpoint (avr-gcc behind a service) that '
            + 'test/avr-e2e.test.js POSTs to. A SERVICE, not a file: its presence is '
            + 'reachability, which this census deliberately does not probe — see '
            + 'resolve().',
        env: 'AVR_COMPILE_URL',
        paths: [],
        gates: ['test/avr-e2e.test.js'],
        obtain: 'run the avr-compile service and point $AVR_COMPILE_URL at it '
            + '(default http://localhost:8321/compile)',
        ciAvailable: false,
        ci: 'no — no avr-compile service in CI, so the e2e skips there',
    },
    {
        id: 'nasm', kind: 'oracle',
        what: 'NASM (BSD-2), an independent assembler. The differential oracle for the '
            + 'NASM side of src/i8086-asm.js — its own header says "the whole strength of '
            + 'the NASM side rests on this comparison". Byte-for-byte agreement with a real '
            + 'assembler, the strongest evidence tier there is. VERIFIED GREEN 2026-09-05 '
            + 'with NASM 2.16 (6/6), so the claim STANDS. Runs dark on a fresh developer '
            + 'box (nasm not installed → all three tests skip) until $NASM or PATH provides '
            + 'it, but CI installs it — see ci. Its absence had no census row, which is '
            + "exactly why the assembler's strongest claim could be merely recorded rather "
            + 'than standing and nobody could tell which.',
        env: 'NASM',
        paths: ['/usr/bin/nasm'],
        gates: ['test/oracle-nasm.test.mjs'],
        obtain: 'no root needed: apt-get download nasm && dpkg-deb -x nasm_*.deb DIR, then '
            + 'NASM=DIR/usr/bin/nasm; or apt-get install nasm',
        ciAvailable: true,
        ci: 'YES — standing since 0d9f984: ci.yml installs nasm (`apt-get install -y nasm`) '
            + 'AND then asserts it is present (`oracle-census.mjs --require nasm`), so a '
            + 'failed or skipped install fails the build at the install rather than passing '
            + 'green with six tests silently skipped. It was the one dark oracle absent by '
            + 'ACCIDENT not licence (unlike the ehBASIC ROM or the MASM binaries), which is '
            + 'why it was the one worth taking live — now the byte-for-byte assembler claim '
            + 'is re-verified on every push. Dark only on a fresh developer box until they '
            + 'install nasm.',
    },
    {
        id: 'masm', kind: 'oracle',
        what: 'MASM 1.10 + LINK + EXE2BIN (Microsoft, MIT-relicensed 1982 binaries), an '
            + 'independent assembler toolchain. The differential oracle for MASM '
            + 'compatibility in src/i8086-asm.js — that our .COM is byte-identical to '
            + "MASM's and that our ASSUME/segment-override and simplified-directive "
            + 'handling matches a real MASM. VERIFIED GREEN 2026-09-05 (10/10). Present on '
            + 'this box at /tmp/msdosbin.',
        env: 'MSDOS_BIN_DIR',
        // Present detection is the default dir /tmp/msdosbin; the parent-basename key
        // ('tmp') is a generic one, so scripts/oracle-masm.mjs — which defines
        // DEFAULT_MSDOS_DIR = '/tmp/msdosbin' — is listed alongside the test so the
        // census's own anti-drift check finds a gate that mentions the path, not only
        // the env var. Both files genuinely gate on this input.
        paths: ['/tmp/msdosbin'],
        gates: ['test/oracle-masm.test.mjs', 'scripts/oracle-masm.mjs', 'test/dos-toolchain-chain.test.mjs', 'test/dos-c-compile.test.mjs', 'test/dos-boot-compiled-com.test.mjs'],
        obtain: 'fetch MASM.EXE, LINK.EXE, EXE2BIN.EXE (MIT-licensed MS 1982 binaries) into '
            + '/tmp/msdosbin, or point $MSDOS_BIN_DIR at them',
        ciAvailable: false,
        ci: 'no — the binaries live at an absolute /tmp path, the same blind spot as the '
            + 'ehBASIC ROM: audit-clean-checkout strips untracked REPO files by archiving '
            + 'HEAD and cannot reach /tmp, so their absence in a fresh checkout is invisible '
            + 'to it. Can only stand in CI if the job fetches them explicitly.',
    },
    {
        id: 'doom-vga-report', kind: 'fixture',
        what: 'Pinned source-bound Doom VGA snapshot report. Checks that the browser target '
            + 'raster matches the strict independent decoder at the first and latest observed '
            + 'graphics frames; it does not establish live Doom gameplay or include media pixels.',
        env: 'I80386_DOOM_SNAPSHOT_REPORT', paths: [],
        gates: ['test/i80386-vga-browser-frame.test.mjs'],
        obtain: 'Generate the private raw Doom short-demo report from the externally held '
            + 'IBM AT BIOS, SeaVGABIOS, FreeDOS and shareware media described by '
            + 'docs/receipts/2026-09-20-386-doom-short-demo.json. Set '
            + 'I80386_DOOM_SNAPSHOT_REPORT to the local JSON file whose SHA-256 is '
            + '4d109a1ffb5c132f48839341f4a3ab9c32d50f04e429b709a7d8b033f321d363. '
            + 'The repository does not publish the report or media.',
        ciAvailable: false,
        ci: 'no — public CI has no private source-bound Doom snapshot report; this '
            + 'specific browser raster comparison is explicitly optional.',
    },
    {
        id: 'doom-short-report', kind: 'fixture',
        what: 'Source-bound raw report from the bounded original Doom 1.9 shareware short-demo run. '
            + 'Enables mutation checks for the exact external media, 24-gametic guest completion, '
            + 'DOS return and audited rendered frame; it is not an independent CPU oracle.',
        env: 'ASTRA_DOOM_SHORT_REPORT', paths: [],
        gates: ['test/i80386-doom-short-demo-acceptance.test.mjs'],
        obtain: 'Generate the raw report locally with the externally held IBM AT BIOS, SeaVGABIOS, '
            + 'FreeDOS floppy and Doom shareware inputs documented by '
            + 'docs/receipts/2026-09-20-386-doom-short-demo.json, then set '
            + 'ASTRA_DOOM_SHORT_REPORT to that JSON file. The repository does not fetch or publish '
            + 'the ROM, disk images, game payloads or raw report.',
        ciAvailable: false,
        ci: 'no — ordinary CI has neither the external media nor the source-bound raw report; '
            + 'absence is an explicit optional-test skip rather than a standing gameplay claim.',
    },
    {
        id: 'ibm-5170-at-rom', kind: 'oracle',
        what: 'The proprietary, non-redistributable IBM 5170 (AT) system ROM and its VGA option '
            + 'ROM. A FIDELITY oracle only: it lets the source-bound AT/386 DOS and FreeDOS '
            + 'persistence receipts requalify against real IBM firmware. It is NOT required to '
            + 'build or qualify the 386 — the reproducible ROM-free gate is the vendored-LGPL '
            + 'free-BIOS receipt (test/i80386-free-bios-freedos-evidence.test.mjs), which needs '
            + 'no external input at all.',
        env: 'AT_BIOS_ROM', paths: [],
        gates: ['test/at-dos-persistence-evidence.test.mjs',
            'test/freedos14-at-persistence-evidence.test.mjs',
            'test/i80386-at-dos-persistence-evidence.test.mjs'],
        obtain: 'Provide the externally held 64KiB IBM 5170 Rev1 ROM as AT_BIOS_ROM (and the VGA '
            + 'option ROM as VGA_BIOS_ROM). The repository never fetches, stores, or publishes '
            + 'this copyrighted firmware. When AT_BIOS_ROM is absent these fidelity oracles skip '
            + 'loudly by name; when present, a maintainer regenerates the bound fixtures.',
        ciAvailable: false,
        ci: 'no — public CI is intentionally ROM-free and green via the free-BIOS receipt; the '
            + 'IBM-ROM fidelity oracles are an explicit named skip when AT_BIOS_ROM is absent, '
            + 'never a silent pass.',
    },
];

/** Resolve one input to {present, via}. `via` names WHAT was found, so a
 *  PRESENT line can be checked rather than trusted. */
export function resolve(input) {
    const fromEnv = input.env ? process.env[input.env] : null;
    // This gate requests a NEW output, not an existing input file. Presence
    // here establishes only that capture was requested, never that it ran or
    // produced authenticated evidence. Do not probe or digest the output path.
    if (input.envRole === 'capture-output') {
        return fromEnv
            ? { present: true, via: `$${input.env} set; capture requested; output is not evidence; census does not execute it` }
            : { present: false, via: `tried $${input.env}; full capture not requested` };
    }
    // A SERVICE IS NOT A FILE, AND THE CENSUS DELIBERATELY DOES NOT PROBE IT.
    //
    // `existsSync` on "https://host/compile" is false, so without this the
    // census would print "set, but does not exist" about a service that may be
    // perfectly reachable -- not a missing feature, a WRONG SENTENCE.
    //
    // The fix is not to probe. A census that does network I/O is
    // non-deterministic and slow, and an ABSENT caused by a transient blip is
    // worse than an honest "not established": it is a flaky oracle-of-oracles,
    // and a red that fires for environmental reasons teaches everyone to skim
    // past that whole category. The load-sensitive digital-parity failures
    // taught that lesson the same day this was written.
    //
    // `present` therefore keeps EXACTLY the meaning it has for files -- "this
    // run established the input is here" -- which is simply never true for a
    // service. Same meaning, different reason for false, so no schema bump and
    // lite's pinned consumer is unaffected. `ciAvailable` carries the answer
    // that matters.
    if (input.kind === 'service') {
        return fromEnv
            ? { present: false, via: `$${input.env} set; reachability NOT probed `
                + '— a census that does network I/O is non-deterministic, so this '
                + 'run did not establish it' }
            : { present: false, via: `tried $${input.env}` };
    }
    if (fromEnv) {
        return existsSync(fromEnv)
            ? { present: true, via: `$${input.env}=${fromEnv}`, digest: digestOf(fromEnv) }
            : { present: false, via: `$${input.env}=${fromEnv} (set, but does not exist)` };
    }
    // A THIRD SHAPE: AN EXECUTABLE ON $PATH.
    //
    // The census knew two ways an input can be here -- an env var pointing at
    // it, or a file at a known absolute path. An oracle installed by the system
    // package manager is neither, and the first one to arrive (ngspice, `apt
    // install ngspice`) was reported ABSENT while its gate was running 19 tests
    // against it. That is the census's own failure mode inverted: not a missing
    // input reading as a pass, but a PRESENT input reading as missing, which
    // teaches a reader to distrust the whole column.
    //
    // Resolved by walking $PATH with existsSync rather than by executing
    // anything. Running `ngspice -v` would be a better probe of usability and a
    // worse census: it is a subprocess per row, and a binary that exists but
    // fails to start would flip this to ABSENT for a reason the word does not
    // carry. Same meaning as for files -- "this run established it is here".
    if (input.bin) {
        for (const dir of (process.env.PATH || '').split(':').filter(Boolean)) {
            const cand = join(dir, input.bin);
            if (!existsSync(cand)) continue;
            return { present: true, via: `${input.bin} on $PATH at ${cand}`, digest: digestOf(cand) };
        }
    }
    for (const p of input.paths) {
        if (!existsSync(p)) continue;
        // A HIT UNDER THE SYSTEM TEMP DIR IS WEAKER EVIDENCE, AND SAYS SO.
        //
        // /tmp is shared, world-writable and cleared on reboot. "present"
        // there means "something exists at this path right now", not "the
        // input is installed" -- another process can create the same name, and
        // one already has: /tmp/bw-board on this box is a SYMLINK to the live
        // repository, made weeks ago by someone else, which let a deliberately
        // isolated reproduction reach straight back out to the host checkout
        // (lego-47, 2026-09-05).
        //
        // The census does not refuse these -- for masm, the amey corpus and the
        // ehBASIC ROM, /tmp genuinely is where they live, and refusing would
        // report absent about inputs that are present. It annotates instead, so
        // a reader can tell a stable location from a volatile one without
        // having to know which is which.
        const tmp = tmpdir();
        const volatile_ = p === tmp || p.startsWith(tmp.endsWith('/') ? tmp : tmp + '/');
        return {
            present: true,
            via: volatile_ ? `${p} (under ${tmp}: shared and cleared on reboot)` : p,
            digest: digestOf(p),
        };
    }
    const tried = [input.env ? `$${input.env}` : null,
        input.bin ? `${input.bin} on $PATH` : null, ...input.paths].filter(Boolean);
    return { present: false, via: `tried ${tried.join(', ') || '(no default path)'}` };
}

const argv = process.argv.slice(2);
const required = (argv.find((a) => a.startsWith('--require'))?.split('=')[1]
    ?? (argv.includes('--require') ? argv[argv.indexOf('--require') + 1] : ''))
    .split(',').map((s) => s.trim()).filter(Boolean);

const rows = INPUTS.map((i) => ({ ...i, ...resolve(i) }));

/**
 * `--snapshot <path>` writes the envelope brickwright-lite consumes, so that
 * lite's copy is a COPY plus a pin check rather than a second implementation
 * of this file's semantics.
 *
 * The envelope exists for one reason: a matrix cell needs DATED evidence.
 * "standing" alone rots the moment CI changes; "standing as of sha X" stays
 * checkable. So the sha is this repository's own HEAD at the moment of
 * writing, and a consumer can compare it against the bw-board pin it ships.
 *
 * `rows` is EXACTLY the `--json` output, not a reduction of it. A snapshot
 * that summarised would be a second set of semantics to keep in step, which is
 * the failure the whole arrangement is meant to avoid.
 */
function snapshot(rows) {
    let sha = 'unknown';
    try {
        sha = execFileSync('git', ['rev-parse', 'HEAD'],
            { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' }).trim();
    } catch { /* a tarball with no git is a legitimate way to run this */ }
    const d = new Date();
    const read = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
        + `-${String(d.getDate()).padStart(2, '0')}`;
    return {
        // SCHEMA VERSION, AND IT IS NOT CEREMONY. brickwright-lite's T6 checks
        // bw-board out AT THE SHA ITS PIN NAMES and runs THAT tree's
        // generator, which is the right choice -- the snapshot then describes
        // the census as it stood for the tree lite ships.
        //
        // But it means old pins produce old shapes. `ciAvailable` did not
        // exist before be0e881; a snapshot from an earlier sha has no such
        // field, a consumer reads `undefined`, and `undefined` is falsy -- so
        // EVERY claim reads as "recorded", including the standing ones. That
        // is exactly the inversion fixed in 57874c4, reintroduced by TIME
        // rather than by choosing the wrong field, and nothing in the data
        // would say so.
        //
        // So the consumer's check is `schema >= 1`, not "does the field look
        // present". Bump this on any change to row shape or field meaning.
        schema: 1,
        source: { repo: 'https://github.com/CrispStrobe/cw-board', sha, read },
        rows,
    };
}

// `ciCadence` is deliberately NOT in the snapshot below. The rows a consumer
// reads carry a SCHEMA, and `test/oracle-census.test.mjs` asserts every one of
// them has a boolean `ciAvailable` -- a pinned downstream reads a missing field
// as falsy, which is why that assertion exists. Adding a field to the wire
// shape is a schema bump and a consumer question, not a detail; `ciCadence`
// answers an in-repo question and stays in-repo until someone downstream needs
// it.
const jsonRows = (rs) => rs.map(
    ({ id, kind, present, via, gates, ci, ciAvailable, what }) =>
        ({ id, kind, present, ciAvailable, ci, via, gates, what }));

const snapAt = argv.indexOf('--snapshot');
if (snapAt >= 0) {
    const out = argv[snapAt + 1];
    if (!out || out.startsWith('--')) {
        console.error('--snapshot needs a path: --snapshot docs/generated/oracle-census.json');
        process.exit(2);
    }
    writeFileSync(out, JSON.stringify(snapshot(jsonRows(rows)), null, 2) + '\n');
    console.log(`wrote ${out} (${rows.length} rows)`);
} else if (argv.includes('--json')) {
    // `ci` AND `what` ARE EMITTED BECAUSE `present` ALONE INVERTS THE ANSWER
    // ANY CONSUMER ACTUALLY WANTS.
    //
    // `present` means "on the box running this command". A consumer asking
    // "is this claim STANDING?" means "does CI have it", and the two disagree
    // in both directions:
    //
    //   nasm               present=false, ci=yes  -> standing   (installed by ci.yml)
    //   retro-corpus-8086  present=true,  ci=no   -> recorded   (191 MB, unvendored)
    //   ehbasic-rom        present=true,  ci=no   -> recorded   (NC licence, permanent)
    //
    // Deriving standing-versus-recorded from `present` gets all three wrong.
    // Added when the language-device matrix lane was about to do exactly that,
    // in good faith, because `present` is the only field that looked relevant.
    // A field's NAME is not its meaning, and an exported shape is a contract.
    console.log(JSON.stringify(jsonRows(rows), null, 2));
} else {
    const pad = (s, n) => String(s).padEnd(n);
    console.log(`${pad('INPUT', 20)}${pad('KIND', 9)}${pad('STATE', 9)}GATES  DETECTED VIA`);
    for (const r of rows) {
        console.log(`${pad(r.id, 20)}${pad(r.kind, 9)}${pad(r.present ? 'present' : 'ABSENT', 9)}`
            + `${pad(r.gates.length, 7)}${r.via}`);
        if (r.digest) console.log(`${' '.repeat(20)}${r.digest}`);
    }
    const absent = rows.filter((r) => !r.present);
    const gatesLost = absent.reduce((n, r) => n + r.gates.length, 0);
    console.log(`\n${rows.length - absent.length}/${rows.length} present. `
        + `${absent.length} absent, gating ${gatesLost} file(s) that therefore did not run.`);
    for (const r of absent) console.log(`  ${r.id}: ${r.obtain}`);
}

// The point of the whole file: a required input that is missing is an ERROR,
// not a skip. Without this a job can check a suite out, match nothing, and
// have every dependent test skip politely while the job goes green.
const missing = required.filter((id) => {
    const r = rows.find((x) => x.id === id);
    if (!r) { console.error(`--require names "${id}", which is not in the census`); process.exit(2); }
    return !r.present;
});
if (missing.length) {
    console.error(`\nFAILED: required input(s) absent: ${missing.join(', ')}`);
    process.exit(1);
}
