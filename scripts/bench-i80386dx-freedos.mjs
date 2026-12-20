/** Time a cold wired FreeDOS boot and a series of COM1 commands. */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {deserialize} from 'node:v8';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const [mode, imagePath, kernelPath, ...args] = process.argv.slice(2);
if (!imagePath || !kernelPath || !['stock', 'shell', 'resume'].includes(mode) || (mode === 'resume' && !args.length)) {
  console.error('Usage: node scripts/bench-i80386dx-freedos.mjs stock|shell image.img kernel.wasm|js [command ...]');
  console.error('       node scripts/bench-i80386dx-freedos.mjs resume image.img kernel.wasm|js prompt.chk [command ...]');
  process.exit(2);
}
const savedPath = mode === 'resume' ? args.shift() : undefined;
const commands = args.length ? args : ['ECHO BENCHMARK-OK', 'VER', 'DIR /B', 'TYPE FDCONFIG.SYS', 'DIR'];
const image = new Uint8Array(readFileSync(imagePath));
const kernel = kernelPath === 'js' ? undefined : new WebAssembly.Module(readFileSync(kernelPath));

function bootToPrompt() {
  const temp = mkdtempSync(join(tmpdir(), 'wired-freedos-bench-'));
  try {
    const checkpoint = join(temp, 'prompt.chk');
    const runner = fileURLToPath(new URL('./run-i80386dx-memory-board.mjs', import.meta.url));
    const wasm = kernel ? resolve(kernelPath) : null;
    const engines = wasm ? [`--native-bus=${wasm}`, `--native-uart=${wasm}`, `--native-pit=${wasm}`] : [];
    const menuReplies = mode === 'stock'
      ? ['--serial-after=Select from Menu', '--serial-input=1', '--serial-after=[Y,N]?', '--serial-input=n' + String.fromCharCode(13)]
      : [];
    const result = spawnSync(process.execPath, [
      runner, '--experimental', '--pga', '--compiled', `--floppy-image=${resolve(imagePath)}`, '--ram-kib=640',
      `--phase-budget=${mode === 'stock' ? 475_000_000 : 90_000_000}`, '--progress-phases=4194304', '--timing',
      ...engines, '--serial-match=plain',
      ...menuReplies, '--serial-until=A:' + String.fromCharCode(92) + '>', `--save-checkpoint=${checkpoint}`
    ], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 8 * 1024 * 1024});
    if (result.error) throw result.error;
    const report = JSON.parse(result.stdout);
    assert.equal(result.status, 0, `boot stopped with ${report.outcome}`);
    assert.equal(report.serialMarkerReached, true);
    console.log(JSON.stringify({event: 'cold-boot', mode, nativeDevices: Boolean(kernel), phases: report.phases,
      dmaBytes: report.isa8237.transferred, ...report.timing}));
    return deserialize(readFileSync(checkpoint));
  } finally {
    rmSync(temp, {recursive: true, force: true});
  }
}

const saved = savedPath ? deserialize(readFileSync(savedPath)) : bootToPrompt();
const {wires, ...savedOptions} = JSON.parse(saved.topology);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const ansiControl = /\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|[78])/g;
const wallStart = performance.now();
const cpuStart = process.cpuUsage();
const board = createI80386DXMemoryBoard({
  ...savedOptions, enabled: true, floppyImage: image, checkpoint: saved,
  nativeBusModule: kernel, nativeUARTModule: kernel, nativePITModule: kernel
});
function timing(wall, cpu) {
  const {user, system} = process.cpuUsage(cpu);
  return {wallMilliseconds: performance.now() - wall, hostCpuMilliseconds: (user + system) / 1000};
}
board.drainSerial();
console.log(JSON.stringify({event: 'restored', nativeDevices: Boolean(kernel), phase: board.snapshot().phases,
  sha256: sha256(image), ...timing(wallStart, cpuStart)}));

const header = image.subarray(19 * 512, 33 * 512);
const names = [];
for (let offset = 0; offset < header.length && header[offset]; offset += 32) {
  const entry = Buffer.from(header.subarray(offset, offset + 32));
  if (entry[0] === 0xe5 || entry[11] & 0x0e) continue;
  const name = entry.toString('latin1', 0, 8).trim();
  const ext = entry.toString('latin1', 8, 11).trim();
  names.push(ext ? name + '.' + ext : name);
}
const prompt = 'A:' + String.fromCharCode(92) + '>';
for (const command of commands) {
  const pending = Buffer.from(command + String.fromCharCode(13));
  let offset = 0, raw = '', plain = '';
  const start = board.snapshot();
  let end = start;
  const wall = performance.now(), cpu = process.cpuUsage();
  const limit = start.phases + 30_000_000;
  while (end.phases < limit) {
    while (offset < pending.length && board.serialIn(pending[offset], {waitForRoom: true})) offset++;
    const remaining = limit - end.phases;
    const next = offset < pending.length
      ? board.runPhases(Math.min(1024, remaining))
      : board.runWhileSerialQuiet(Math.min(65536, remaining), 1024);
    if (next.phases === end.phases) throw new Error(`DOS stopped during ${command}`);
    end = next;
    raw += Buffer.from(board.drainSerial()).toString('latin1');
    plain = raw.replace(ansiControl, '');
    if (offset === pending.length && plain.includes(prompt)) break;
    assert.notEqual(end.cpu.status, 'fault');
  }
  const metrics = timing(wall, cpu);
  assert.ok(plain.includes(prompt), 'command did not return to the prompt');
  if (command === 'VER') assert.match(plain, /FreeCOM[^\n]*0\.86/i);
  if (command === 'DIR /B') for (const name of names) assert.ok(plain.toUpperCase().includes(name), name);
  if (command === 'TYPE FDCONFIG.SYS') {
    const configEntry = Buffer.from(header).indexOf('FDCONFIGSYS');
    assert.ok(configEntry >= 0);
    const entry = Buffer.from(header.subarray(configEntry, configEntry + 32));
    const offset = (33 + entry.readUInt16LE(26) - 2) * 512;
    const size = entry.readUInt32LE(28);
    assert.ok(size <= 512);
    const expected = Buffer.from(image.subarray(offset, offset + size)).toString('latin1');
    const withoutNewlines = text => text.replace(/[\r\n]/g, '');
    assert.ok(withoutNewlines(plain).includes(withoutNewlines(expected)), 'TYPE contents differ from the original FAT data');
  }
  if (command.startsWith('ECHO')) assert.match(plain, /BENCHMARK-OK[^\S\n]*\r?\n/i);
  if (command === 'DIR') assert.match(plain, /bytes free/i);
  console.log(JSON.stringify({event: 'dos-command', command, phases: end.phases - start.phases,
    retired: end.cpu.retired - start.cpu.retired, dmaBytes: end.isa8237.transferred - start.isa8237.transferred,
    ...metrics, output: plain}));
}
assert.equal(sha256(board.exportFloppyImage()), sha256(image));
