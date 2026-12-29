// SPDX-License-Identifier: MIT
import {finishEmulatorPackage} from './emulator-package-files.mjs';
import {execFileSync} from 'node:child_process';
import {copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, relative, resolve, sep} from 'node:path';

const [destination, ...extra] = process.argv.slice(2);
const npmCli = process.env.npm_execpath;
if (!destination || extra.length || !npmCli) {
    throw new Error('Usage: npm run pack:pc-emulator -- <output-directory>');
}

const output = resolve(destination);
const metadata = new URL('../packages/pc-emulator/', import.meta.url);
const root = new URL('../', import.meta.url);
const sources = readFileSync(new URL('files.txt', metadata), 'utf8').trim().split(/\r?\n/);
const staging = mkdtempSync(join(tmpdir(), 'bw-pc-pack-'));
try {
    mkdirSync(output, {recursive: true});
    for (const file of ['package.json', 'index.d.ts', 'node.d.ts', 'README.md', 'NOTICE.md', 'pc-serve.mjs']) {
        copyFileSync(new URL(file, metadata), join(staging, file));
    }
    cpSync(new URL('player/', metadata), join(staging, 'player'), {recursive: true});
    const playerFiles = readdirSync(join(staging, 'player'), {recursive: true, withFileTypes: true})
        .filter(file => file.isFile())
        .map(file => relative(staging, join(file.parentPath ?? file.path, file.name)).split(sep).join('/'));
    const browserAssets = [...playerFiles, ...sources]
        .filter(file => /\.(?:html|css|js|wasm)$/.test(file)).sort();
    writeFileSync(join(staging, 'browser-assets.json'), JSON.stringify(browserAssets) + '\n');
    for (const file of sources) {
        const target = join(staging, file);
        mkdirSync(dirname(target), {recursive: true});
        copyFileSync(new URL(file, root), target);
    }
    finishEmulatorPackage(staging);
    execFileSync(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--pack-destination', output], {
        cwd: staging, stdio: 'inherit'
    });
} finally {
    rmSync(staging, {recursive: true, force: true});
}
