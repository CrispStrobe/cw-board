import {RTC_PHASES_PER_SECOND} from '../../src/experimental/i80386dx-rtc.js';

// Keep retransmissions tied to guest time, including after a checkpoint resume.
function withLANClock(board, world) {
    let next = board.phases + RTC_PHASES_PER_SECOND;
    const inSeconds = (run, quiet = false) => (budget, ...rest) => {
        let at = board.phases;
        const end = at + budget;
        for (;;) {
            const stop = Math.min(next, end);
            const state = run(stop - at, ...rest);
            at = state.phases;
            if (at >= next) {
                world.tick();
                next += RTC_PHASES_PER_SECOND;
            }
            // A serial sample can land exactly on the tick. Let the host reply
            // before advancing the guest through another sampling interval.
            if (at < stop || at >= end || (quiet && board.serialPending)) return state;
        }
    };
    return Object.create(board, {
        runPhases: {value: inSeconds(board.runPhases)},
        runWhileSerialQuiet: {value: inSeconds(board.runWhileSerialQuiet, true)}
    });
}

// One lifetime covers partial port setup, early returns and failed guest runs.
export async function withGuestLAN(run) {
    const forwards = [];
    let world, card, result;
    const failures = [];
    try {
        result = await run({
            forwards,
            connect(board, network) {
                world = network;
                card = world.lan.attach(board.networkCard);
                return withLANClock(board, world);
            }
        });
    } catch (error) {
        failures.push(error);
    } finally {
        // Attempt every release even if one of the host sockets has failed.
        const release = close => {
            try { close(); } catch (error) { failures.push(error); }
        };
        for (const port of forwards) release(() => port.close());
        if (card) release(() => world.lan.detach(card));
        if (world) release(() => world.gateway.closeAll());
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Multiple guest LAN errors');
    return result;
}
