// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {request} from 'node:http';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {createI80386Worker} from '@crispstrobe/pc-emulator';
import {createNodePc} from '@crispstrobe/pc-emulator/node';

const packageRoot = resolve('node_modules/@crispstrobe/pc-emulator');
const bios = new Uint8Array(0x10000);
bios.set([0xea, 0x00, 0x01, 0x00, 0xf0], 0xfff0);
bios.set([
    0xfa, 0xba, 0xf8, 0x03, 0xec, 0xee, // Echo COM1.
    0xb8, 0x34, 0x12, 0xa3, 0x00, 0x05, 0xf4
], 0x100);

test('the installed package contains only the reviewed runtime and notices', () => {
    assert.equal(typeof createI80386Worker, 'function');
    assert.deepEqual(readdirSync(packageRoot).sort(), [
        'LICENSE', 'LICENSE-MIT', 'NOTICE.md', 'README.md', 'SHA256SUMS', 'browser-assets.json', 'index.d.ts', 'node.d.ts', 'package.json',
        'pc-serve.mjs', 'player', 'scripts', 'src', 'wasm'
    ]);
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
    assert.equal(manifest.dependencies, undefined);
    for (const command of ['bw-pc-run', 'bw-pc-serve']) {
        const bin = process.platform === 'win32' ? command + '.cmd' : command;
        assert.ok(existsSync(resolve('node_modules/.bin', bin)));
    }
});

test('the installed CLI and Node API give the same UART and CPU result', async t => {
    const expected = Buffer.from('Z');
    const interpreter = await createNodePc({media: {bios}});
    t.after(() => interpreter.close());
    const native = await createNodePc({media: {bios}, nativeBlocks: true});
    t.after(() => native.close());
    for (const pc of [interpreter, native]) {
        assert.equal(await pc.sendSerial(90), true);
        await pc.resume();
        const update = await pc.advance(1_000_000);
        assert.deepEqual(Buffer.from(update.serial), expected);
        assert.equal(update.registers.eax, 0x1234);
        assert.equal(update.registers.halted, true);
        assert.deepEqual([...await pc.readMemory(0x500, 2)], [0x34, 0x12]);
        assert.equal((await pc.reset()).registers.pc, 0xfffffff0);
    }

    writeFileSync('bios.bin', bios);
    const output = execFileSync(process.execPath, [process.env.npm_execpath, 'exec', '--offline', '--', 'bw-pc-run',
        '--bios', 'bios.bin', '--guest-ms', '1', '--serial-in', '0:90', '--report', 'state.json'],
    {timeout: 20000});
    assert.deepEqual(output, expected);
    const report = JSON.parse(readFileSync('state.json', 'utf8'));
    assert.equal(report.registers.eax, 0x1234);
    assert.equal(report.inputsDelivered, 1);
});

test('the installed CLI and Worker boot and reset with a selected UTC RTC time', async () => {
    const rtcBios = new Uint8Array(0x10000);
    rtcBios.set([0xea, 0, 1, 0, 0xf0], 0xfff0);
    const registers = [0x32, 9, 8, 7, 4, 2, 0];
    rtcBios.set([
        0xfa, 0xba, 0xf8, 3,
        ...registers.flatMap(register => [0xb0, register, 0xe6, 0x70, 0xe4, 0x71, 0xee]),
        0xf4
    ], 0x100);
    const expected = Buffer.from([0x20, 0x24, 0x02, 0x29, 0x12, 0x34, 0x56]);
    const utc = '2024-02-29T12:34:56Z';
    const rtcUnixSeconds = Date.parse(utc) / 1000;
    for (const profile of [undefined, 'freedos-vga']) {
        const pc = await createNodePc({profile, media: {bios: rtcBios}, rtcUnixSeconds});
        try {
            for (let boot = 0; boot < 2; boot++) {
                await pc.resume();
                assert.deepEqual(Buffer.from((await pc.advance(1_000_000)).serial ?? []), expected);
                await pc.reset();
            }
        } finally {
            pc.close();
        }
    }

    writeFileSync('rtc-bios.bin', rtcBios);
    const cli = resolve(packageRoot, 'scripts/pc-run.mjs');
    const args = [cli, '--bios', 'rtc-bios.bin', '--guest-ms', '1', '--rtc-utc'];
    const output = execFileSync(process.execPath, [...args, utc, '--report', 'rtc-state.json'], {timeout: 20000});
    assert.deepEqual(output, expected);
    assert.equal(JSON.parse(readFileSync('rtc-state.json', 'utf8')).rtcUnixSeconds, rtcUnixSeconds);
    assert.throws(() => execFileSync(process.execPath, [...args, '2024-02-30T12:34:56Z'],
        {stdio: 'pipe', timeout: 20000}), /--rtc-utc must be a valid UTC time/);
    await assert.rejects(createNodePc({media: {bios: rtcBios}, rtcUnixSeconds: -1}), /RTC start time/);
});

