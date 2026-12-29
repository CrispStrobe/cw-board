// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inventory} from './emulator-package-files.mjs';

const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run npm run test:emulator-archives');
const scratch = mkdtempSync(join(tmpdir(), 'cw-emulator-archives-'));
try {
    writeFileSync(join(scratch, 'package.json'), '{"private":true}\n');
    for (const name of ['cpu-cores', 'pc-emulator']) {
        const pack = fileURLToPath(new URL('./pack-' + name + '.mjs', import.meta.url));
        execFileSync(process.execPath, [pack, scratch], {stdio: 'inherit'});
        const manifest = JSON.parse(readFileSync(new URL('../packages/' + name + '/package.json', import.meta.url)));
        const archive = join(scratch, 'crispstrobe-' + name + '-' + manifest.version + '.tgz');
        execFileSync(process.execPath, [npm, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', archive],
            {cwd: scratch, stdio: 'inherit'});
        const root = join(scratch, 'node_modules', manifest.name);
        const read = file => readFileSync(join(root, file), 'utf8');
        assert.equal(JSON.parse(read('package.json')).license, '(MPL-2.0 AND MIT)');
        assert.match(read('LICENSE'), /Mozilla Public License Version 2.0/);
        assert.match(read('LICENSE-MIT'), /Copyright \(c\) 2026 CrispStrobe/);
        assert.match(read('NOTICE.md'), /LICENSE-MIT/);
        const expected = read('SHA256SUMS');
        assert.equal(inventory(root), expected);
        writeFileSync(join(root, 'NOTICE.md'), 'changed');
        assert.notEqual(inventory(root), expected);
    }
} finally {
    rmSync(scratch, {recursive: true, force: true});
}
