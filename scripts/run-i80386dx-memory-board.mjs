import assert from 'node:assert/strict';
import {stdin, stdout} from 'node:process';
import {
    createI80386DXCOM1EchoROM, createI80386DXMemoryBoard, createI80386DXTimerInterruptROM, createI80386DXTimerPollROM
} from '../src/experimental/i80386dx-memory-board.js';

async function runCOM1(netBackend, cpuPackage) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, com1: true, rom: createI80386DXCOM1EchoROM()
    });
    board.stepPhase({reset: true});
    for await (const input of stdin) {
        for (let offset = 0; offset < input.length; offset += 16) {
            const slice = input.subarray(offset, offset + 16);
            const output = Buffer.alloc(slice.length);
            for (const [index, byte] of slice.entries()) {
                board.serialIn(byte);
                let echoed = false;
                for (let phase = 0; phase < 512; phase++) {
                    const transfer = board.stepPhase();
                    if (transfer?.kind === 'io-write' && transfer.address === 0x3f8) {
                        const bytes = board.drainSerial();
                        if (!bytes.length) continue; // Boot firmware may be programming the divisor.
                        assert.equal(bytes.length, 1);
                        output[index] = bytes[0];
                        echoed = true;
                        break;
                    }
                }
                assert.ok(echoed, 'COM1 ROM did not transmit within 512 bus phases');
                assert.equal(output[index], byte, 'COM1 ROM did not echo the input byte');
            }
            await new Promise((resolve, reject) => {
                stdout.write(output, error => error ? reject(error) : resolve());
            });
        }
    }
}

if (!process.argv.includes('--experimental')) {
    console.error('Pass --experimental to run the wired 386DX reset ROM.');
    process.exitCode = 1;
} else {
    const netBackend = process.argv.includes('--compiled') ? 'compiled' : 'reference';
    const cpuPackage = process.argv.includes('--pga') ? 'pga132' : 'signals';
    const com1 = process.argv.includes('--com1');
    const pic = process.argv.includes('--pic');
    const irq = process.argv.includes('--irq');
    if (Number(com1) + Number(pic) + Number(irq) > 1) {
        console.error('Choose one of --com1, --pic or --irq.');
        process.exitCode = 1;
    } else if (com1) await runCOM1(netBackend, cpuPackage);
    else if (pic || irq) runTimer(netBackend, cpuPackage, irq);
    else runPOST(netBackend, cpuPackage);
}

function runPOST(netBackend, cpuPackage) {
    const board = createI80386DXMemoryBoard({enabled: true, netBackend, cpuPackage});
    board.stepPhase({reset: true});
    const result = board.runPhases(512);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eax, 0x1796c35a);
    assert.equal(result.postByte, 0x5a);
    assert.equal(result.postWrites, 1);
    const bytes = [0x503, 0x504, 0x505, 0x506].map(address =>
        board.inspectMemory(`ram${address & 3}`).bytes[address >>> 2]);
    assert.deepEqual(bytes, [0x5a, 0xc3, 0x96, 0x17]);
    console.log(JSON.stringify({netBackend, cpuPackage, bytes, ...result}, null, 2));
}

function runTimer(netBackend, cpuPackage, interrupts) {
    const rom = interrupts ? createI80386DXTimerInterruptROM() : createI80386DXTimerPollROM();
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, pit: true, pic: true, interrupts, rom
    });
    board.stepPhase({reset: true});
    const result = board.runPhases(512);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, interrupts ? 0x86 : 0x80);
    if (interrupts) {
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.cpu.lastVector, 8);
        assert.equal(result.cpu.sp, 0x8000);
    }
    assert.equal(result.postWrites, 1);
    assert.equal(result.pic.isr, 0);
    console.log(JSON.stringify({netBackend, cpuPackage, ...result}, null, 2));
}