test('the installed Node entry rejects a cancelled launch before it starts a Worker', async () => {
    const reason = new Error('test cancellation');
    await assert.rejects(createNodePc({media: {bios}}, {signal: AbortSignal.abort(reason)}), reason);
});

test('the installed pointer keeps click edges ordered and releases after a busy guest', async () => {
    const {createPcPointer} = await import(pathToFileURL(resolve(packageRoot, 'player/pointer.js')));
    const pointer = createPcPointer();
    const packets = [];
    const send = async packet => { packets.push(packet); return true; };
    pointer.sample(0, 0, 0);
    pointer.sample(2, 3, 0);
    pointer.sample(2, 3, 1);
    pointer.sample(2, 3, 0);
    for (let i = 0; i < 3; i++) await pointer.flush(send);
    assert.deepEqual(packets, [
        {dx: 2, dy: 3, buttons: 0}, {dx: 0, dy: 0, buttons: 1}, {dx: 0, dy: 0, buttons: 0}
    ]);
    pointer.sample(2, 3, 2);
    await pointer.flush(send);
    pointer.release(true);
    await pointer.flush(async () => false);
    await pointer.flush(send);
    assert.deepEqual(packets.slice(3), [{dx: 0, dy: 0, buttons: 2}, {dx: 0, dy: 0, buttons: 0}]);
});

test('a refused in-flight mouse packet leaves newer motion and click edges queued', async () => {
    const {createPcPointer} = await import(pathToFileURL(resolve(packageRoot, 'player/pointer.js')));
    const pointer = createPcPointer();
    pointer.sample(0, 0, 0);
    pointer.sample(1, 0, 0);
    let refuse;
    const inFlight = pointer.flush(packet => {
        assert.deepEqual(packet, {dx: 1, dy: 0, buttons: 0});
        return new Promise(resolve => { refuse = resolve; });
    });
    pointer.sample(3, 3, 0);
    pointer.sample(3, 3, 1);
    pointer.sample(3, 3, 0);
    refuse(false);
    await inFlight;

    const packets = [];
    const send = async packet => { packets.push(packet); return true; };
    for (let i = 0; i < 4; i++) await pointer.flush(send);
    assert.deepEqual(packets, [
        {dx: 2, dy: 3, buttons: 0}, {dx: 0, dy: 0, buttons: 1}, {dx: 0, dy: 0, buttons: 0}
    ]);
});

test('a busy mouse retries the same click before later events', async () => {
    const {createPcPointer} = await import(pathToFileURL(resolve(packageRoot, 'player/pointer.js')));
    const pointer = createPcPointer();
    pointer.sample(0, 0, 1);
    pointer.sample(0, 0, 0);
    const packets = [];
    const send = async (packet, options) => {
        assert.equal(options?.reportBusy, true);
        packets.push(packet);
        return packets.length === 1 ? 'busy' : true;
    };
    for (let i = 0; i < 4; i++) await pointer.flush(send);
    assert.deepEqual(packets, [
        {dx: 0, dy: 0, buttons: 1}, {dx: 0, dy: 0, buttons: 1}, {dx: 0, dy: 0, buttons: 0}
    ]);
});

test('discarding pending pointer input cancels a late retry', async () => {
    const {createPcPointer} = await import(pathToFileURL(resolve(packageRoot, 'player/pointer.js')));
    const pointer = createPcPointer();
    pointer.sample(0, 0, 1);
    let resolveSend;
    const inFlight = pointer.flush(() => new Promise(resolve => { resolveSend = resolve; }));
    pointer.release(true);
    resolveSend('busy');
    await inFlight;
    const packets = [];
    const send = async packet => { packets.push(packet); return true; };
    await pointer.flush(send);
    await pointer.flush(send);
    assert.deepEqual(packets, [{dx: 0, dy: 0, buttons: 0}]);
});

test('large motion keeps its signed remainder ahead of later click edges', async () => {
    const {createPcPointer} = await import(pathToFileURL(resolve(packageRoot, 'player/pointer.js')));
    const pointer = createPcPointer();
    pointer.sample(0, 0, 0);
    pointer.sample(300, -230, 0);
    pointer.sample(600, -530, 0);
    pointer.sample(600, -530, 1);
    pointer.sample(600, -530, 0);
    const packets = [];
    const send = async packet => {
        packets.push(packet);
        return packets.length === 2 ? 'busy' : true;
    };
    for (let i = 0; i < 7; i++) await pointer.flush(send);
    assert.deepEqual(packets, [
        {dx: 255, dy: -255, buttons: 0}, {dx: 255, dy: -255, buttons: 0},
        {dx: 255, dy: -255, buttons: 0}, {dx: 90, dy: -20, buttons: 0},
        {dx: 0, dy: 0, buttons: 1}, {dx: 0, dy: 0, buttons: 0}
    ]);
});

