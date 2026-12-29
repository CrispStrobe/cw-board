// SPDX-License-Identifier: MPL-2.0
import {createHash} from 'node:crypto';
import {copyFileSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

// Both packers use fresh private staging trees. Hash only the shipped files,
// in portable path order, and check the actual npm payload after installation.
function paths(root, prefix = '') {
    return readdirSync(join(root, prefix), {withFileTypes: true}).flatMap(entry => {
        const name = prefix + entry.name;
        if (entry.isDirectory()) return paths(root, name + '/');
        if (!entry.isFile()) throw new Error('Unexpected non-file in emulator package: ' + name);
        return [name];
    });
}

export function inventory(root) {
    return paths(root)
        .filter(name => name !== 'SHA256SUMS')
        .sort()
        .map(name => createHash('sha256').update(readFileSync(join(root, name))).digest('hex') + '  ' + name + '\n')
        .join('');
}

export function finishEmulatorPackage(root) {
    copyFileSync(new URL('../LICENSE', import.meta.url), join(root, 'LICENSE'));
    copyFileSync(new URL('../packages/LICENSE-MIT', import.meta.url), join(root, 'LICENSE-MIT'));
    writeFileSync(join(root, 'SHA256SUMS'), inventory(root));
}
