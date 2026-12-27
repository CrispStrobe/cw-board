import {once} from 'node:events';
import {createServer} from 'node:net';
import {ipText} from '../../src/net/world.js';

/** With more bytes than this waiting for the machine, the program on the host is paused. */
const MUCH_WAITING = 256 * 1024;
/** How long the machine has to answer a new connection, in milliseconds. */
const PATIENCE = 30_000;

/** `HOSTPORT:PORT` or `HOSTPORT:ADDRESS:PORT` as an object, or null. Host port 0 stands for any free one. */
export function parseForward(text) {
    const parts = /^(\d{1,5}):(?:(\d{1,3}(?:\.\d{1,3}){3}):)?(\d{1,5})$/.exec(text ?? '');
    if (!parts) return null;
    const hostPort = Number(parts[1]), address = parts[2] ?? null, port = Number(parts[3]);
    if (hostPort > 65535 || port < 1 || port > 65535 || address?.split('.').some(part => part > 255)) return null;
    return {hostPort, address, port};
}

/**
 * Take connections on a port of this computer and carry each to a server in the machine. Only
 * programs on this computer can connect, because the port is on the loopback address. To the
 * machine they come from the router. Without `address` they go to the machine which last got a
 * new address from the router.
 */
export async function forwardPort(world, {hostPort, address, port}, {patience = PATIENCE} = {}) {
    const {router} = world, sockets = new Set();
    // `refused` also counts what the machine did not answer.
    const counts = {connections: 0, refused: 0, bytesIn: 0, bytesOut: 0};
    const server = createServer({allowHalfOpen: true}, socket => {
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
        router.tcp.connect(guest, port, opening => {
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
    });
    server.listen(hostPort, '127.0.0.1');
    await once(server, 'listening');
    server.unref();
    const {port: bound} = server.address();
    return {
        hostPort: bound, port,
        describe: () => ({hostPort: bound, address, port, ...counts}),
        close() {
            server.close();
            for (const socket of sockets) socket.resetAndDestroy();
        }
    };
}
