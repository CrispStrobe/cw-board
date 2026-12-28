import {test} from 'node:test';
import assert from 'node:assert/strict';
import {answerSntp} from '../src/net/time.js';
import {createLanWorld} from '../src/net/world.js';

// 1 January 1970 is 2208988800 seconds after 1900: RFC 868 gives this number.
const EPOCH = [0x83, 0xaa, 0x7e, 0x80];

function request(first) {
    const bytes = new Uint8Array(48);
    bytes[0] = first;
    bytes[2] = 6;
    bytes.set([1, 2, 3, 4, 5, 6, 7, 8], 40);
    return bytes;
}

test('an SNTP answer has the time and returns the stamp of the client', () => {
    const answer = [...answerSntp(request(0x1b), 750)];
    assert.deepEqual(answer.slice(0, 4), [0x1c, 1, 6, 0xf6]);
    assert.deepEqual(answer.slice(24, 32), [1, 2, 3, 4, 5, 6, 7, 8]);
    for (const at of [16, 32, 40]) assert.deepEqual(answer.slice(at, at + 8), [...EPOCH, 0xc0, 0, 0, 0]);
    assert.equal(answerSntp(request(0xe3), 0)[0], 0x24, 'version 4, from a client whose clock is not set');
    assert.equal(answerSntp(request(0x08), 0)[0], 0x0c, 'version 1 has no mode');
    assert.equal(answerSntp(request(0x19), 0)[0], 0x1a, 'a symmetric peer');
    // The seconds start again on 7 February 2036.
    assert.deepEqual([...answerSntp(request(0x1b), Date.UTC(2036, 1, 7, 6, 28, 17)).slice(40, 44)], [0, 0, 0, 1]);
});

test('what is not a question gets no answer', () => {
    for (const first of [0x1c, 0x1a, 0x1d, 0x03, 0x2b]) assert.equal(answerSntp(request(first), 0), null, first.toString(16));
    assert.equal(answerSntp(request(0x1b).slice(1), 0), null);
    assert.equal(answerSntp(new Uint8Array(0), 0), null);
});

test('guests ask a host over UDP and TCP, and the clock goes on', () => {
    let now = 0;
    const world = createLanWorld(), guest = world.addHost('guest'), got = [];
    world.addHost('clock');
    world.serveTime('clock', () => now);
    guest.udpBind(4000, payload => got.push([...payload]));
    guest.udpSend('10.0.0.3', 37, 4000, []);
    now = 2000;
    guest.udpSend('10.0.0.3', 123, 4000, [...request(0x23)]);
    guest.tcp.connect('10.0.0.3', 37, connection => connection.on('data', data => got.push([...data])).on('end', () => connection.end()));
    assert.deepEqual([got[0], got[1].slice(40, 44), got[2], got.length], [EPOCH, [0x83, 0xaa, 0x7e, 0x82], [0x83, 0xaa, 0x7e, 0x82], 3]);
    assert.equal(guest.tcp.connections.size, 0);
});

test('two servers do not answer each other', () => {
    const world = createLanWorld();
    for (const name of ['one', 'two']) { world.addHost(name); world.serveTime(name, () => 0); }
    world.hosts.get('one.lan').udpSend('10.0.0.3', 37, 37, []);
    assert.equal(world.hosts.get('one.lan').counters.udpIn, 0);
});