test('discard while a large movement is in flight drops the unsent remainder', async () => {
    const {createPcPointer} = await import(pathToFileURL(resolve(packageRoot, 'player/pointer.js')));
    const pointer = createPcPointer();
    pointer.sample(0, 0, 0);
    pointer.sample(-700, 511, 1);
    let resolveSend;
    const inFlight = pointer.flush(packet => {
        assert.deepEqual(packet, {dx: -255, dy: 255, buttons: 1});
        return new Promise(resolve => { resolveSend = resolve; });
    });
    pointer.release(true);
    resolveSend(true);
    await inFlight;
    const packets = [];
    const send = async packet => { packets.push(packet); return true; };
    await pointer.flush(send);
    await pointer.flush(send);
    assert.deepEqual(packets, [{dx: 0, dy: 0, buttons: 0}]);
});

test('the installed Worker and CLI can copy a mounted ATA disk with WASM enabled', async t => {
    const ataGeometry = {cylinders: 2, heads: 8, sectors: 32};
    const disk = Buffer.alloc(2 * 8 * 32 * 512, 0x4d);
    const pc = await createNodePc({media: {bios, hdd: disk}, ataGeometry, nativeBlocks: true});
    t.after(() => pc.close());
    const snapshot = await pc.snapshotAtaMaster();
    assert.equal(snapshot.refused, undefined);
    assert.deepEqual(Buffer.from(snapshot.bytes), disk);
    assert.deepEqual(snapshot.geometry, ataGeometry);
    pc.close();
    const {resolveAtaLayout} = await import(pathToFileURL(resolve(packageRoot, 'src/i80386-ata-layout.js')));
    const exportedLayout = resolveAtaLayout('', snapshot.bytes.length, '386-hard-disk-8x32.img');
    const reopened = await createNodePc({media: {bios, hdd: snapshot.bytes}, ataGeometry: exportedLayout});
    t.after(() => reopened.close());
    const reopenedSnapshot = await reopened.snapshotAtaMaster();
    assert.deepEqual(reopenedSnapshot.geometry, ataGeometry);
    assert.deepEqual(Buffer.from(reopenedSnapshot.bytes), disk);
    writeFileSync('ata-source.img', disk);
    writeFileSync('ata-bios.bin', bios);
    execFileSync(process.execPath, [process.env.npm_execpath, 'exec', '--offline', '--', 'bw-pc-run',
        '--native-blocks', '--bios', 'ata-bios.bin', '--guest-ms', '1', '--hdd', 'ata-source.img', '--ata-layout', '8x32', '--save-hdd', 'ata-export.img'],
    {timeout: 20000});
    assert.deepEqual(readFileSync('ata-export.img'), disk);
});

test('the installed demo boots without media and reports real guest I/O', async t => {
    const {createI80386DemoRom} = await import(pathToFileURL(resolve(packageRoot, 'src/i80386-demo-rom.js')));
    const pc = await createNodePc({media: {bios: createI80386DemoRom()}});
    t.after(() => pc.close());
    await pc.resume();
    const boot = await pc.advance(10_000_000);
    assert.equal(Buffer.from(boot.serial).toString(), '386 demo ready\r\n');
    const text = async (row, length) =>
        String.fromCharCode(...(await pc.readMemory(0xb8000 + row * 160, length * 2)).filter((_, i) => i % 2 === 0));
    assert.equal(await text(0, 20), 'Brickwright 386 demo');
    assert.equal(await pc.keyIn(0x1e), true);
    assert.equal(await pc.sendSerial(90), true);
    const input = await pc.advance(1_000_000);
    assert.equal(await text(1, 22), 'Keyboard scan code: 1E');
    assert.deepEqual([...input.serial], [90]);
    await pc.reset();
    await pc.resume();
    assert.equal(Buffer.from((await pc.advance(10_000_000)).serial).toString(), '386 demo ready\r\n');
    const stdout = execFileSync(process.execPath, [process.env.npm_execpath, 'exec', '--offline', '--', 'bw-pc-run',
        '--demo', '--guest-ms', '8', '--serial-in', '4:88', '--native-blocks',
        '--report', 'demo-execution.json'], {timeout: 20000});
    assert.equal(stdout.toString(), '386 demo ready\r\nX');
    const {execution} = JSON.parse(readFileSync('demo-execution.json', 'utf8'));
    assert.equal(execution.backend, 'wasm');
    assert.equal(execution.wasmSteps, 0);
    assert.equal(execution.wasmBatches, 0);
    assert.ok(execution.realtimeFactor > 0);
});


