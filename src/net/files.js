/**
 * Serve a tree of files over the simulated LAN's HTTP server, so that a
 * machine can fetch them with whatever client its system has. Where the files
 * come from is the caller's: a folder of the host, or files a user picked.
 *
 * @module
 */

const TYPES = {htm: 'text/html', html: 'text/html', txt: 'text/plain', gif: 'image/gif', jpg: 'image/jpeg', png: 'image/png'};

/** Text for HTML. The server sends Latin-1, so the rest goes as numbers. */
const escaped = text => text.replace(/[&<>"]|[^\x20-\x7e]/gu, ch => `&#${ch.codePointAt(0)};`);
const failure = (status, text) => ({status, headers: {'content-type': 'text/plain'}, body: `${status} ${text}\n`});

/** The names in a request's path, or null if it has one no file can have. */
function namesOf (path) {
    try {
        const names = path.replace(/[?#].*$/s, '').split('/').filter(Boolean).map(decodeURIComponent);
        return names.some(name => name === '.' || name === '..' || /[/\\\0]/.test(name)) ? null : names;
    } catch {
        return null;
    }
}

function listing (names, entries) {
    const link = (path, text) => `<a href="/${path.map(encodeURIComponent).join('/')}">${escaped(text)}</a>`;
    const rows = entries.map(({name, folder, size}) => link([...names, name], folder ? `${name}/` : name) + (folder ? '' : `  ${size}`));
    if (names.length) rows.unshift(link(names.slice(0, -1), '../'));
    const title = escaped(`/${names.join('/')}`);
    return `<html><head><title>${title}</title></head><body><h1>${title}</h1><pre>\n${rows.join('\n')}\n</pre></body></html>\n`;
}

/**
 * A handler for `serveHttp`. `find(names)` gets the parts of the path, none
 * for the root, and returns the bytes of a file, `{entries: [{name, folder,
 * size}]}` for a folder, `{tooLarge: true}`, or null.
 */
export function serveFiles (find) {
    return ({method, path}) => {
        if (method !== 'GET') return failure(405, 'Method Not Allowed');
        const names = namesOf(path), found = names && find(names);
        if (!found) return failure(404, 'Not Found');
        if (found.tooLarge) return failure(413, 'Content Too Large');
        if (!(found instanceof Uint8Array)) return {status: 200, headers: {'content-type': 'text/html'}, body: listing(names, found.entries)};
        const extension = /\.([^.]+)$/.exec(names.at(-1))?.[1].toLowerCase();
        return {status: 200, headers: {'content-type': TYPES[extension] ?? 'application/octet-stream'}, body: found};
    };
}
