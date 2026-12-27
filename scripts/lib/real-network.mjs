import {createSocket} from 'node:dgram';
import {lookup} from 'node:dns';
import {connect} from 'node:net';
import {networkInterfaces} from 'node:os';

/** The addresses of this computer, among them public ones, which the policy cannot tell from others. */
function ownAddresses() {
    return Object.values(networkInterfaces()).flat().map(({address}) => address);
}

/**
 * Connections of the host for the gateway of the simulated LAN (src/net/gateway.js), which asks
 * its policy before it uses one. None goes to this computer. They do not keep the process running.
 */
export function realNetwork({own = ownAddresses} = {}) {
    return {
        resolve(name, answer) {
            lookup(name, {family: 4}, (error, address) => answer(error ? null : address));
        },
        tcp({address, port}, events) {
            if (own().includes(address)) {
                queueMicrotask(() => events.close('this computer'));
                return {write() {}, end() {}, destroy() {}, pause() {}, resume() {}};
            }
            const socket = connect({host: address, port, allowHalfOpen: true});
            let failure = null;
            socket.unref();
            socket.on('connect', () => events.open());
            socket.on('data', bytes => events.data(new Uint8Array(bytes)));
            socket.on('end', () => events.end());
            socket.on('error', error => { failure = error.message; });
            socket.on('close', () => events.close(failure));
            return {
                write: bytes => { socket.write(bytes); },
                end: () => { socket.end(); },
                destroy: () => { socket.destroy(); },
                pause: () => { socket.pause(); },
                resume: () => { socket.resume(); }
            };
        },
        udp({address, port}, events) {
            if (own().includes(address)) return {send() {}, close() {}};
            // A connected socket only takes datagrams from the far address and port.
            const socket = createSocket('udp4');
            let early = [], closed = false;
            socket.unref();
            socket.on('message', bytes => events.message(new Uint8Array(bytes)));
            // What cannot be sent is lost, as datagrams may be.
            socket.on('error', () => {});
            socket.connect(port, address, () => {
                if (closed) return;
                for (const bytes of early) socket.send(bytes);
                early = null;
            });
            return {
                send: bytes => {
                    if (closed) return;
                    if (early) early.push(bytes);
                    else socket.send(bytes);
                },
                close: () => {
                    if (closed) return;
                    closed = true;
                    socket.close();
                }
            };
        }
    };
}
