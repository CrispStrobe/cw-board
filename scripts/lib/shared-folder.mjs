import {existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {join, sep} from 'node:path';

const LARGEST_FILE = 32 << 20;

function openFolder(path) {
    const root = realpathSync(path);
    if (!statSync(root).isDirectory()) throw new Error('expected a folder');
    return root;
}

/** A folder of the host which takes new files for `serveFtp`. It never replaces one. */
export function receivingFolder(path) {
    const root = openFolder(path);
    const accepts = name => /^[^./\\\0][^/\\\0]*$/.test(name) && !existsSync(join(root, name));
    return {
        accepts,
        store(name, bytes) {
            try {
                if (!accepts(name)) return false;
                writeFileSync(join(root, name), bytes, {flag: 'wx'});
                return true;
            } catch {
                return false;
            }
        }
    };
}

/**
 * A folder of the host for `serveFiles`, read only. DOS clients may change the
 * case of a name, so one which differs only in that is found too. Names with a
 * leading dot and links out of the folder are left out.
 */
export function sharedFolder(path) {
    const root = openFolder(path);
    const inside = place => place === root || place.startsWith(root.endsWith(sep) ? root : root + sep);
    const entry = (folder, name) => {
        try {
            const place = realpathSync(join(folder, name)), info = statSync(place);
            return inside(place) && (info.isDirectory() || info.isFile()) ? {name, place, folder: info.isDirectory(), size: info.size, modified: info.mtimeMs} : null;
        } catch {
            return null;
        }
    };
    const namesIn = folder => readdirSync(folder).filter(name => !name.startsWith('.')).sort();
    return names => {
        let at = {place: root, folder: true};
        try {
            for (const name of names) {
                if (!at?.folder) return null;
                const all = namesIn(at.place);
                const match = all.includes(name) ? name : all.find(other => other.toLowerCase() === name.toLowerCase());
                at = match === undefined ? null : entry(at.place, match);
            }
            if (!at) return null;
            if (at.folder) return {entries: namesIn(at.place).map(name => entry(at.place, name)).filter(Boolean)};
            return at.size > LARGEST_FILE ? {tooLarge: true} : new Uint8Array(readFileSync(at.place));
        } catch {
            return null;
        }
    };
}
