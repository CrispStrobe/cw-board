/**
 * An FTP server for the host-side node, from RFC 959: the file client which
 * systems of the time have in their base installation.
 *
 * WHAT IT DOES. Any name and password are let in. Listings, files in both
 * directions, active (PORT) and passive (PASV) data connections, the types
 * ASCII and Image. In ASCII a line ends in CR LF on the network and in LF at
 * the caller's end.
 *
 * WHAT IT DOES NOT. Only stream mode and file structure; no deleting,
 * renaming, appending or restarting. PORT may name only the client itself.
 * Names travel in Latin-1; an entry whose name it lacks is left out.
 *
 * @module
 */

import {ipText} from './ipv4-node.js';

const MAX_LINE = 1024;
const LARGEST_UPLOAD = 32 << 20;
const FIRST_PASSIVE_PORT = 40000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CR = 13, LF = 10;

const bytesOf = text => Uint8Array.from(text, ch => ch.charCodeAt(0));

/** The file's lines with CR LF, whichever ending they have. */
function toNetwork (bytes) {
    let bare = 0;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === LF && bytes[i - 1] !== CR) bare++;
    const out = new Uint8Array(bytes.length + bare);
    for (let i = 0, at = 0; i < bytes.length; i++) {
        if (bytes[i] === LF && bytes[i - 1] !== CR) out[at++] = CR;
        out[at++] = bytes[i];
    }
    return out;
}

const fromNetwork = bytes => bytes.filter((byte, i) => byte !== CR || bytes[i + 1] !== LF);

/** The path as names from the root, or null if it has one no file can have. */
function resolve (folder, path) {
    const names = path.startsWith('/') ? [] : [...folder];
    for (const name of path.split('/')) {
        if (name === '..') names.pop();
        else if (/[\\\0]/.test(name)) return null;
        else if (name && name !== '.') names.push(name);
    }
    return names;
}

/** A folder's entries. A file's bytes have a method of that name. */
const entriesOf = found => found instanceof Uint8Array ? undefined : found?.entries;

