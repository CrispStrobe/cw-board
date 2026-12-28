/** The sockets behind `--internet`. They only reach servers of this file on the loopback address. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {createSocket} from 'node:dgram';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {realNetwork} from '../scripts/lib/real-network.mjs';

const address = '127.0.0.1';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

/** Events of a connection in order, and a promise for the last. */
function follow() {
    const log = [], data = [];
    let closed;
    const over = new Promise(resolve => { closed = resolve; });
    return {log, data, over, events: {
        open: () => log.push('open'), data: bytes => data.push(bytes), end: () => log.push('end'),
        close: failure => { log.push(failure ? 'failed' : 'closed'); closed(); }
    }};
}

async function serve(context, onConnection) {
    const server = createServer({allowHalfOpen: true}, onConnection).listen(0, address);
    context.after(() => server.close());
    await once(server, 'listening');
    return server.address().port;
}

test('bytes go both ways, also after one side has ended and after a pause', async context => {
    const sent = randomBytes(2_000_000), received = [];
    const port = await serve(context, socket => {
        socket.on('data', bytes => received.push(bytes)).on('end', () => socket.end(sent));
    });
    const far = follow(), remote = realNetwork({own: () => []}).tcp({address, port}, far.events);
    remote.write(new Uint8Array(sent));
    remote.end();
    remote.pause();
    setTimeout(() => remote.resume(), 20);
    const busy = setInterval(() => {}, 1000);
    await far.over;
    clearInterval(busy);
    assert.deepEqual(far.log, ['open', 'end', 'closed']);
    assert.equal(digest(Buffer.concat(received)), digest(sent));
    assert.equal(digest(Buffer.concat(far.data)), digest(sent));
});

test('this computer is out of reach, and a closed port reports its failure', async context => {
    let calls = 0;
    const port = await serve(context, socket => { calls++; socket.destroy(); });
    const own = follow();
    const remote = realNetwork().tcp({address, port}, own.events);
    remote.write(new Uint8Array(1));
    await own.over;
    assert.deepEqual([own.log, calls], [['failed'], 0]);
    realNetwork().udp({address, port}, {}).send(new Uint8Array(1));

    const closed = createServer().listen(0, address);
    await once(closed, 'listening');
    const free = closed.address().port;
    closed.close();
    await once(closed, 'close');
    const far = follow(), busy = setInterval(() => {}, 1000);
    realNetwork({own: () => []}).tcp({address, port: free}, far.events);
    await far.over;
    clearInterval(busy);
    assert.deepEqual(far.log, ['failed']);
});

test('datagrams go out in order, and answers come back', async context => {
    const server = createSocket('udp4').bind(0, address);
    context.after(() => server.close());
    await once(server, 'listening');
    server.on('message', (bytes, {port}) => server.send(Buffer.concat([Buffer.from('re '), bytes]), port, address));
    const got = [];
    let all;
    const both = new Promise(resolve => { all = resolve; });
    const flow = realNetwork({own: () => []}).udp({address, port: server.address().port}, {message: bytes => {
        if (got.push(Buffer.from(bytes).toString()) === 2) all();
    }});
    flow.send(Buffer.from('one'));
    flow.send(Buffer.from('two'));
    await both;
    flow.close();
    flow.close();
    flow.send(Buffer.from('late'));
    assert.deepEqual(got, ['re one', 're two']);
});
