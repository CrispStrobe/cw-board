import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {receivingFolder, sharedFolder} from '../scripts/lib/shared-folder.mjs';
import {createLanWorld} from '../src/net/world.js';

const LONG = Uint8Array.from({length: 300_001}, (_, index) => index * 7 ^ index >>> 9);
const text = bytes => Buffer.from(bytes).toString('latin1');
const TREE = {
    'read me.txt': Buffer.from('one\ntwo\r\nthree\n'), 'long.bin': LONG, 'café.txt': Buffer.from('x'), '中.txt': Buffer.from('x'),
    games: {'A.EXE': Buffer.from('MZ'), 'b.txt': Buffer.from('')}
};

function find(names) {
    let at = TREE;
    for (const name of names) at = Object.entries(at instanceof Uint8Array ? {} : at ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
    if (!at || at instanceof Uint8Array) return at ? new Uint8Array(at) : null;
    return {entries: Object.entries(at).map(([name, value]) => ({name, folder: !(value instanceof Uint8Array), size: value.length, modified: Date.UTC(1995, 7, 24)}))};
}

/** A client which speaks the protocol by hand. */
function connect(files = {find}) {
    const world = createLanWorld(), client = world.addHost('client'), server = world.addHost('files');
    world.serveFtp('files', files);
    let replies = '', closed = null, listening = 5000;
    const {connections, listeners} = server.tcp;
    const control = client.tcp.connect('10.0.0.3', 21, connection => connection.on('data', data => { replies += text(data); })
        .on('close', outcome => { closed = outcome; }).on('end', () => connection.end()));
    const say = line => {
        replies = '';
        control.write(typeof line === 'string' ? Buffer.from(`${line}\r\n`, 'latin1') : line);
        return replies;
    };
    /** Run a transfer over a data connection of either kind, sending `bytes` if there are any. */
    const transfer = (line, {passive = false, bytes, late = false} = {}) => {
        const got = [];
        const use = connection => {
            connection.on('data', data => got.push(data)).on('end', () => connection.end());
            if (bytes) connection.on('open', () => { connection.write(bytes); connection.end(); });
        };
        let answer;
        if (passive) {
            const numbers = /^227 .*\((.*)\)\r\n$/.exec(say('PASV'))[1].split(',').map(Number);
            const open = () => client.tcp.connect(numbers.slice(0, 4).join('.'), numbers[4] * 256 + numbers[5], use);
            if (!late) open();
            answer = say(line);
            if (late) { open(); answer = replies; }
        } else {
            const port = listening++;
            client.tcp.listen(port, use);
            assert.match(say(`PORT 10,0,0,2,${port >>> 8},${port & 255}`), /^200 /);
            answer = say(line);
        }
        return {answer, body: Buffer.concat(got)};
    };
    return {say, transfer, control, client, connections, listeners, closed: () => closed, greeting: () => replies};
}

test('a client logs in, looks around and leaves', () => {
    const ftp = connect();
    assert.match(ftp.greeting(), /^220 /);
    assert.match(ftp.say('USER anonymous'), /^331 /);
    assert.match(ftp.say('PASS me@'), /^230 /);
    assert.equal(ftp.say('SYST'), '215 UNIX Type: L8\r\n');
    assert.match(ftp.say('pwd'), /^257 "\/" /);
    assert.match(ftp.say('CWD GAMES'), /^250 /);
    assert.match(ftp.say('PWD'), /^257 "\/GAMES" /);
    assert.match(ftp.say('CWD nothing'), /^550 /);
    assert.match(ftp.say('CWD /read me.txt'), /^550 /);
    assert.match(ftp.say('CDUP'), /^250 /);
    assert.match(ftp.say('CWD ../../..'), /^250 /);
    assert.match(ftp.say('PWD'), /^257 "\/" /);
    assert.match(ftp.say('EPSV'), /^502 /);
    assert.match(ftp.say('TYPE E'), /^504 /);
    assert.match(ftp.say('LIST'), /^425 /);
    assert.match(ftp.say('NOOP\r\nNOOP'), /^200 OK\r\n200 OK\r\n$/);
    assert.match(ftp.say('QUIT'), /^221 /);
    assert.equal(ftp.closed(), 'closed');
    assert.equal(ftp.connections.size, 0);
});

test('files arrive over active and passive connections', () => {
    const ftp = connect();
    ftp.say('TYPE I');
    for (const how of [{}, {passive: true}, {passive: true, late: true}]) {
        const {answer, body} = ftp.transfer('RETR long.bin', how);
        assert.match(answer, /^150 .*300001.*\r\n226 [^\n]*\r\n$/);
        assert.ok(body.equals(LONG));
        assert.equal(ftp.transfer('RETR games/b.txt', how).body.length, 0);
    }
    assert.equal(ftp.transfer('RETR read me.txt').body.toString(), 'one\ntwo\r\nthree\n');
    assert.equal(ftp.say('SIZE READ ME.TXT'), '213 15\r\n');
    ftp.say('TYPE A N');
    assert.equal(ftp.transfer('RETR read me.txt').body.toString(), 'one\r\ntwo\r\nthree\r\n');
    assert.match(ftp.transfer('RETR nothing').answer, /^550 /);
    assert.match(ftp.transfer('RETR games').answer, /^550 /);
    assert.match(ftp.transfer('RETR games\\a.exe').answer, /^550 /);
    assert.equal(ftp.connections.size, 1);
    ftp.say('QUIT');
    assert.deepEqual([...ftp.listeners.keys()], [21]);
});

test('listings have the form of a Unix server', () => {
    const ftp = connect();
    assert.deepEqual(text(ftp.transfer('LIST -la').body).split('\r\n'), [
        '-rw-r--r--   1 ftp      ftp            15 Aug 24  1995 read me.txt',
        '-rw-r--r--   1 ftp      ftp        300001 Aug 24  1995 long.bin',
        '-rw-r--r--   1 ftp      ftp             1 Aug 24  1995 café.txt',
        'drwxr-xr-x   1 ftp      ftp             0 Aug 24  1995 games', '']);
    const names = argument => text(ftp.transfer(`NLST${argument && ` ${argument}`}`, {passive: true}).body).split('\r\n').filter(Boolean);
    assert.deepEqual(names(''), ['read me.txt', 'long.bin', 'café.txt', 'games']);
    assert.deepEqual(names('*.TXT'), ['read me.txt', 'café.txt']);
    assert.deepEqual(names('games'), ['games/A.EXE', 'games/b.txt']);
    assert.deepEqual(names('games/?.exe'), ['games/A.EXE']);
    assert.deepEqual(names('long.bin'), ['long.bin']);
    assert.match(ftp.transfer('LIST *.zip').answer, /^550 /);
    assert.equal(ftp.transfer('RETR café.txt').body.toString(), 'x');
});

test('a client sends files only where the server takes them', () => {
    const kept = new Map();
    const receive = {accepts: name => !kept.has(name), store: (name, bytes) => { kept.set(name, bytes); return name !== 'full'; }};
    assert.match(connect().transfer('STOR a.bin', {bytes: LONG}).answer, /^550 /);
    const ftp = connect({find, receive});
    ftp.say('TYPE I');
    assert.match(ftp.transfer('STOR a.bin', {bytes: LONG}).answer, /^150 .*\r\n226 [^\n]*\r\n$/);
    assert.match(ftp.transfer('STOR games/b.bin', {bytes: LONG, passive: true, late: true}).answer, /^150 .*\r\n226 [^\n]*\r\n$/);
    assert.match(ftp.transfer('STOR a.bin').answer, /^553 /);
    assert.match(ftp.transfer('STOR ..').answer, /^553 /);
    assert.match(ftp.transfer('STOR full', {bytes: LONG}).answer, /\r\n451 /);
    ftp.say('TYPE A');
    ftp.transfer('STOR lines', {bytes: Buffer.from('one\r\ntwo\rthree\r\n')});
    assert.deepEqual([...kept.keys()], ['a.bin', 'b.bin', 'full', 'lines']);
    assert.ok(Buffer.from(kept.get('a.bin')).equals(LONG) && Buffer.from(kept.get('b.bin')).equals(LONG));
    assert.equal(text(kept.get('lines')), 'one\ntwo\rthree\n');
});

test('broken transfers leave nothing behind', () => {
    const kept = [], ftp = connect({find, receive: {accepts: () => true, store: name => kept.push(name) > 0}});
    // Nobody listens there, or it is somebody else.
    assert.match(ftp.say('PORT 10,0,0,2,20,0'), /^200 /);
    assert.match(ftp.say('RETR long.bin'), /^150 .*\r\n425 /);
    assert.match(ftp.say('PORT 10,0,0,1,20,0'), /^504 /);
    assert.match(ftp.say('PORT 10,0,0,2,0,80'), /^504 /);
    assert.match(ftp.say('PORT 1,2'), /^501 /);
    // The client gives up half way, by a reset and by Telnet's interrupt with ABOR.
    let data;
    ftp.client.tcp.listen(5120, connection => { data = connection; });
    ftp.say('PORT 10,0,0,2,20,0');
    assert.match(ftp.say('STOR half'), /^150 [^\n]*\n$/);
    data.write(LONG);
    assert.match(ftp.say('PWD'), /^425 /);
    data.abort();
    assert.match(ftp.greeting(), /\r\n426 /);
    ftp.say('PORT 10,0,0,2,20,0');
    ftp.say('STOR half');
    assert.match(ftp.say(Buffer.from('\xff\xf4\xff\xf2ABOR\r\n', 'latin1')), /^426 .*\r\n226 /);
    assert.equal(data.state, 'CLOSED');
    ftp.say('PASV');
    ftp.say('PASV');
    assert.equal(ftp.listeners.size, 2);
    assert.match(ftp.say('RETR long.bin'), /^150 /);
    ftp.say('ABOR');
    assert.match(ftp.say(`CWD ${'x'.repeat(2000)}`), /^500 /);
    assert.deepEqual([ftp.connections.size, ftp.listeners.size, kept], [0, 1, []]);
});

test('a folder of the host takes new files and keeps its old ones', context => {
    const base = mkdtempSync(join(tmpdir(), 'net-ftp-'));
    context.after(() => rmSync(base, {recursive: true, force: true}));
    writeFileSync(join(base, 'old.txt'), 'old');
    symlinkSync(join(base, 'elsewhere'), join(base, 'link'));
    const receive = receivingFolder(base), ftp = connect({find: sharedFolder(base), receive});
    for (const name of ['old.txt', '.profile']) assert.match(ftp.transfer(`STOR ${name}`).answer, /^553 /, name);
    assert.match(ftp.transfer('STOR link', {bytes: Buffer.from('x')}).answer, /451 /);
    assert.match(ftp.transfer('STOR ../new.txt', {bytes: Buffer.from('new\r\n')}).answer, /226 /);
    assert.equal(ftp.transfer('RETR new.txt').body.toString(), 'new\r\n');
    assert.deepEqual(readdirSync(base).sort(), ['link', 'new.txt', 'old.txt']);
    assert.deepEqual([readFileSync(join(base, 'new.txt'), 'utf8'), readFileSync(join(base, 'old.txt'), 'utf8')], ['new\n', 'old']);
    assert.equal(receive.store('old.txt', Buffer.from('x')), false);
    assert.throws(() => receivingFolder(join(base, 'old.txt')), /expected a folder/);
});
