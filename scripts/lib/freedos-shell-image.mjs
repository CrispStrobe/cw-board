/** Prepare an optional shell-only derivative of the official 1.44 MB floppy. */
import {createHash} from 'node:crypto';
import {fatGet} from '../build-dos-image.mjs';

const originalSHA256 = '552f7cbb0625960c050a3e682a4d2121cc2ffdfa9dc9d592ccd49edf179333dc';
const hash = data => createHash('sha256').update(data).digest('hex');
const clusterBytes = 512;
const fatOffset = clusterBytes;
const fatBytes = 9 * clusterBytes;
const rootOffset = 19 * clusterBytes;
const dataOffset = 33 * clusterBytes;

const config = [
    '!LASTDRIVE=Z',
    '!BUFFERS=20',
    '!FILES=40',
    '!SHELL=\\FREEDOS\\BIN\\COMMAND.COM \\FREEDOS\\BIN /E:2048 /P=\\FDAUTO.BAT'
];
const startup = ['@ECHO OFF', 'PATH=A:\\FREEDOS\\BIN', 'PROMPT $P$G'];

function replaceStartup(image, name, lines) {
    for (let entry = rootOffset; entry < dataOffset; entry += 32) {
        if (image.toString('ascii', entry, entry + 11) !== name) continue;
        const length = image.readUInt32LE(entry + 28);
        const text = lines.join('\r\n') + '\r\n';
        if (text.length > length) throw new RangeError(`startup text exceeds ${name}'s allocated length`);
        // Keep the original file size and FAT chains. Pad with short remarks
        // so DOS never sees an overlong input line.
        let padding = '';
        while (length - text.length - padding.length >= 5) {
            const count = Math.min(64, length - text.length - padding.length);
            padding += 'REM' + ' '.repeat(count - 5) + '\r\n';
        }
        const data = Buffer.from((text + padding).padEnd(length), 'ascii');
        const fat = image.subarray(fatOffset, fatOffset + fatBytes);
        let cluster = image.readUInt16LE(entry + 26);
        for (let offset = 0; offset < length; offset += clusterBytes) {
            const start = dataOffset + (cluster - 2) * clusterBytes;
            data.copy(image, start, offset, Math.min(offset + clusterBytes, length));
            cluster = fatGet(fat, cluster);
        }
        return;
    }
    throw new Error(`missing ${name} in the FreeDOS 1.4 root directory`);
}

export function prepareFreeDOSShellImage(source) {
    if (hash(source) !== originalSHA256) throw new Error('expected the original FreeDOS 1.4 144m/x86BOOT.img');
    const image = Buffer.from(source);
    replaceStartup(image, 'FDCONFIGSYS', config);
    replaceStartup(image, 'FDAUTO  BAT', startup);
    return image;
}