test('the installed launcher serves only browser assets and stops on request', async t => {
    const launcher = resolve(packageRoot, 'pc-serve.mjs');
    const child = spawn(process.execPath, [launcher], {stdio: ['ignore', 'pipe', 'inherit']});
    const stopped = once(child, 'exit');
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await stopped;
    });
    const output = once(child.stdout, 'data', {signal: AbortSignal.timeout(15000)});
    const [line] = await Promise.race([output, stopped.then(() => { throw new Error('launcher exited before listening'); })]);
    const url = new URL(line.toString().trim());
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, '/player/');
    const redirect = await fetch(new URL('/', url), {redirect: 'manual'});
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), '/player/');
    assert.match(await (await fetch(url)).text(), /Run demo/);
    const worker = await fetch(new URL('../src/i80386-worker-entry.js', url), {method: 'HEAD'});
    assert.equal(worker.status, 200);
    assert.match(worker.headers.get('content-type'), /javascript/);
    assert.equal(await worker.text(), '');
    const wasm = await fetch(new URL('../wasm/i80386-ram-bridge.wasm', url));
    assert.equal(wasm.headers.get('content-type'), 'application/wasm');
    assert.ok(WebAssembly.validate(await wasm.arrayBuffer()));
    for (const path of ['/package.json', '/scripts/pc-run.mjs', '/player/', '/not-installed.img']) {
        const method = path === '/player/' ? 'POST' : 'GET';
        assert.equal((await fetch(new URL(path, url), {method})).status, method === 'POST' ? 405 : 404);
    }
    const foreignHost = await new Promise((resolve, reject) => {
        const req = request(url, {headers: {Host: 'foreign.invalid'}}, response => {
            response.resume();
            resolve(response.statusCode);
        });
        req.on('error', reject);
        req.end();
    });
    assert.equal(foreignHost, 403);
    child.kill('SIGTERM');
    const [code, signal] = await stopped;
    // Windows terminates a child directly instead of delivering a catchable SIGTERM.
    if (process.platform !== 'win32') assert.deepEqual([code, signal], [0, null]);
    await assert.rejects(fetch(url));
});

test('the installed text keyboard encodes printable ASCII as bounded US scan codes', async () => {
    const {pcTextBytes, pcKeyTap, maxPcTextLength} =
        await import(pathToFileURL(resolve(packageRoot, 'player/keyboard.js')));
    assert.deepEqual(pcTextBytes('aC?', true),
        [0x1e, 0x9e, 0x2a, 0x2e, 0xae, 0xaa, 0x2a, 0x35, 0xb5, 0xaa, 0x1c, 0x9c]);
    assert.deepEqual(pcKeyTap('ArrowLeft'), [0xe0, 0x4b, 0xe0, 0xcb]);
    for (let code = 32; code <= 126; code++) assert.ok(pcTextBytes(String.fromCharCode(code))?.length, code);
    assert.equal(pcTextBytes('é'), null);
    assert.equal(pcTextBytes('x'.repeat(maxPcTextLength + 1)), null);
    assert.equal(pcTextBytes('!'.repeat(maxPcTextLength), true).length, 254);
});

test('the installed keyboard emits the keypad and lock-key Set 1 scan codes', async () => {
    const {pcKeyTap} = await import(pathToFileURL(resolve(packageRoot, 'player/keyboard.js')));
    const keypad = [0x52, 0x4f, 0x50, 0x51, 0x4b, 0x4c, 0x4d, 0x47, 0x48, 0x49];
    for (const [digit, scan] of keypad.entries()) {
        assert.deepEqual(pcKeyTap(`Numpad${digit}`), [scan, scan | 0x80], `keypad ${digit}`);
    }
    for (const [code, scan] of [
        ['NumLock', 0x45], ['ScrollLock', 0x46], ['NumpadDecimal', 0x53],
        ['NumpadMultiply', 0x37], ['NumpadSubtract', 0x4a], ['NumpadAdd', 0x4e]
    ]) {
        assert.deepEqual(pcKeyTap(code), [scan, scan | 0x80], code);
    }
    assert.deepEqual(pcKeyTap('NumpadDivide'), [0xe0, 0x35, 0xe0, 0xb5]);
    assert.deepEqual(pcKeyTap('NumpadEnter'), [0xe0, 0x1c, 0xe0, 0x9c]);
    assert.deepEqual(pcKeyTap('ArrowUp'), [0xe0, 0x48, 0xe0, 0xc8]);
});
