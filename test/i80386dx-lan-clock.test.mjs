import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withGuestLAN} from '../scripts/lib/i80386dx-lan.mjs';
import {RTC_PHASES_PER_SECOND as second} from '../src/experimental/i80386dx-rtc.js';
import {createI80386DXCOM1EchoROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

test('live phase counter and serial flag track reset, echo and drain', () => {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend: 'compiled', com1: true, rom: createI80386DXCOM1EchoROM()
    });
    board.stepPhase({reset: true});
    assert.equal(board.phases, board.snapshot().phases);
    assert.equal(board.serialPending, false);
    board.serialIn(65);
    const state = board.runWhileSerialQuiet(512, 8);
    assert.equal(board.phases, state.phases);
    assert.equal(board.serialPending, true);
    assert.deepEqual(board.drainSerial(), [65]);
    assert.equal(board.serialPending, false);
});

function setup(lan, start = 0) {
    const calls = [], events = [];
    const card = {};
    const world = {
        lan: {
            attach(member) { assert.equal(member, card); return member; },
            detach(member) { assert.equal(member, card); events.push('detach'); }
        },
        gateway: {closeAll() { events.push('close'); }},
        tick() { events.push(board.phases); }
    };
    const run = (budget, sample) => {
        calls.push([budget, sample]);
        board.phases += Math.min(budget, board.untilHalt);
        return {phases: board.phases};
    };
    const board = {
        phases: start, networkCard: card, untilHalt: Infinity, serialPending: false,
        runPhases: run, runWhileSerialQuiet: run,
        snapshot() { assert.fail('clock polling copied the board'); }
    };
    return {board, host: lan.connect(board, world), calls, events};
}

test('resumed LAN clock honors reset and split runs without polling snapshots', () =>
    withGuestLAN(lan => {
        const {board, host, calls, events} = setup(lan, 17);
        board.phases++; // reset step after attaching the card
        host.runPhases(7);
        board.serialPending = true;
        assert.equal(host.runPhases(2 * second).phases, 25 + 2 * second);
        assert.deepEqual(events, [17 + second, 17 + 2 * second]);
        assert.deepEqual(calls.map(([budget]) => budget), [7, second - 8, second, 8]);
    }));

test('quiet runs yield at a serial tick and resume without double ticking', () =>
    withGuestLAN(lan => {
        const {board, host, calls, events} = setup(lan);
        board.serialPending = true;
        assert.equal(host.runWhileSerialQuiet(second + 50, 1024).phases, second);
        board.serialPending = false;
        assert.equal(host.runWhileSerialQuiet(second + 50, 512).phases, 2 * second + 50);
        assert.deepEqual(events, [second, 2 * second]);
        assert.deepEqual(calls, [[second, 1024], [second, 512], [50, 512]]);
    }));

test('halt before a second does not service retransmissions', () =>
    withGuestLAN(lan => {
        const {board, host, events} = setup(lan);
        board.untilHalt = 7;
        assert.equal(host.runPhases(second).phases, 7);
        assert.deepEqual(events, []);
    }));

for (const failure of [false, true]) {
    test('LAN cleanup after ' + (failure ? 'partial forward failure' : 'early return'), async () => {
        let events;
        const result = withGuestLAN(async lan => {
            ({events} = setup(lan));
            lan.forwards.push({close: () => events.push('port')});
            await Promise.resolve();
            assert.deepEqual(events, []);
            if (failure) throw new Error('port busy');
            return 42;
        });
        if (failure) await assert.rejects(result, /port busy/);
        else assert.equal(await result, 42);
        assert.deepEqual(events, ['port', 'detach', 'close']);
    });
}

test('one failed socket cleanup still releases the other listeners and gateway', async () => {
    let events;
    await assert.rejects(withGuestLAN(lan => {
        ({events} = setup(lan));
        lan.forwards.push({close() { throw new Error('failed socket'); }}, {close: () => events.push('port')});
    }), /failed socket/);
    assert.deepEqual(events, ['port', 'detach', 'close']);
});

test('cleanup errors preserve the original guest failure', async () => {
    const guest = new Error('guest fault'), socket = new Error('socket fault');
    await assert.rejects(withGuestLAN(lan => {
        setup(lan);
        lan.forwards.push({close() { throw socket; }});
        throw guest;
    }), error => {
        assert.deepEqual(error.errors, [guest, socket]);
        return true;
    });
});
