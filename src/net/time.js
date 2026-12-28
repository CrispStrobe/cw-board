/**
 * The time of day for guests of a LAN, from a clock the application supplies.
 *
 * Two protocols, both giving UTC:
 *   SNTP   RFC 4330   UDP port 123, answers to a client's request
 *   Time   RFC 868    port 37 over TCP and UDP, which `rdate` asks
 *
 * It does not keep associations, broadcast or authenticate. Only the low 32
 * bits of the seconds since 1900 travel, so from 2036 a guest has to know that
 * they started again.
 *
 * @module
 */

/** From 1900, where both protocols start, to 1970, where JavaScript does. */
const SECONDS_1900_TO_1970 = 2208988800;

const put32 = value => [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255];

/** Milliseconds since 1970 as seconds since 1900 and a binary fraction. */
function timestamp(milliseconds) {
    const seconds = Math.floor(milliseconds / 1000);
    return [...put32((seconds + SECONDS_1900_TO_1970) % 2 ** 32), ...put32(Math.floor((milliseconds - seconds * 1000) / 1000 * 2 ** 32))];
}

/** The answer to an SNTP request, or null for anything else. */
export function answerSntp(request, now) {
    const version = request[0] >>> 3 & 7, mode = request[0] & 7;
    // Version 1 had no modes, and leaves the field at 0.
    if (request.length < 48 || version < 1 || version > 4 || !(mode === 3 || mode === 1 || (version === 1 && mode === 0))) return null;
    const time = timestamp(now);
    return Uint8Array.from([
        version << 3 | (mode === 1 ? 2 : 4),
        1, request[2], 0xf6, // a primary clock, precise to about a millisecond
        ...put32(0), ...put32(0), ...[...'LOCL'].map(letter => letter.charCodeAt(0)),
        ...time, ...Array.from(request.slice(40, 48)), ...time, ...time
    ]);
}

/**
 * Answer both protocols on a node.
 * @param {import('./ipv4-node.js').Ipv4Node} node
 * @param {() => number} [now] milliseconds since 1970, like `Date.now`
 */
export function serveTime(node, now = Date.now) {
    const seconds = () => Uint8Array.from(timestamp(now()).slice(0, 4));
    node.udpBind(123, (request, from, reply) => {
        const answer = answerSntp(request, now());
        if (answer) reply(answer);
    });
    // An answer looks like a question, so two servers must not talk to each other.
    node.udpBind(37, (request, from, reply) => { if (from.port !== 37) reply(seconds()); });
    node.tcp.listen(37, connection => connection.on('open', () => {
        connection.write(seconds());
        connection.end();
    }));
}
