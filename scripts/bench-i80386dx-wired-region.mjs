import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXMemoryBoard, createI80386DXBootROM} from '../src/experimental/i80386dx-memory-board.js';

const [kernelPath, packageFlag, ...extra] = process.argv.slice(2);
if (!kernelPath || (packageFlag !== undefined && packageFlag !== '--pga') || extra.length) {
    throw new Error('Usage: node scripts/bench-i80386dx-wired-region.mjs kernel.wasm [--pga]');
}
const pga = packageFlag === '--pga';
const wasmBytes = new Uint8Array(readFileSync(kernelPath));
const rom = createI80386DXBootROM();
rom.set(assembleRaw(`
    mov ax,01234h
again:
    mov [0500h],ax
    xor ax,ax
    mov ax,[0500h]
    inc ax
    jmp again
`, 0x100), 0x100);

async function run(hybrid, phases) {
    const recipe = createI80386DXMemoryBoard({
        enabled: true, netBackend: 'compiled', rom,
        ...(pga ? {cpuPackage: 'pga132', sramBytes: 640 * 1024} : {})
    });
    const board = hybrid ? await recipe.createNativeExecution(wasmBytes) : recipe;
    if (!hybrid) {
        board.stepPhase({reset: true});
        board.runPhases(2);
    }
    const start = performance.now(), cpuStart = process.cpuUsage();
    const snapshot = board.runPhases(phases);
    const wallMs = performance.now() - start;
    const {user, system} = process.cpuUsage(cpuStart);
    const memory = Array.from({length: pga ? 20 : 4}, (_, lane) => {
        const {bytes, writes, cycle, pending} = board.inspectMemory(hybrid ? lane : `ram${lane}`);
        return {bytes, writes, cycle, pending};
    });
    return {timing: {wallMs, cpuMs: (user + system) / 1000},
        state: {cpu: snapshot.cpu, phases: snapshot.totalPhases ?? snapshot.phases, memory}};
}

const phases = pga ? 1048576 : 524288;
await run(false, 65536);
await run(true, 65536);
for (const nativeFirst of [false, true, false]) {
    const first = await run(nativeFirst, phases);
    const second = await run(!nativeFirst, phases);
    assert.deepEqual(first.state, second.state);
    console.log(JSON.stringify({phases,
        compiled: (nativeFirst ? second : first).timing, hybrid: (nativeFirst ? first : second).timing}));
}
