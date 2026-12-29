// SPDX-License-Identifier: MIT
import {finishEmulatorPackage} from './emulator-package-files.mjs';
import {execFileSync} from 'node:child_process';
import {copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const [destination, ...extra] = process.argv.slice(2);
const npmCli = process.env.npm_execpath;
if (!destination || extra.length || !npmCli) {
    throw new Error('Usage: npm run pack:cpu-cores -- <output-directory>');
}

const output = resolve(destination);
const staging = mkdtempSync(join(tmpdir(), 'bw-cpu-pack-'));
try {
    mkdirSync(output, {recursive: true});
    mkdirSync(join(staging, 'src'));
    for (const file of ['package.json', 'NOTICE.md', 'index.js', 'index.d.ts', 'cpu-run.js', 'raw-session.js', 'worker.js', 'worker.d.ts', 'README.md']) {
        copyFileSync(new URL('../packages/cpu-cores/' + file, import.meta.url), join(staging, file));
    }
    for (const file of ['w65c02.js', 'nmos6502.js', 'z80.js']) {
        copyFileSync(new URL('../src/' + file, import.meta.url), join(staging, 'src', file));
    }
    cpSync(new URL('../packages/cpu-cores/demo/', import.meta.url), join(staging, 'demo'), {recursive: true});
    finishEmulatorPackage(staging);
    execFileSync(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--pack-destination', output], {
        cwd: staging, stdio: 'inherit'
    });
} finally {
    rmSync(staging, {recursive: true, force: true});
}
