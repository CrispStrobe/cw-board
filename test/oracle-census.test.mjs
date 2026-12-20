/**
 * The census must not become fiction.
 *
 * `scripts/oracle-census.mjs` reports which external inputs are present and
 * therefore which checks would run. Its whole value is that a reader can trust
 * it instead of reading 42 skip lines — so its failure mode is not being
 * wrong, it is being STALE: an env var nothing reads any more, a path that
 * moved, a gate file that was deleted or renamed. It would keep reporting
 * cheerfully, and it would be believed, because a census is exactly the kind
 * of output nobody re-derives.
 *
 * So every claim it makes about the tree is checked against the tree.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { existsSync, readFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';
import { INPUTS, resolve } from '../scripts/oracle-census.mjs';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('cold BIOS capture has a dedicated census row for bounded output opt-in', () => {
    const row = INPUTS.find(input => input.id === '386-cold-bios-js-capture');
    assert.ok(row);
    assert.equal(row.kind, 'fixture');
    assert.equal(row.env, 'BW_COLD_REFERENCE_OUTPUT');
    assert.equal(row.envRole, 'capture-output');
    assert.deepEqual(row.paths, []);
    assert.deepEqual(row.gates, ['test/i80386-cold-bios-reference-source.test.mjs']);
    assert.equal(row.ciAvailable, false);
    assert.match(row.what, /Seven pure refusal controls always run/);
    assert.match(row.what, /48 current\/Git/);
    assert.match(row.obtain, /CPU15s\/wall30s\/file8MiB/);
    assert.match(row.ci, /skips only the full cold capture/);
    assert.ok(readFileSync(join(ROOT, row.gates[0]), 'utf8').includes(row.env));
});

test('capture-output census resolution reports activation without reading or authenticating output', () => {
    const key = 'BW_CENSUS_CAPTURE_OUTPUT_TEST', previous = process.env[key];
    const row = {kind: 'fixture', env: key, envRole: 'capture-output', paths: []};
    try {
        delete process.env[key];
        assert.equal(resolve(row).present, false);
        process.env[key] = '';
        assert.equal(resolve(row).present, false);
        for (const value of [join(ROOT, 'nonexistent-capture-output.json'), fileURLToPath(import.meta.url)]) {
            process.env[key] = value;
            const result = resolve(row);
            assert.equal(result.present, true);
            assert.match(result.via, /capture requested; output is not evidence; census does not execute it/);
            assert.equal(result.digest, undefined);
        }
    } finally {
        if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    }
});

test('native RAM coherence report fixture has a mandatory ordinary-CI census row', () => {
    const row = INPUTS.find(input => input.id === '386-native-ram-coherence-report');
    assert.ok(row);
    assert.equal(row.kind, 'fixture');
    assert.equal(row.ciAvailable, true);
    assert.equal(row.env, undefined);
    assert.deepEqual(row.paths, ['test/fixtures/i80386-native-ram-coherence-capture.json.gz']);
    assert.deepEqual(row.gates, ['test/i80386-native-ram-coherence-report.test.mjs']);
    assert.match(row.what, /eight far-CALL frame-order differences/);
    assert.match(row.ci, /ordinary CI without a native Bochs build/);
});

test('ESP32-S3 retained inputs are separately qualified and never reported as present in ordinary CI', () => {
    const row = INPUTS.find(input => input.id === 'labwired-esp32s3-flash-fixtures');
    assert.ok(row);
    assert.equal(row.kind, 'fixture');
    assert.equal(row.env, 'LABWIRED_ESP32S3_INPUTS');
    assert.deepEqual(row.paths, []);
    assert.deepEqual(row.gates, ['test/labwired-esp32s3-flash.test.mjs']);
    assert.equal(row.ciAvailable, false);
    assert.match(row.what, /Directory presence does not admit bytes/);
    assert.match(row.obtain, /scripts\/fetch-esp32s3-firmware-fixtures\.mjs/);
    const ordinary = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const dedicated = readFileSync(join(ROOT, '.github/workflows/esp32s3-firmware-boot.yml'), 'utf8');
    assert.doesNotMatch(ordinary, /LABWIRED_ESP32S3_INPUTS|fetch-esp32s3-firmware-fixtures/);
    assert.ok(dedicated.includes(`${row.env}:`));
    assert.match(dedicated, /LABWIRED_REQUIRE_ESP32S3: '1'/);
    assert.match(dedicated, /fetch-esp32s3-firmware-fixtures\.mjs --out/);
    assert.match(dedicated, /count\(flash, 'tests'\) >= 23/);
    assert.match(dedicated, /assert\.equal\(count\(flash, 'skipped'\), 0\)/);
});

test('S040 provisional evidence is distinct from mandatory release qualification', () => {
    const row = INPUTS.find(input => input.id === 'labwired-esp32s040-fixtures');
    assert.ok(row);
    assert.equal(row.kind, 'fixture');
    assert.equal(row.env, 'LABWIRED_ESP32S040_INPUTS');
    assert.deepEqual(row.paths, []);
    assert.deepEqual(row.gates, ['test/labwired-esp32s040-engine.test.mjs']);
    assert.equal(row.ciAvailable, false);
    assert.match(row.what, /candidate evidence/);
    assert.match(row.what, /Directory presence does not admit bytes/);
    const ordinary = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const dedicated = readFileSync(join(ROOT, '.github/workflows/esp32s040-public-factory.yml'), 'utf8');
    assert.doesNotMatch(ordinary, /LABWIRED_ESP32S040_INPUTS|fetch-esp32s040-fixtures/);
    assert.ok(dedicated.includes(`${row.env}:`));
    assert.match(dedicated, /LABWIRED_REQUIRE_ESP32S040: '1'/);
    assert.match(dedicated, /fetch-esp32s040-fixtures\.mjs --out/);
    assert.match(dedicated, /count\('tests'\) >= 31/);
    assert.match(dedicated, /assert\.equal\(count\('skipped'\), 0\)/);
});

test('environment-selected files carry the same identity as default-path files', () => {
    const key = 'BW_CENSUS_DIGEST_TEST_PATH', previous = process.env[key];
    const path = fileURLToPath(import.meta.url);
    try {
        process.env[key] = path;
        const selected = resolve({kind: 'fixture', env: key, paths: []});
        assert.equal(selected.present, true);
        assert.equal(selected.digest, 'sha256:' + createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16));
        assert.equal(selected.digest, resolve({kind: 'fixture', paths: [path]}).digest);
        process.env[key] = ROOT;
        assert.equal(resolve({kind: 'fixture', env: key, paths: []}).digest, null);
    } finally {
        if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    }
});

test('every file the census claims to gate actually exists', () => {
    for (const input of INPUTS) {
        assert.ok(input.gates.length, `${input.id} gates nothing — delete the row or name its gates`);
        for (const g of input.gates) {
            assert.ok(existsSync(join(ROOT, g)),
                `${input.id} names "${g}", which is not in the tree. The census is reporting on `
                + 'a file that no longer exists.');
        }
    }
});

/**
 * Which runs actually carry a given checkout: the job that contains it, and
 * whether that job is gated on an event name.
 *
 * Reading the workflow rather than trusting a field is the whole point -- the
 * two rows this caught had a hand-maintained claim that had drifted from the
 * file it describes.
 */
