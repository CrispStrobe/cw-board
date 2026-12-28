import {once} from 'node:events';
import {createServer} from 'node:net';
import {ipText} from '../../src/net/world.js';

/** With more bytes than this waiting for the machine, the program on the host is paused. */
const MUCH_WAITING = 256 * 1024;
/** How long the machine has to answer a new connection, in milliseconds. */
const PATIENCE = 30_000;
/** The most ports one option opens. */
const MOST_PORTS = 1024;

/**
 * `HOSTPORT:PORT` or `HOSTPORT:ADDRESS:PORT` as an object, or null. Host port 0 stands for any
 * free one. `FIRST-LAST` in place of the host port is a range, which goes to as many ports from `PORT` on.
 */
export function parseForward(text) {
    const parts = /^(\d{1,5})(?:-(\d{1,5}))?:(?:(\d{1,3}(?:\.\d{1,3}){3}):)?(\d{1,5})$/.exec(text ?? '');
    if (!parts) return null;
    const hostPort = Number(parts[1]), last = Number(parts[2] ?? hostPort), address = parts[3] ?? null, port = Number(parts[4]);
    const count = last - hostPort + 1;
    if (last > 65535 || count < 1 || count > MOST_PORTS || (parts[2] !== undefined && hostPort === 0)) return null;
    if (port < 1 || port + count - 1 > 65535 || address?.split('.').some(part => part > 255)) return null;
    return {hostPort, address, port, count};
}

/**
 * Take connections on `count` ports of this computer and carry each to a server in the machine.
 * Only programs on this computer can connect, because the ports are on the loopback address. To
 * the machine they come from the router. Without `address` they go to the machine which last got
 * a new address from the router.
 */
export async function forwardPort(world, {hostPort, address, port, count = 1}, {patience = PATIENCE} = {}) {
    const {router} = world, sockets = new Set();
    // `refused` also counts what the machine did not answer.
    const counts = {connections: 0, refused: 0, bytesIn: 0, bytesOut: 0};
    const carry = (socket, guestPort) => {
        const lease = [...router.dhcp.leases.values()].at(-1);
        const guest = address ?? (lease === undefined ? null : ipText(lease));
        let connection = null, timer = null, paused = false, answered = false;
        sockets.add(socket);
        socket.unref();
        // 'close' follows.
        socket.on('error', () => {});
        socket.on('close', () => {
            sockets.delete(socket);
            clearTimeout(timer);
            // One that broke off is reset. After a proper end the machine still gets what is on its way.
            if (!socket.readableEnded || !socket.writableFinished) connection?.abort();
        });
        // The machine has no address yet, so nothing can answer.
        if (guest === null) {
            counts.refused++;
            socket.resetAndDestroy();
            return;
        }
        router.tcp.connect(guest, guestPort, opening => {
            connection = opening;
            timer = setTimeout(() => connection.abort(), patience);
            timer.unref();
            connection.on('open', () => {
                counts.connections++;
                answered = true;
                clearTimeout(timer);
            });
            connection.on('data', bytes => {
                counts.bytesOut += bytes.length;
                if (!socket.destroyed) socket.write(bytes);
            });
            connection.on('end', () => socket.end());
            connection.on('room', () => {
                if (paused) socket.resume();
                paused = false;
            });
            connection.on('close', outcome => {
                clearTimeout(timer);
                if (outcome === 'closed') return;
                if (!answered) counts.refused++;
                socket.resetAndDestroy();
            });
        });
        socket.on('data', bytes => {
            if (connection.state === 'CLOSED') return;
            counts.bytesIn += bytes.length;
            connection.write(bytes);
            if (connection.queued > MUCH_WAITING) {
                paused = true;
                socket.pause();
            }
        });
        socket.on('end', () => connection.end());
    };
    const servers = [];
    const close = () => {
        for (const server of servers) server.close();
        for (const socket of sockets) socket.resetAndDestroy();
    };
    try {
        for (let i = 0; i < count; i++) {
            const server = createServer({allowHalfOpen: true}, socket => carry(socket, port + i));
            server.listen(hostPort && hostPort + i, '127.0.0.1');
            await once(server, 'listening');
            server.unref();
            servers.push(server);
        }
    } catch (error) {
        close();
        throw error;
    }
    const {port: bound} = servers[0].address();
    return {
        hostPort: bound, port, count, close,
        describe: () => ({hostPort: bound, address, port, ...(count > 1 && {count}), ...counts})
    };
}
