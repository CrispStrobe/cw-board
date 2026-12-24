import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../scripts/run-i80386dx-memory-board.mjs', import.meta.url));

function run(args, input) {
    const result = spawnSync(process.execPath, [cli, '--experimental', ...args], {input, timeout: 15_000});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stderr.length, 0, result.stderr.toString());
    return result.stdout;
}

test('COM1 pipes binary bytes through the PGA terminal, beyond the UART FIFO capacity', () => {
    const input = Buffer.from([0, ...Array.from({length: 21}, (_, n) => 255 - n), 10, 4]);
    assert.deepEqual(run(['--com1', '--compiled', '--pga'], input), input);
});

test('COM1 exits cleanly on empty input and the POST command still reports the stock ROM', () => {
    assert.deepEqual(run(['--com1'], Buffer.alloc(0)), Buffer.alloc(0));
    const post = JSON.parse(run(['--compiled', '--pga']));
    assert.equal(post.cpu.status, 'halted');
    assert.equal(post.phases, 135);
    assert.equal(post.postByte, 0x5a);
});

for (const mode of ['--com1', '--com1-irq']) {
    test(`COM1 ${mode} echoes separate input bursts before stdin closes`, {timeout: 15_000}, async t => {
        const child = spawn(process.execPath, [cli, '--experimental', mode, '--compiled']);
        t.after(() => child.kill());
        const exited = once(child, 'close');
        const errors = [];
        child.stderr.on('data', chunk => errors.push(chunk));
        for (const byte of [0x41, 0x00]) {
            const response = once(child.stdout, 'data');
            child.stdin.write(Buffer.from([byte]));
            const [echo] = await response;
            assert.deepEqual(echo, Buffer.from([byte]));
        }
        child.stdin.end();
        assert.deepEqual(await exited, [0, null]);
        assert.equal(Buffer.concat(errors).length, 0);
    });
}

test('COM1 echoes through the native wired execution region', {
    skip: !process.env.HARRIS_NET_WASM && 'set HARRIS_NET_WASM to the owned native module'
}, () => {
    const input = Buffer.from([0, ...Array.from({length: 21}, (_, n) => 255 - n), 10, 4]);
    assert.deepEqual(run(['--com1', `--native-region=${process.env.HARRIS_NET_WASM}`], input), input);
});
