import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sharedFolder} from '../scripts/lib/shared-folder.mjs';
import {createLanWorld, serveFiles} from '../src/net/world.js';

const LONG = Uint8Array.from({length: 3 << 20}, (_, index) => index * 7 ^ index >>> 9);

/** What a client on the LAN gets: the status, the headers and the body. */
function fetchFrom(find, path, method = 'GET') {
    const world = createLanWorld(), client = world.addHost('client'), got = [];
    world.addHost('www', '10.0.0.9');
    world.serveHttp('www', serveFiles(find));
    let ended = false;
    client.tcp.connect('10.0.0.9', 80, connection => {
        connection.on('open', () => connection.write(Buffer.from(`${method} ${path} HTTP/1.0\r\n\r\n`)));
        connection.on('data', data => got.push(Buffer.from(data)));
        connection.on('end', () => { ended = true; connection.end(); });
    });
    assert.ok(ended);
    const all = Buffer.concat(got), split = all.indexOf('\r\n\r\n');
    const [status, ...lines] = all.subarray(0, split).toString('latin1').split('\r\n');
    return {status: Number(status.split(' ')[1]), type: lines.find(line => line.startsWith('content-type'))?.slice(14), body: all.subarray(split + 4)};
}

function folder(context) {
    const base = mkdtempSync(join(tmpdir(), 'net-files-'));
    context.after(() => rmSync(base, {recursive: true, force: true}));
    const root = join(base, 'shared');
    mkdirSync(join(root, 'Games'), {recursive: true});
    writeFileSync(join(base, 'private.txt'), 'private');
    writeFileSync(join(root, 'read me.txt'), 'hello');
    writeFileSync(join(root, 'Games', 'long.bin'), LONG);
    writeFileSync(join(root, '.hidden'), 'private');
    writeFileSync(join(root, 'a<b>é.txt'), 'odd');
    symlinkSync(join(base, 'private.txt'), join(root, 'out.txt'));
    symlinkSync(join(root, 'read me.txt'), join(root, 'in.txt'));
    return sharedFolder(root);
}

test('files and listings of a shared folder reach a client', context => {
    const find = folder(context);
    const {status, type, body} = fetchFrom(find, '/read%20me.txt?x=1');
    assert.deepEqual([status, type, body.toString()], [200, 'text/plain', 'hello']);
    assert.equal(fetchFrom(find, '/READ%20ME.TXT').body.toString(), 'hello', 'a DOS client may change the case');
    assert.equal(fetchFrom(find, '/in.txt').body.toString(), 'hello');
    const long = fetchFrom(find, '/games/LONG.BIN');
    assert.equal(long.type, 'application/octet-stream');
    assert.ok(long.body.equals(LONG));
    const root = fetchFrom(find, '/');
    assert.equal(root.type, 'text/html');
    assert.deepEqual([...root.body.toString('latin1').matchAll(/<a href="([^"]*)">([^<]*)<\/a>(.*)/g)].map(([, ...found]) => found), [
        ['/Games', 'Games/', ''], ['/a%3Cb%3E%C3%A9.txt', 'a&#60;b&#62;&#233;.txt', '  3'],
        ['/in.txt', 'in.txt', '  5'], ['/read%20me.txt', 'read me.txt', '  5']]);
    assert.equal(fetchFrom(find, '/a%3Cb%3E%C3%A9.txt').body.toString(), 'odd');
    assert.match(fetchFrom(find, '/Games/').body.toString(), /<a href="\/">\.\.\/<\/a>\n<a href="\/Games\/long\.bin">long\.bin<\/a> {2}3145728\n/);
});

test('nothing outside the shared folder is served', context => {
    const find = folder(context);
    for (const path of ['/../private.txt', '/%2e%2e/private.txt', '/..%2fprivate.txt', '/Games/../../private.txt', '/out.txt', '/.hidden',
        '/nothing', '/read%20me.txt/x', '/%zz', '/%00']) {
        assert.equal(fetchFrom(find, path).status, 404, path);
    }
    assert.equal(fetchFrom(find, '/', 'POST').status, 405);
    assert.equal(fetchFrom(() => ({tooLarge: true}), '/big').status, 413);
    assert.throws(() => sharedFolder(join(tmpdir(), 'no-such-folder-here')), /ENOENT/);
});