function cadenceOf(workflow, repo) {
    let job = null;
    let current = null;
    for (const line of workflow.split('\n')) {
        const j = /^  ([a-z][a-z0-9-]*):\s*$/.exec(line);
        if (j) { current = { name: j[1], gated: false }; }
        if (current && /^    if:.*event_name/.test(line)) {
            current.gated = /schedule|workflow_dispatch/.test(line);
        }
        if (current && new RegExp(`^\\s+repository:\\s*${repo.replace(/[/.]/g, '\\$&')}\\s*$`).test(line)) {
            job = current;
        }
    }
    if (!job) return null;
    return job.gated ? 'schedule' : 'push';
}

test('a repo ci.yml checks out is a row that CLAIMS ci availability', () => {
    // THE DRIFT THIS CATCHES HAPPENED TWICE IN ONE DAY, to two different rows,
    // by the same hand three hours apart. `blinkenrocket-fw` said
    // `ciAvailable: false` and `ci: 'no'` while ci.yml checked the firmware out
    // at a pinned ref; `emu8051` claimed the CI layout in its prose while its
    // paths named only two developer locations. The row and the workflow are
    // edited separately and nothing connected them, so fixing the pattern in
    // one row did not stop the next one being written.
    //
    // MATCHED ON `owner/name`, WHICH IS WHY ROWS NOW CARRY IT. Two earlier
    // attempts at this comparison failed on the prose: a substring match on
    // "8086" found nine rows that merely MENTION 8086, and a strict match
    // against the `obtain` sentence missed blinkenrocket entirely because its
    // sentence says "build blinkenrocket-firmware" with no URL. A field a
    // machine can read is the difference between a check and a guess.
    const workflow = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const checkedOut = [...workflow.matchAll(/repository:\s*([^\s#]+)/g)].map((m) => m[1]);
    assert.ok(checkedOut.length >= 5,
        `only ${checkedOut.length} checkouts found in ci.yml — has the scan stopped reading?`);

    const byRepo = new Map(INPUTS.filter((i) => i.repository).map((i) => [i.repository, i]));
    for (const repo of checkedOut) {
        const row = byRepo.get(repo);
        assert.ok(row,
            `ci.yml checks out ${repo} and no census row names it. Add `
            + "`repository: '" + repo + "'` to the row for that input, so its ciAvailable "
            + 'claim can be checked rather than trusted.');
        assert.equal(row.ciAvailable, true,
            `${row.id} says ciAvailable: false, but ci.yml checks out ${repo}. A reader `
            + 'deciding whether CI can be relied on for this input gets the wrong answer, '
            + 'and nobody adds --require for an input the census says is not there.');

        // AND ON WHICH RUNS, because `ciAvailable` is a boolean over four job
        // cadences and the prose already knew what the field could not say:
        // the z80 and 65c02 rows read "on a schedule rather than per push"
        // while the field was a bare `true`. **A field that cannot express what
        // the comment beside it knows is a split waiting to be discovered by
        // whoever adds `--require`** -- a per-push run would fail on a
        // schedule-only oracle and the message would name a missing INPUT
        // rather than a missing distinction.
        //
        // Derived from the workflow, never typed: the job that holds the
        // checkout, and whether that job is gated on an event name.
        const cadence = cadenceOf(workflow, repo);
        assert.equal(row.ciCadence, cadence,
            `${row.id} records ciCadence '${row.ciCadence}' but ci.yml checks ${repo} out `
            + `in a job that runs on '${cadence}'. A --require for this input would fail `
            + 'on every run of the other kind.');
    }
});

test('every gated file actually mentions the thing the census detects', () => {
    // THIS IS THE ANTI-DRIFT CHECK, and it is checked in BOTH directions
    // because one direction alone is not enough. My first version asked only
    // "does each gate mention at least one key", which a renamed env var
    // survives: the gates still mention the default PATH, `some()` is
    // satisfied, and the census goes on offering a variable nothing reads —
    // which matters, because `resolve()` prefers env over path, so a stale
    // name silently disables the override. Mutation caught it; the reasoning
    // that wrote it did not.
    for (const input of INPUTS) {
        const keys = [input.env, ...input.paths.map((p) => basename(dirname(p)) || basename(p))]
            .filter(Boolean);
        assert.ok(keys.length, `${input.id} has no detectable key at all`);
        const sources = input.gates.map((g) => readFileSync(join(ROOT, g), 'utf8'));

        // (a) every gate consults SOMETHING about this input.
        input.gates.forEach((g, i) => {
            assert.ok(keys.some((k) => sources[i].includes(k)),
                `${g} is listed as gated on ${input.id}, but mentions none of [${keys.join(', ')}]. `
                + 'Either the census is stale or the gate stopped consulting the input.');
        });

        // (b) every KEY the census detects on is consulted by SOMETHING.
        for (const k of keys) {
            assert.ok(sources.some((src) => src.includes(k)),
                `${input.id} detects on "${k}", which none of its gates mention. A detection key `
                + 'nothing reads makes the census report on a condition that has no effect.');
        }
    }
});

test('ids are unique and every input declares its CI status', () => {
    const ids = INPUTS.map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length, 'duplicate id in the census');
    for (const i of INPUTS) {
        // THREE KINDS, AND THE LIST IS ENUMERATED SO ADDING ONE IS DELIBERATE.
        // This guard refused `service` when it was first added, which is the
        // behaviour wanted: a new kind changes what `present` MEANS for the
        // rows carrying it, and that is not a thing to slip in.
        //
        //   oracle   an independent source of truth; absent = a claim rests on
        //            our own opinion
        //   fixture  data a check needs to run at all; absent = the check did
        //            not happen
        //   service  reachability, not a file. `present` is ALWAYS false: the
        //            census refuses to probe the network, so it never
        //            establishes one locally. `ciAvailable` carries the real
        //            answer. See resolve().
        assert.ok(['oracle', 'fixture', 'service'].includes(i.kind),
            `${i.id}: kind must be oracle, fixture or service`);
        if (i.kind === 'service') {
            assert.equal(resolve(i).present, false,
                `${i.id} is a service, so present must be false — the census does not `
                + 'probe reachability, and a true here would claim something it never checked');
        }
        assert.ok(i.what && i.obtain && i.ci,
            `${i.id} must say what it proves, how to obtain it, and whether CI has it — `
            + 'an entry without those is a name, not a census row');
    }
});

test('--require fails on an absent input and passes on a present one', () => {
    // The behaviour the CI gate depends on, asserted rather than assumed:
    // without this, a job could "require" a suite it never got and stay green.
    const run = (args) => {
        try {
            execFileSync(process.execPath, [join(ROOT, 'scripts/oracle-census.mjs'), ...args],
                { encoding: 'utf8', stdio: 'pipe' });
            return 0;
        } catch (e) { return e.status; }
    };
    const present = INPUTS.find((i) => resolve(i).present);
    const absent = INPUTS.find((i) => !resolve(i).present);

    assert.equal(run([]), 0, 'a plain census must not fail');
    if (present) assert.equal(run(['--require', present.id]), 0,
        `--require ${present.id} should pass: it is present`);
    if (absent) assert.equal(run(['--require', absent.id]), 1,
        `--require ${absent.id} should EXIT 1: it is absent, and that is the whole point`);
    assert.equal(run(['--require', 'no-such-input']), 2, 'an unknown id is a usage error');
});

test('ciAvailable agrees with the reason it sits beside', () => {
    // THE BOOLEAN IS EXPLICIT DATA, NOT PARSED PROSE -- and that is exactly why
    // it can drift from the sentence next to it. A consumer reading
    // `ciAvailable` while a human reads `ci` is two sources of truth, which is
    // the shape this whole file exists to refuse.
    //
    // Added when the language-device-matrix lane asked for a boolean rather
    // than regex my English. Giving them one moves the parsing into this tool,
    // where it can be guarded; leaving it prose-only would have moved a
    // fragile parse into theirs.
    for (const i of INPUTS) {
        const saysYes = /^yes\b/i.test(i.ci.trim());
        assert.equal(i.ciAvailable, saysYes,
            `${i.id}: ciAvailable=${i.ciAvailable} but the reason begins `
            + `"${i.ci.trim().slice(0, 40)}". A consumer reading the boolean and a `
            + 'human reading the sentence would disagree about whether this claim stands.');
    }
});

test('every input declares ciAvailable, so a consumer never sees undefined', () => {
    // A missing boolean is falsy, so a new row without one silently reads as
    // "not in CI" -- an omission that looks like an answer.
    for (const i of INPUTS) {
        assert.equal(typeof i.ciAvailable, 'boolean',
            `${i.id} has no ciAvailable; a consumer would read undefined as false `
            + 'and record a standing claim as merely recorded');
    }
});

test('--snapshot rows are EXACTLY --json rows, and the sha is real', () => {
    // THE SNAPSHOT MUST NOT BE A SECOND IMPLEMENTATION. brickwright-lite ships
    // docs/generated/oracle-census.json and derives a standing-versus-recorded
    // column from it. If --snapshot ever summarised, reduced or reordered
    // relative to --json, lite would be reasoning from semantics that exist
    // nowhere else and no test would cover -- the exact arrangement this whole
    // exchange was meant to avoid.
    //
    // So: identical rows, and a real HEAD sha, because "standing" alone rots
    // the moment CI changes while "standing as of sha X" stays checkable.
    const dir = mkdtempSync(join(tmpdir(), 'census-snap-'));
    try {
        const out = join(dir, 'snap.json');
        const run = (args) => execFileSync(process.execPath,
            [fileURLToPath(new URL('../scripts/oracle-census.mjs', import.meta.url)), ...args],
            { encoding: 'utf8' });
        run(['--snapshot', out]);
        const snap = JSON.parse(readFileSync(out, 'utf8'));
        const plain = JSON.parse(run(['--json']));

        assert.deepEqual(snap.rows, plain,
            '--snapshot rows differ from --json rows; lite would derive its matrix '
            + 'from a shape nothing else produces');
        assert.match(snap.source.sha, /^[0-9a-f]{40}$/,
            `snapshot sha is "${snap.source.sha}" -- without a real sha a stale `
            + 'matrix is merely old rather than detectable');
        assert.match(snap.source.read, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(snap.source.repo, 'https://github.com/CrispStrobe/cw-board');
        // A consumer pinned to an older bw-board gets an older SHAPE. It must
        // be able to detect that rather than read a missing field as a value:
        // pre-be0e881 snapshots have no ciAvailable, and undefined is falsy,
        // so every claim would read as "recorded" including the standing ones.
        assert.equal(typeof snap.schema, 'number',
            'the envelope carries no schema version, so a consumer cannot tell an '
            + 'old snapshot from one missing a field it needs');
        assert.ok(snap.schema >= 1);
        for (const r of snap.rows) {
            assert.equal(typeof r.ciAvailable, 'boolean',
                `schema ${snap.schema} promises ciAvailable on every row; ${r.id} has none`);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a hit under the system temp dir is annotated as volatile', () => {
    // /tmp is shared, world-writable and cleared on reboot, so "present" there
    // means "something exists at this path right now" rather than "the input is
    // installed". Not hypothetical: /tmp/bw-board on this box is a SYMLINK to
    // the live repository, made weeks ago by another session, which let a
    // deliberately isolated reproduction reach back out to the host checkout.
    //
    // The census annotates rather than refuses -- for masm, the amey corpus and
    // the ehBASIC ROM, /tmp genuinely is where they live, and refusing would
    // report ABSENT about inputs that are present.
    const tmp = tmpdir();
    for (const i of INPUTS) {
        const r = resolve(i);
        if (!r.present) continue;
        const hit = r.via.split(' (')[0];
        if (!hit.startsWith(tmp.endsWith('/') ? tmp : tmp + '/')) continue;
        assert.match(r.via, /shared and cleared on reboot/,
            `${i.id} resolved to ${hit}, under the shared temp dir, without saying so — `
            + 'a reader cannot tell a stable location from a volatile one');
    }
});

test('a present FILE oracle reports the digest of what it found', () => {
    // PRESENCE IS NOT IDENTITY. A row saying `present` cannot say whether the
    // file is the same one CI has, and on 2026-09-11 that cost thirteen
    // consecutive red master runs: a suite bound to a sibling emu8051 checkout
    // on the box, passed 25/25 locally, and failed on CI, which builds from a
    // pinned ref. Nothing in the local run said which build produced the green.
    //
    // THE ASSERTION IS A RELATION, NOT A COUNT, AND THAT IS THE SECOND LESSON
    // FROM THE SAME DEFECT. The first version of this test asserted `>= 3`
    // oracles carry a digest — a threshold read off THIS BOX, which has more
    // inputs present than a runner does. It passed here and failed on CI with
    // "only 2 present oracles carry a digest", which is a fact about the runner
    // and not about the census. A count of what happens to be installed is a
    // claim about the installation; the claim worth making is that EVERY present
    // file has a digest and NO present directory does, which holds wherever this
    // runs and however many inputs are there.
    const rows = INPUTS.map(i => ({ id: i.id, ...resolve(i) }));
    const present = rows.filter(r => r.present && typeof r.via === 'string');

    assert.ok(present.length >= 1,
        'no oracle is present at all, so every relation below holds vacuously');

    const pathOf = r => (r.via.startsWith('$') ? r.via.split('=').slice(1).join('=') : r.via)
        .split(' ')[0];

    let files = 0, dirs = 0;
    for (const r of present) {
        const p = pathOf(r);
        if (!p || !existsSync(p)) continue;              // a service, or a path with no file
        if (statSync(p).isDirectory()) {
            dirs++;
            assert.equal(r.digest ?? null, null,
                `${r.id} resolves to a DIRECTORY (${p}) and reports a digest — hashing a tree `
                + 'is a different and more expensive claim than hashing a file');
        } else {
            files++;
            assert.match(String(r.digest), /^(sha256:[0-9a-f]{16}|unreadable \(.+\))$/,
                `${r.id} is a present FILE at ${p} and reports ${JSON.stringify(r.digest)} — `
                + 'neither a sha256 nor a named refusal. A fabricated digest is worse than none.');
        }
    }

    // Vacuity, stated as what was actually examined rather than as a threshold:
    // if neither shape was seen, the loop above asserted nothing at all.
    assert.ok(files + dirs >= 1,
        `${present.length} oracles report present but none resolved to a file or a directory `
        + 'on disk, so neither rule above was exercised');
});


test('literal PULSE and default ngspice inputs have distinct census identities', () => {
    const row = INPUTS.find(input => input.id === 'ngspice-literal-pulse');
    assert.ok(row);
    assert.equal(row.kind, 'oracle');
    assert.equal(row.env, 'NGSPICE_LITERAL_ORACLE');
    assert.equal(row.bin, undefined, 'no silent system-oracle fallback');
    assert.deepEqual(row.paths, []);
    assert.deepEqual(row.gates, ['test/spice-pulse-source.test.mjs']);
    assert.equal(row.ciAvailable, true);
    assert.match(row.what, /presence.*does not establish/s);
    assert.ok(INPUTS.find(input => input.id === 'ngspice').gates.includes(row.gates[0]),
        'the same file also runs its original default positive-width comparison');
});

test('literal-oracle census presence records bytes without admitting or replacing the default oracle', () => {
    const row = INPUTS.find(input => input.id === 'ngspice-literal-pulse');
    const previous = process.env.NGSPICE_LITERAL_ORACLE;
    const defaultRow = INPUTS.find(input => input.id === 'ngspice');
    const originalDefault = resolve(defaultRow);
    try {
        delete process.env.NGSPICE_LITERAL_ORACLE;
        assert.equal(resolve(row).present, false);
        process.env.NGSPICE_LITERAL_ORACLE = join(ROOT, 'nonexistent-literal-oracle');
        assert.equal(resolve(row).present, false);
        // A present ordinary source file is presence, never executable admission.
        const path = fileURLToPath(import.meta.url);
        process.env.NGSPICE_LITERAL_ORACLE = path;
        const present = resolve(row);
        assert.equal(present.present, true);
        assert.equal(present.digest,
            'sha256:' + createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16));
        assert.deepEqual(resolve(defaultRow), originalDefault);
    } finally {
        if (previous === undefined) delete process.env.NGSPICE_LITERAL_ORACLE;
        else process.env.NGSPICE_LITERAL_ORACLE = previous;
    }
});
