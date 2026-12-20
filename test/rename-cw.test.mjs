// SPDX-License-Identifier: MPL-2.0
// RENAME-CW: final package/repository identity is cw-board, with package
// self-imports resolving through the new name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('package.json and the active entry docs use the cw-board identity', () => {
  assert.equal(pkg.name, 'cw-board');
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /^# cw-board/m);
  assert.match(readme, /from 'cw-board'/);
  assert.ok(!readme.includes('bw-board'), 'README still names bw-board');
  const index = readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');
  assert.match(index, /@module cw-board/);
  assert.ok(!index.includes('bw-board'));
});

test('cw-board self-reference resolves root and subpath exports', () => {
  assert.equal(import.meta.resolve('cw-board'), pathToFileURL(path.join(ROOT, 'src/index.js')).href);
  assert.equal(import.meta.resolve('cw-board/execution-policy'),
    pathToFileURL(path.join(ROOT, 'src/execution-policy.js')).href);
  assert.equal(import.meta.resolve('cw-board/spice-sim'),
    pathToFileURL(path.join(ROOT, 'src/spice-sim.js')).href);
  assert.equal(import.meta.resolve('cw-board/package.json'),
    pathToFileURL(path.join(ROOT, 'package.json')).href);
});
