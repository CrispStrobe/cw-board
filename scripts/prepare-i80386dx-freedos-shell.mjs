/** Prepare a shell-only copy of the official 1.44 MB floppy. */
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {prepareFreeDOSShellImage} from './lib/freedos-shell-image.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const [source, destination, extra] = process.argv.slice(2);
if (!source || !destination || extra) {
    console.error('Usage: node scripts/prepare-i80386dx-freedos-shell.mjs x86BOOT.img fresh-shell.img');
    process.exitCode = 1;
} else {
    try {
        const original = readFileSync(source);
        const image = prepareFreeDOSShellImage(original);
        writeFileSync(destination, image, {flag: 'wx'});
        console.log(JSON.stringify({destination, sourceSHA256: hash(original), imageSHA256: hash(image)}));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