/** A shell pattern with * and ? as a regular expression. */
const pattern = text => new RegExp(`^${text.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');

function longLine ({name, folder, size = 0, modified = 0}, now) {
    const date = new Date(modified), old = Math.abs(now - modified) > 180 * 86400e3;
    const two = value => String(value).padStart(2, '0');
    const when = `${MONTHS[date.getUTCMonth()]} ${String(date.getUTCDate()).padStart(2)} ` +
        (old ? ` ${date.getUTCFullYear()}` : `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`);
    return `${folder ? 'drwxr-xr-x' : '-rw-r--r--'}   1 ftp      ftp      ${String(folder ? 0 : size).padStart(8)} ${when} ${name}`;
}

/** One client's control connection. */
class Session {
    constructor (node, control, {find, receive}, passivePort) {
        this.node = node;
        this.control = control;
        this.find = find;
        this.receiver = receive;
        this.passivePort = passivePort;
        this.folder = [];
        this.ascii = true;
        /** Where the next transfer goes: `{open(use)}`, from PORT or PASV. */
        this.route = null;
        this.transfer = null;
        this.closing = false;
        this.line = '';
        this.telnet = false;
        control.on('data', data => this.take(data));
        control.on('end', () => this.leave());
        control.on('close', () => this.leave());
        this.reply(220, 'Simulated LAN file server');
    }

    reply (code, text) {
        if (!this.closing && this.control.state !== 'CLOSED') this.control.write(bytesOf(`${code} ${text}\r\n`));
    }

    leave () {
        this.dropRoute();
        this.transfer?.abort();
        this.control.end();
        this.closing = true;
    }

    dropRoute () {
        this.route?.drop?.();
        this.route = null;
    }

    take (data) {
        for (const byte of data) {
            if (this.closing) return;
            // Telnet codes come before ABOR: 255 and a command, or 255 twice for the character.
            const telnet = this.telnet;
            this.telnet = byte === 255 && !telnet;
            if (this.telnet || (telnet && byte !== 255)) continue;
            if (byte !== LF) {
                this.line += String.fromCharCode(byte);
                if (this.line.length <= MAX_LINE) continue;
                this.reply(500, 'Line too long');
                return this.leave();
            }
            const [, verb, argument] = /^\s*(\S*) ?(.*?)\r?$/s.exec(this.line);
            this.line = '';
            this.command(verb.toUpperCase(), argument);
        }
    }

    command (verb, argument) {
        if (this.transfer && !['ABOR', 'QUIT', 'STAT', 'NOOP'].includes(verb)) return this.reply(425, 'A transfer is under way');
        switch (verb) {
        case 'USER': return this.reply(331, 'Any password will do');
        case 'PASS': return this.reply(230, 'Logged in');
        case 'ACCT': return this.reply(202, 'Not needed');
        case 'SYST': return this.reply(215, 'UNIX Type: L8');
        case 'NOOP': return this.reply(200, 'OK');
        case 'STAT': return this.reply(211, 'Simulated LAN file server');
        case 'ALLO': return this.reply(202, 'Not needed');
        case 'PWD': case 'XPWD': return this.reply(257, `"/${this.folder.join('/').replaceAll('"', '""')}" is the current folder`);
        case 'CWD': case 'XCWD': return this.enter(argument);
        case 'CDUP': case 'XCUP': return this.enter('..');
        case 'TYPE': return this.setType(argument);
        case 'MODE': return /^s$/i.test(argument) ? this.reply(200, 'OK') : this.reply(504, 'Only stream mode');
        case 'STRU': return /^f$/i.test(argument) ? this.reply(200, 'OK') : this.reply(504, 'Only file structure');
        case 'PORT': return this.port(argument);
        case 'PASV': return this.passive();
        case 'LIST': case 'NLST': return this.list(verb === 'LIST', argument);
        case 'SIZE': return this.size(argument);
        case 'RETR': return this.send(argument);
        case 'STOR': return this.store(argument);
        case 'ABOR':
            if (this.transfer) this.transfer.abort();
            return this.reply(226, 'Nothing under way');
        case 'QUIT':
            this.reply(221, 'Goodbye');
            return this.leave();
        default: return this.reply(502, 'Not available here');
        }
    }

    lookUp (path) {
        const names = resolve(this.folder, path);
        return names && this.find(names);
    }

    enter (path) {
        const names = resolve(this.folder, path);
        if (!names || !entriesOf(this.find(names))) return this.reply(550, 'No such folder');
        this.folder = names;
        return this.reply(250, 'OK');
    }

    setType (argument) {
        if (!/^(a( n)?|i|l 8)$/i.test(argument)) return this.reply(504, 'Only types A and I');
        this.ascii = /^a/i.test(argument);
        return this.reply(200, 'OK');
    }

    port (argument) {
        const numbers = argument.split(',').map(Number);
        if (numbers.length !== 6 || !numbers.every(number => Number.isInteger(number) && number >= 0 && number <= 255)) {
            return this.reply(501, 'Not an address');
        }
        const address = numbers.slice(0, 4).join('.'), port = numbers[4] * 256 + numbers[5];
        if (address !== this.control.remote.ip || port < 1024) return this.reply(504, 'Only to the client itself');
        this.dropRoute();
        this.route = {open: use => { this.node.tcp.connect(address, port, use); }};
        return this.reply(200, 'OK');
    }

    passive () {
        this.dropRoute();
        const {tcp} = this.node, port = this.passivePort();
        let early = null, waiting = null;
        tcp.listen(port, connection => {
            if (early || waiting?.taken || connection.remote.ip !== this.control.remote.ip) return connection.abort();
            if (!waiting) { early = connection; return undefined; }
            waiting.taken = true;
            tcp.listeners.delete(port);
            return waiting.use(connection);
        });
        this.route = {
            open: use => {
                if (!early) { waiting = {use, taken: false}; return; }
                tcp.listeners.delete(port);
                use(early);
                if (early.state === 'CLOSED') early.emit('close', early.outcome);
                else early.emit('open');
            },
            drop: () => {
                tcp.listeners.delete(port);
                early?.abort();
            }
        };
        return this.reply(227, `Entering Passive Mode (${[...ipText(this.node.ip).split('.'), port >>> 8, port & 0xff].join(',')})`);
    }

    /** Open the data connection. `begin(connection, transfer)` starts on it and finishes the transfer. */
    open (what, begin) {
        const {route} = this;
        if (!route) return this.reply(425, 'Use PORT or PASV first');
        this.route = null;
        let data = null, opened = false;
        const transfer = this.transfer = {
            finish: (code, text) => {
                if (this.transfer !== transfer) return;
                this.transfer = null;
                this.reply(code, text);
            },
            abort: () => {
                route.drop?.();
                transfer.finish(426, 'Transfer stopped');
                data?.abort();
            }
        };
        this.reply(150, what);
        return route.open(connection => {
            data = connection;
            connection.on('open', () => {
                if (opened) return;
                opened = true;
                begin(connection, transfer);
            });
            connection.on('close', () => transfer.finish(opened ? 426 : 425, opened ? 'Connection lost' : 'No data connection'));
        });
    }

    deliver (what, bytes) {
        return this.open(what, (connection, transfer) => {
            connection.on('sent', () => transfer.finish(226, 'Transfer complete'));
            if (bytes.length) connection.write(bytes);
            connection.end();
        });
    }

    list (long, argument) {
        // Clients pass on what a user would give `ls`.
        const path = argument.replace(/^(-\S*\s*)+/, ''), slash = path.lastIndexOf('/') + 1;
        let found = this.lookUp(path), prefix = path && !path.endsWith('/') ? `${path}/` : path;
        if (!found && /[*?]/.test(path.slice(slash))) {
            const wanted = pattern(path.slice(slash)), all = this.lookUp(path.slice(0, slash) || '.');
            const entries = entriesOf(all)?.filter(({name}) => wanted.test(name));
            prefix = path.slice(0, slash);
            found = entries?.length ? {entries} : null;
        } else if (found && !entriesOf(found)) {
            const names = resolve(this.folder, path);
            found = {entries: entriesOf(this.find(names.slice(0, -1))).filter(({name}) => name.toLowerCase() === names.at(-1).toLowerCase())};
            prefix = path.slice(0, slash);
        }
        if (!found) return this.reply(550, 'No such file or folder');
        const now = Date.now(), entries = found.entries.filter(({name}) => /^[\x20-\xff]*$/.test(name));
        return this.deliver('Here it comes', bytesOf(entries.map(entry => `${long ? longLine(entry, now) : prefix + entry.name}\r\n`).join('')));
    }

    /** The bytes of a file, or null after a refusal. */
    read (path) {
        const found = this.lookUp(path);
        if (found instanceof Uint8Array) return this.ascii ? toNetwork(found) : found;
        if (found?.tooLarge) this.reply(550, 'The file is too large');
        else this.reply(550, found ? 'That is a folder' : 'No such file');
        return null;
    }

    size (path) {
        const bytes = this.read(path);
        if (bytes) this.reply(213, String(bytes.length));
    }

    send (path) {
        const bytes = this.read(path);
        if (bytes) this.deliver(`Opening data connection (${bytes.length} bytes)`, bytes);
    }

    store (path) {
        const name = resolve([], path)?.at(-1);
        if (!this.receiver) return this.reply(550, 'This server takes no files');
        if (!name || !this.receiver.accepts(name)) return this.reply(553, 'That name is taken or not allowed');
        return this.open('Send it', (connection, transfer) => {
            const chunks = [];
            let length = 0;
            connection.on('data', data => {
                length += data.length;
                if (length <= LARGEST_UPLOAD) { chunks.push(data); return; }
                transfer.finish(552, 'The file is too large');
                connection.abort();
            });
            connection.on('end', () => {
                const bytes = new Uint8Array(length);
                let at = 0;
                for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
                const stored = this.receiver.store(name, this.ascii ? fromNetwork(bytes) : bytes);
                connection.end();
                transfer.finish(stored ? 226 : 451, stored ? 'Transfer complete' : 'The file could not be stored');
            });
        });
    }
}

/**
 * Serve FTP on `port` of a node. `find(names)` is the one of `serveFiles`; its
 * entries may have `modified`, in milliseconds. Without `receive` nobody can
 * send files: `receive.accepts(name)` says whether a new file may have that
 * name, and `receive.store(name, bytes)` whether it was kept.
 */
export function serveFtp (node, files, port = 21) {
    let next = FIRST_PASSIVE_PORT;
    const passivePort = () => {
        do next = next === 49151 ? FIRST_PASSIVE_PORT : next + 1; while (node.tcp.listeners.has(next));
        return next;
    };
    node.tcp.listen(port, connection => new Session(node, connection, files, passivePort));
}
