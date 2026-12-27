/** The ports behind `--forward`: programs on this computer reach a server on the simulated LAN. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {connect} from 'node:net';
import {forwardPort, parseForward} from '../scripts/lib/forwarded-port.mjs';
import {createLanWorld, ip, Ipv4Node} from '../src/net/world.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function worldWithGuest(context, forward, options) {
    const world = createLanWorld();
    const guest = world.lan.attach(new Ipv4Node({mac: [2, 0, 0, 0, 0, 10], ip: '10.0.0.150'}));
    const port = await forwardPort(world, {hostPort: 0, address: null, port: 80, ...forward}, options);
    // The forward keeps no process running, so this has to.
    const busy = setInterval(() => {}, 1000);
    context.after(() => {
        clearInterval(busy);
        port.close();
    });
    return {world, guest, port, open: () => connect({host: '127.0.0.1', port: port.hostPort, allowHalfOpen: true})};
}

/** All that comes until the connection is over. A reset counts as the end. */
function read(socket) {
    const data = [];
    socket.on('data', bytes => data.push(bytes)).on('error', () => {});
    return new Promise(resolve => { socket.on('close', () => resolve(Buffer.concat(data))); });
}

test('a forward is HOSTPORT:PORT, with the address of the machine between them if it is fixed', () => {
    assert.deepEqual(parseForward('8080:80'), {hostPort: 8080, address: null, port: 80, count: 1});
    assert.deepEqual(parseForward('0:10.0.0.50:23'), {hostPort: 0, address: '10.0.0.50', port: 23, count: 1});
    assert.deepEqual(parseForward('3000-3255:2048'), {hostPort: 3000, address: null, port: 2048, count: 256});
    for (const text of [undefined, '', '80', '8080:0', '65536:80', '80:65536', '1:10.0.0.256:80', '1:10.0.0:80', '0.0.0.0:8080:80', '8080:80:',
        '0-5:80', '90-80:80', '1000-3000:1000', '65000-65536:1000', '1000-1010:65530', '-90:80', '80-:80']) {
        assert.equal(parseForward(text), null, text);
    }
});

test('bytes go both ways, more than either window takes, and each side ends for itself', async context => {
    const {world, guest, port, open} = await worldWithGuest(context);
    const sent = randomBytes(1_000_000), received = [];
    let from = null;
    guest.tcp.listen(80, connection => {
        from = connection.remote.ip;
        connection.on('data', bytes => received.push(bytes));
        connection.on('end', () => {
            connection.write(sent);
            connection.end();
        });
    });
    world.router.dhcp.leases.set('02:00:00:00:00:0a', ip('10.0.0.150'));
    const socket = open(), answer = read(socket);
    socket.end(sent);
    assert.equal(digest(await answer), digest(sent));
    assert.equal(digest(Buffer.concat(received)), digest(sent));
    assert.equal(from, '10.0.0.1');
    assert.deepEqual(port.describe(), {hostPort: port.hostPort, address: null, port: 80,
        connections: 1, refused: 0, bytesIn: sent.length, bytesOut: sent.length});
    assert.equal(world.router.tcp.connections.size, 0);
});

test('a range of ports goes to as many ports of the machine, and is opened whole or not at all', async context => {
    // Ports which were free a moment ago.
    const probe = await worldWithGuest(context), hostPort = Math.min(probe.port.hostPort, 65000);
    probe.port.close();
    const {guest, port, world} = await worldWithGuest(context, {hostPort, address: '10.0.0.150', port: 2048, count: 3});
    for (let i = 0; i < 3; i++) guest.tcp.listen(2048 + i, connection => { connection.write([65 + i]); connection.end(); });
    const answers = [];
    for (let i = 0; i < 3; i++) {
        const socket = connect({host: '127.0.0.1', port: hostPort + i}), answer = read(socket);
        answers.push((await answer).toString());
    }
    assert.deepEqual(answers, ['A', 'B', 'C']);
    assert.deepEqual([port.describe().count, port.describe().connections], [3, 3]);
    await assert.rejects(forwardPort(world, {hostPort: hostPort - 1, address: null, port: 1, count: 3}), {code: 'EADDRINUSE'});
    const again = await forwardPort(world, {hostPort: hostPort - 1, address: null, port: 1});
    again.close();
});

test('a slow machine makes the program on the host wait', async context => {
    const {guest, port, open} = await worldWithGuest(context, {address: '10.0.0.150'});
    let connection = null, taken = 0;
    guest.tcp.listen(80, opened => {
        connection = opened;
        opened.on('data', bytes => { taken += bytes.length; });
    });
    // The machine is away for a while: its frames wait.
    const deliver = guest.deliver.bind(guest), waiting = [];
    let away = false;
    guest.deliver = frame => (away ? waiting.push(frame) : deliver(frame));
    const socket = open(), over = read(socket), total = 8_000_000;
    socket.write('x');
    while (!taken) await new Promise(resolve => setImmediate(resolve));
    away = true;
    socket.write(Buffer.alloc(total - 1));
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(port.describe().bytesIn < 1_000_000, `${port.describe().bytesIn} bytes taken`);
    while (waiting.length) deliver(waiting.shift());
    away = false;
    while (taken < total) await new Promise(resolve => setImmediate(resolve));
    connection.abort();
    await over;
    assert.equal(port.describe().bytesIn, total);
});

test('without an address, a server or an answer the program on the host is told', async context => {
    const early = await worldWithGuest(context);
    assert.equal((await read(early.open())).length, 0);
    assert.equal(early.port.describe().refused, 1);

    const closed = await worldWithGuest(context, {address: '10.0.0.150'});
    assert.equal((await read(closed.open())).length, 0);
    assert.equal(closed.port.describe().refused, 1);

    const silent = await worldWithGuest(context, {address: '10.0.0.151'}, {patience: 20});
    assert.equal((await read(silent.open())).length, 0);
    assert.deepEqual([silent.port.describe().refused, silent.world.router.tcp.connections.size], [1, 0]);
});

test('a program which breaks off resets the connection to the machine, and closing ends all', async context => {
    const {guest, port, open} = await worldWithGuest(context, {address: '10.0.0.150'});
    const outcomes = [];
    let arrived;
    guest.tcp.listen(80, connection => {
        connection.on('close', outcome => outcomes.push(outcome));
        arrived();
    });
    const next = () => new Promise(resolve => { arrived = resolve; });
    const until = async count => { while (outcomes.length < count) await new Promise(resolve => setImmediate(resolve)); };
    let there = next();
    const first = open();
    first.on('error', () => {});
    await there;
    first.resetAndDestroy();
    await until(1);
    there = next();
    const second = read(open());
    await there;
    port.close();
    await second;
    await until(2);
    assert.deepEqual(outcomes, ['reset', 'reset']);
    assert.equal(port.describe().hostPort, port.hostPort);
});
