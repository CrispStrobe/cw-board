import {prepareFreeDOSShellImage} from './lib/freedos-shell-image.mjs';
import {chsToLba, resolveGeometry} from '../src/upd765.js';
import assert from 'node:assert/strict';
import {constants, copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {stdin, stdout} from 'node:process';
import {deserialize, serialize} from 'node:v8';
import {setImmediate as yieldPhaseBatch, setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import {CircuitFault} from '../src/experimental/digital-circuit.js';
import {createLanWorld, SAFETY_NOTES, serveFiles} from '../src/net/world.js';
import {realNetwork} from './lib/real-network.mjs';
import {forwardPort, parseForward} from './lib/forwarded-port.mjs';
import {receivingFolder, sharedFolder} from './lib/shared-folder.mjs';
import {RTC_PHASES_PER_SECOND} from '../src/experimental/i80386dx-rtc.js';
import {ADLIB_SAMPLE_RATE, AdLibSynthesizer} from '../src/experimental/i80386dx-adlib.js';
import {SoundBlasterSamples} from '../src/experimental/i80386dx-sound-blaster.js';
import {terminalKeystrokes} from '../src/experimental/i80386dx-keystrokes.js';
import {
    createI80386DX8237ROM, createI80386DX8237WordROM, createI80386DX8237WordWrapROM, createI80386DXFloppyDemoImage, createI80386DXFloppyROM,
    createI80386DXFloppyBootImage, createI80386DXFloppyBootROM, createI80386DXFloppyStage2Image, createI80386DXFloppyWriteImage, createI80386DXFloppyWriteROM, createI80386DXFloppyBIOSWriteImage, createI80386DXCOM1EchoROM, createI80386DXCOM1InterruptROM, createI80386DXBootROM, createI80386DXMemoryBoard, createI80386DXNMIROM,
    createI80386DXTimerInterruptROM, createI80386DXTimerPollROM, I80386DX_SRAM_BYTES
} from '../src/experimental/i80386dx-memory-board.js';

async function runCOM1(netBackend, cpuPackage, interrupts, nativeRegionPath) {
    const rom = interrupts ? createI80386DXCOM1InterruptROM() : createI80386DXCOM1EchoROM();
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, com1: true, pic: interrupts, interrupts, rom
    });
    const native = nativeRegionPath ?
        await board.createNativeExecution(new Uint8Array(readFileSync(nativeRegionPath))) : null;
    if (!native) board.stepPhase({reset: true});
    if (interrupts) {
        const {cpu} = board.runPhases(512);
        assert.equal(cpu.status, 'halted', 'COM1 IRQ ROM did not reach its receive wait');
        assert.ok(cpu.eflags & 0x200, 'COM1 IRQ ROM did not enable interrupts');
    }
    for await (const input of stdin) {
        for (let offset = 0; offset < input.length; offset += 16) {
            const slice = input.subarray(offset, offset + 16);
            const output = Buffer.alloc(slice.length);
            for (const [index, byte] of slice.entries()) {
                if (native) {
                    native.serialIn(byte);
                    const {serialByte} = native.runPhases(512);
                    assert.equal(serialByte, byte, 'native COM1 ROM did not echo the input byte');
                    output[index] = serialByte;
                    continue;
                }
                board.serialIn(byte);
                let echoed = false;
                let returned = !interrupts;
                const previousInterrupts = interrupts ? board.snapshot().cpu.interruptCount : 0;
                for (let phase = 0; phase < 512; phase++) {
                    const transfer = board.stepPhase();
                    if (transfer?.kind === 'io-write' && transfer.address === 0x3f8) {
                        const bytes = board.drainSerial();
                        if (!bytes.length) continue; // Boot firmware may be programming the divisor.
                        assert.equal(bytes.length, 1);
                        output[index] = bytes[0];
                        echoed = true;
                    }
                    if (echoed && interrupts) {
                        const {cpu, pic} = board.snapshot();
                        returned = cpu.status === 'halted' && cpu.interruptCount === previousInterrupts + 1 && pic.isr === 0;
                    }
                    if (echoed && returned) break;
                }
                assert.ok(echoed, 'COM1 ROM did not transmit within 512 bus phases');
                assert.ok(returned, 'COM1 IRQ handler did not return within 512 bus phases');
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
    const com1IRQ = process.argv.includes('--com1-irq');
    const nmi = process.argv.includes('--nmi');
    const hold = process.argv.includes('--hold');
    const dma = process.argv.includes('--dma');
    const isa8237 = process.argv.includes('--8237');
    const atDMA = process.argv.includes('--at-dma');
    const wordOptions = process.argv.filter(arg => arg === '--at-dma16' || arg.startsWith('--at-dma16='));
    const atDMAWrap = process.argv.includes('--at-dma-wrap');
    const atDMAEOP = process.argv.includes('--at-dma-eop');
    const floppy = process.argv.includes('--floppy');
    const floppyBoot = process.argv.includes('--floppy-boot');
    const floppyStage2 = process.argv.includes('--floppy-stage2');
    const floppyInt13 = process.argv.includes('--floppy-int13');
    const floppyTrack = process.argv.includes('--floppy-int13-track');
    const floppySeek = process.argv.includes('--floppy-int13-seek');
    const floppyWrite = process.argv.includes('--floppy-write');
    const floppyBIOSWrite = process.argv.includes('--floppy-bios-write');
    const imageOptions = process.argv.filter(arg => arg === '--floppy-image' || arg.startsWith('--floppy-image='));
    const imagePath = imageOptions[0]?.slice('--floppy-image='.length);
    const freedosShell = process.argv.includes('--freedos-shell');
    const saveOptions = process.argv.filter(arg => arg === '--save-floppy' || arg.startsWith('--save-floppy='));
    const saveFloppy = saveOptions[0]?.slice('--save-floppy='.length);
    const nextFloppyOptions = process.argv.filter(arg => arg === '--next-floppy' || arg.startsWith('--next-floppy='));
    const nextFloppyPaths = nextFloppyOptions.map(arg => arg.slice('--next-floppy='.length));
    const diskOptions = process.argv.filter(arg => arg === '--hard-disk' || arg.startsWith('--hard-disk='));
    const hardDiskPath = diskOptions[0]?.slice('--hard-disk='.length);
    const geometryOptions = process.argv.filter(arg => arg === '--hard-disk-chs' || arg.startsWith('--hard-disk-chs='));
    const hardDiskCHS = geometryOptions[0]?.slice('--hard-disk-chs='.length);
    const saveDiskOptions = process.argv.filter(arg => arg === '--save-hard-disk' || arg.startsWith('--save-hard-disk='));
    const saveHardDisk = saveDiskOptions[0]?.slice('--save-hard-disk='.length);
    const bootHardDisk = process.argv.includes('--boot-hard-disk');
    const [secondDiskOptions, secondGeometryOptions, saveSecondOptions] = ['--second-hard-disk', '--second-hard-disk-chs', '--save-second-hard-disk']
        .map(name => process.argv.filter(arg => arg === name || arg.startsWith(`${name}=`)).map(arg => arg.slice(name.length + 1)));
    const [secondDiskPath] = secondDiskOptions, [secondDiskCHS] = secondGeometryOptions, [saveSecondDisk] = saveSecondOptions;
    const checkpointOutput = process.argv.filter(arg => arg === '--save-checkpoint' || arg.startsWith('--save-checkpoint='));
    const checkpointInput = process.argv.filter(arg => arg === '--resume-checkpoint' || arg.startsWith('--resume-checkpoint='));
    const saveCheckpoint = checkpointOutput[0]?.slice('--save-checkpoint='.length);
    const resumeCheckpoint = checkpointInput[0]?.slice('--resume-checkpoint='.length);
    const nativeBusOptions = process.argv.filter(arg => arg === '--native-bus' || arg.startsWith('--native-bus='));
    const nativeBusPath = nativeBusOptions[0]?.slice('--native-bus='.length);
    const nativeUARTOptions = process.argv.filter(arg => arg === '--native-uart' || arg.startsWith('--native-uart='));
    const nativeUARTPath = nativeUARTOptions[0]?.slice('--native-uart='.length);
    const nativePITOptions = process.argv.filter(arg => arg === '--native-pit' || arg.startsWith('--native-pit='));
    const nativePITPath = nativePITOptions[0]?.slice('--native-pit='.length);
    const nativeRegionOptions = process.argv.filter(arg => arg === '--native-region' || arg.startsWith('--native-region='));
    const nativeRegionPath = nativeRegionOptions[0]?.slice('--native-region='.length);
    const terminal = process.argv.includes('--terminal');
    const budgetOptions = process.argv.filter(arg => arg === '--phase-budget' || arg.startsWith('--phase-budget='));
    const phaseBudget = budgetOptions.length ? Number(budgetOptions[0].slice('--phase-budget='.length)) : 24000;
    const speaker = process.argv.includes('--speaker');
    const refreshTimer = process.argv.includes('--refresh-timer');
    const keyboard = process.argv.includes('--keyboard');
    const atPIC = process.argv.includes('--at-pic');
    const npx = process.argv.includes('--npx');
    const systemServices = process.argv.includes('--system-services');
    const extendedOptions = process.argv.filter(arg => arg === '--extended-memory' || arg.startsWith('--extended-memory='));
    const extendedMemory = extendedOptions.length > 0 && (extendedOptions[0] === '--extended-memory' ||
        Number(extendedOptions[0].slice('--extended-memory='.length)) * 1024);
    const openBus = process.argv.includes('--open-bus');
    const textScreen = process.argv.includes('--text-screen');
    const cga = process.argv.includes('--cga');
    const vga = process.argv.includes('--vga');
    const pictureOptions = process.argv.filter(arg => arg === '--save-picture' || arg.startsWith('--save-picture='));
    const savePicture = pictureOptions[0]?.slice('--save-picture='.length);
    const printOptions = process.argv.filter(arg => arg === '--save-print' || arg.startsWith('--save-print='));
    const savePrint = printOptions[0]?.slice('--save-print='.length);
    const soundOptions = process.argv.filter(arg => arg === '--save-sound' || arg.startsWith('--save-sound='));
    const saveSound = soundOptions[0]?.slice('--save-sound='.length);
    const soundBlaster = process.argv.includes('--sound-blaster');
    const networkOptions = process.argv.filter(arg => arg === '--network' || arg.startsWith('--network='));
    const networkJumpers = networkOptions[0]?.split('=')[1];
    const network = networkJumpers === undefined ? networkOptions.length > 0 :
        /^0x[0-9a-f]+,\d+$/i.test(networkJumpers) ? {port: Number(networkJumpers.split(',')[0]), irq: Number(networkJumpers.split(',')[1])} : null;
    const shareOptions = process.argv.filter(arg => arg === '--share' || arg.startsWith('--share='));
    const share = shareOptions[0]?.slice('--share='.length);
    const receiveOptions = process.argv.filter(arg => arg === '--receive' || arg.startsWith('--receive='));
    const receive = receiveOptions[0]?.slice('--receive='.length);
    const internetOptions = process.argv.filter(arg => arg === '--internet' || arg.startsWith('--internet='));
    const internet = internetOptions[0]?.slice('--internet='.length);
    const forwards = process.argv.filter(arg => arg === '--forward' || arg.startsWith('--forward='))
        .map(arg => parseForward(arg.slice('--forward='.length)));
    const rtcOptions = process.argv.filter(arg => arg === '--rtc' || arg.startsWith('--rtc='));
    const rtc = rtcOptions.length > 0;
    // The board's clock has no time zone, so read the given time as it stands.
    const rtcSeconds = rtcOptions[0]?.startsWith('--rtc=') ? Date.parse(`${rtcOptions[0].slice('--rtc='.length)}Z`) / 1000 : undefined;
    const timing = process.argv.includes('--timing');
    const progressOptions = process.argv.filter(arg => arg === '--progress-phases' || arg.startsWith('--progress-phases='));
    const progressPhases = progressOptions.length ? Number(progressOptions[0].slice('--progress-phases='.length)) : undefined;
    const serialOptions = process.argv.filter(arg => arg === '--serial-input' || arg.startsWith('--serial-input='));
    const markerOptions = process.argv.filter(arg => arg === '--serial-after' || arg.startsWith('--serial-after='));
    const untilOptions = process.argv.filter(arg => arg === '--serial-until' || arg.startsWith('--serial-until='));
    const serialUntil = untilOptions[0]?.slice('--serial-until='.length);
    const matchOptions = process.argv.filter(arg => arg === '--serial-match' || arg.startsWith('--serial-match='));
    const serialMatch = matchOptions.length ? matchOptions[0].slice('--serial-match='.length) : 'raw';
    const serialReplies = serialOptions.map((option, index) => ({
        input: option.slice('--serial-input='.length),
        after: markerOptions[index]?.slice('--serial-after='.length) ?? ''
    }));
    const memoryOptions = process.argv.filter(arg => arg === '--ram-kib' || arg.startsWith('--ram-kib='));
    const ramKiB = memoryOptions.length ? Number(memoryOptions[0].slice('--ram-kib='.length)) : freedosShell || extendedMemory ? 640 : 256;
    const atDMA16 = wordOptions.length > 0;
    const channel = atDMA16 && wordOptions[0] !== '--at-dma16' ? Number(wordOptions[0].slice('--at-dma16='.length)) : 5;
    const modeOptions = process.argv.filter(arg => arg === '--dma-mode' || arg.startsWith('--dma-mode='));
    const mode = modeOptions.length ? modeOptions[0].slice('--dma-mode='.length) : 'single';
    if (modeOptions.length && (modeOptions.length > 1 || !['demand', 'single', 'block'].includes(mode) ||
        !(isa8237 || atDMA || atDMA16))) {
        console.error('Use --dma-mode=demand, --dma-mode=single or --dma-mode=block with --8237, --at-dma or --at-dma16.');
        process.exitCode = 1;
    } else if (imageOptions.length > 1 || (imageOptions.length && !imagePath)) {
        console.error('Use --floppy-image=path to boot one raw diskette image.');
        process.exitCode = 1;
    } else if (freedosShell && !imagePath) {
        console.error('Use --freedos-shell with the original FreeDOS 1.4 --floppy-image.');
        process.exitCode = 1;
    } else if (saveOptions.length && (!imagePath || saveOptions.length > 1 || !saveFloppy)) {
        console.error('Use one --save-floppy=path with --floppy-image.');
        process.exitCode = 1;
    } else if (nextFloppyOptions.length && (!nextFloppyPaths.every(Boolean) || !(terminal || (imagePath && serialReplies.length)))) {
        console.error('Use --next-floppy=path with --floppy-image and --terminal or --serial-input.');
        process.exitCode = 1;
    } else if (diskOptions.length && (!imagePath || diskOptions.length > 1 || !hardDiskPath || !atPIC || !systemServices || nativeBusPath !== undefined)) {
        console.error('Use one --hard-disk=path with --floppy-image, --at-pic, --system-services and the JavaScript bus.');
        process.exitCode = 1;
    } else if ((geometryOptions.length || saveDiskOptions.length || bootHardDisk) && (!hardDiskPath ||
        geometryOptions.length > 1 || (geometryOptions.length && !/^\d+,\d+,\d+$/.test(hardDiskCHS)) ||
        saveDiskOptions.length > 1 || (saveDiskOptions.length && !saveHardDisk))) {
        console.error('Use --hard-disk-chs=cylinders,heads,sectors, --save-hard-disk=path and --boot-hard-disk with --hard-disk.');
        process.exitCode = 1;
    } else if ((secondDiskOptions.length || secondGeometryOptions.length || saveSecondOptions.length) && (!hardDiskPath || !secondDiskPath ||
        secondDiskOptions.length > 1 || secondGeometryOptions.length > 1 || saveSecondOptions.length > 1 ||
        (secondGeometryOptions.length && !/^\d+,\d+,\d+$/.test(secondDiskCHS)) || (saveSecondOptions.length && !saveSecondDisk))) {
        console.error('Use one --second-hard-disk=path with --hard-disk, and with it --second-hard-disk-chs=cylinders,heads,sectors and --save-second-hard-disk=path.');
        process.exitCode = 1;
    } else if ((checkpointInput.length || checkpointOutput.length) &&
        (!imagePath || checkpointInput.length > 1 || checkpointOutput.length > 1 ||
            (checkpointInput.length && !resumeCheckpoint) || (checkpointOutput.length && !saveCheckpoint))) {
        console.error('Use --save-checkpoint=path or --resume-checkpoint=path with --floppy-image.');
        process.exitCode = 1;
    } else if (nativeBusOptions.length && (!imagePath || nativeBusOptions.length > 1 || !nativeBusPath)) {
        console.error('Use --native-bus=kernel.wasm with --floppy-image.');
        process.exitCode = 1;
    } else if (nativeUARTOptions.length && (!imagePath || nativeUARTOptions.length > 1 || !nativeUARTPath)) {
        console.error('Use --native-uart=kernel.wasm with --floppy-image.');
        process.exitCode = 1;
    } else if (nativePITOptions.length && (!imagePath || nativePITOptions.length > 1 || !nativePITPath)) {
        console.error('Use --native-pit=kernel.wasm with --floppy-image.');
        process.exitCode = 1;
    } else if (nativeRegionOptions.length && (!com1 || nativeRegionOptions.length > 1 || !nativeRegionPath)) {
        console.error('Use --native-region=kernel.wasm with the --com1 ROM.');
        process.exitCode = 1;
    } else if (terminal && (!imagePath || serialOptions.length || markerOptions.length || untilOptions.length)) {
        console.error('Use --terminal with --floppy-image for live input. Use scripted serial options in a separate run.');
        process.exitCode = 1;
    } else if (budgetOptions.length && (!imagePath || budgetOptions.length > 1 ||
            !Number.isSafeInteger(phaseBudget) || phaseBudget < 1 || phaseBudget >= Number.MAX_SAFE_INTEGER)) {
        console.error('Use one positive --phase-budget with --floppy-image and leave room for reset within the safe integer range.');
        process.exitCode = 1;
    } else if (progressOptions.length && (!imagePath || progressOptions.length > 1 ||
            !Number.isSafeInteger(progressPhases) || progressPhases < 1)) {
        console.error('Use one positive --progress-phases with --floppy-image.');
        process.exitCode = 1;
    } else if (speaker && (!imagePath || nativePITOptions.length)) {
        console.error('Use --speaker with --floppy-image and the JavaScript timer.');
        process.exitCode = 1;
    } else if (refreshTimer && !speaker) {
        console.error('Use --refresh-timer with --speaker.');
        process.exitCode = 1;
    } else if (keyboard && (!systemServices || nativeBusPath !== undefined)) {
        console.error('Use --keyboard with --system-services and the JavaScript bus.');
        process.exitCode = 1;
    } else if (rtc && (!imagePath || rtcOptions.length !== 1 ||
        (rtcSeconds !== undefined && !Number.isSafeInteger(rtcSeconds)))) {
        console.error('Use one --rtc or --rtc=YYYY-MM-DDTHH:MM:SS with --floppy-image.');
        process.exitCode = 1;
    } else if ((atPIC || npx || systemServices || textScreen) && !imagePath) {
        console.error('Use --at-pic, --npx, --system-services and --text-screen with --floppy-image.');
        process.exitCode = 1;
    } else if (extendedOptions.length && (extendedOptions.length !== 1 || ![true, 0x200000, 0x400000, 0x800000].includes(extendedMemory) || !imagePath || ramKiB !== 640 || nativeBusPath !== undefined)) {
        console.error('Use one --extended-memory, --extended-memory=2048, =4096 or =8192 with --floppy-image, 640 KiB and the JavaScript bus.');
        process.exitCode = 1;
    } else if (openBus && (!imagePath || nativeBusPath !== undefined)) {
        console.error('Use --open-bus with --floppy-image and the JavaScript bus.');
        process.exitCode = 1;
    } else if (cga && (!systemServices || nativeBusPath !== undefined)) {
        console.error('Use --cga with --system-services and the JavaScript bus.');
        process.exitCode = 1;
    } else if (vga && (cga || !systemServices || nativeBusPath !== undefined)) {
        console.error('Use --vga without --cga, with --system-services and the JavaScript bus.');
        process.exitCode = 1;
    } else if (pictureOptions.length && (!(cga || vga) || pictureOptions.length > 1 || !savePicture)) {
        console.error('Use one --save-picture=path.ppm with --cga or --vga.');
        process.exitCode = 1;
    } else if (printOptions.length && (!systemServices || nativeBusPath !== undefined || printOptions.length > 1 || !savePrint)) {
        console.error('Use one --save-print=path with --system-services and the JavaScript bus.');
        process.exitCode = 1;
    } else if (soundOptions.length && (!imagePath || nativeBusPath !== undefined || soundOptions.length > 1 || !saveSound)) {
        console.error('Use one --save-sound=path.wav with --floppy-image and the JavaScript bus.');
        process.exitCode = 1;
    } else if (soundBlaster && (!imagePath || nativeBusPath !== undefined)) {
        console.error('Use --sound-blaster with --floppy-image and the JavaScript bus.');
        process.exitCode = 1;
    } else if (networkOptions.length && (!imagePath || nativeBusPath !== undefined || networkOptions.length > 1 || !network)) {
        console.error('Use one --network or --network=0xPORT,IRQ with --floppy-image and the JavaScript bus.');
        process.exitCode = 1;
    } else if (shareOptions.length && (!network || shareOptions.length > 1 || !share)) {
        console.error('Use one --share=folder with --network.');
        process.exitCode = 1;
    } else if (receiveOptions.length && (!network || receiveOptions.length > 1 || !receive)) {
        console.error('Use one --receive=folder with --network.');
        process.exitCode = 1;
    } else if (internetOptions.length && (!network || internetOptions.length > 1 || !['web', 'all'].includes(internet))) {
        console.error('Use one --internet=web or --internet=all with --network.');
        process.exitCode = 1;
    } else if (forwards.length && (!network || !forwards.every(Boolean))) {
        console.error('Use --forward=HOSTPORT:PORT or --forward=HOSTPORT:ADDRESS:PORT with --network. HOSTPORT can be a range, FIRST-LAST.');
        process.exitCode = 1;
    } else if (timing && !imagePath) {
        console.error('Use --timing with --floppy-image.');
        process.exitCode = 1;
    } else if ((serialReplies.length && !imagePath) || serialReplies.some(reply => !reply.input) ||
            ((markerOptions.length || serialReplies.length > 1) &&
                (markerOptions.length !== serialReplies.length || serialReplies.some(reply => !reply.after)))) {
        console.error('Use --serial-input=text with --floppy-image. Pair each input with a --serial-after=marker when waiting for one or more prompts.');
        process.exitCode = 1;
    } else if (untilOptions.length && (!imagePath || untilOptions.length > 1 || !serialUntil)) {
        console.error('Use one nonempty --serial-until=marker with --floppy-image.');
        process.exitCode = 1;
    } else if (matchOptions.length && (!imagePath || matchOptions.length > 1 || !['raw', 'plain'].includes(serialMatch))) {
        console.error('Use one --serial-match=raw or --serial-match=plain with --floppy-image.');
        process.exitCode = 1;
    } else if (memoryOptions.length && (!imagePath || memoryOptions.length > 1 ||
            !I80386DX_SRAM_BYTES.includes(ramKiB * 1024))) {
        console.error('Use --ram-kib=64, 128, 256 or 640 with --floppy-image.');
        process.exitCode = 1;
    } else if (wordOptions.length > 1 || ![5, 6, 7].includes(channel)) {
        console.error('Choose one AT DMA word channel with --at-dma16=5, --at-dma16=6 or --at-dma16=7.');
        process.exitCode = 1;
    } else if ([com1, com1IRQ, pic, irq, nmi, hold, dma, isa8237, atDMA, atDMA16, atDMAWrap, atDMAEOP, floppy, floppyBoot, floppyStage2, floppyInt13, floppyTrack, floppySeek, floppyWrite, floppyBIOSWrite, imagePath].filter(Boolean).length > 1) {
        console.error('Choose one of --com1, --com1-irq, --pic, --irq, --nmi, --hold, --dma, --8237, --at-dma, --at-dma16, --at-dma-wrap, --at-dma-eop, --floppy, --floppy-boot, --floppy-stage2, --floppy-int13, --floppy-int13-track, --floppy-int13-seek, --floppy-write, --floppy-bios-write or --floppy-image=path.');
        process.exitCode = 1;
    } else if (com1 || com1IRQ) await runCOM1(netBackend, cpuPackage, com1IRQ, nativeRegionPath);
    else if (pic || irq) runTimer(netBackend, cpuPackage, irq);
    else if (nmi) runNMI(netBackend, cpuPackage);
    else if (dma) runDMA(netBackend, cpuPackage);
    else if (floppyStage2 || floppyInt13 || floppyTrack || floppySeek) {
        runFloppyStage2(netBackend, cpuPackage, floppyInt13 || floppyTrack || floppySeek, floppyTrack, floppySeek);
    }
    else if (imagePath) await runFloppyImage(netBackend, cpuPackage, imagePath, {
        phaseBudget, ramKiB, timing, serialReplies, serialUntil, serialMatch, saveFloppy, progressPhases, freedosShell,
        nextFloppyPaths, hardDiskPath, hardDiskCHS, saveHardDisk, bootHardDisk, secondDiskPath, secondDiskCHS, saveSecondDisk,
        saveCheckpoint, resumeCheckpoint, nativeBusPath, nativeUARTPath, nativePITPath, speaker, refreshTimer, keyboard, rtc, rtcSeconds, atPIC, npx, systemServices, extendedMemory, openBus, textScreen, cga, vga, savePicture, savePrint, saveSound, soundBlaster, network, share, receive, internet, forwards, terminal, terminalBudget: budgetOptions.length ? phaseBudget : Infinity
    });
    else if (floppyWrite || floppyBIOSWrite) runFloppyWrite(netBackend, cpuPackage, floppyBIOSWrite);
    else if (floppyBoot) runFloppyBoot(netBackend, cpuPackage);
    else if (floppy) runFloppy(netBackend, cpuPackage);
    else if (atDMAEOP) runATDMAEOP(netBackend, cpuPackage);
    else if (atDMAWrap) runATDMAWrap(netBackend, cpuPackage);
    else if (atDMA16) runATDMA16(netBackend, cpuPackage, channel, mode);
    else if (isa8237 || atDMA) run8237(netBackend, cpuPackage, atDMA, mode);
    else runPOST(netBackend, cpuPackage, hold);
}

async function runFloppyTerminal(board, {sendInput, inputItems}, initial, budget, replay, capture, pace) {
    const queue = [];
    const transcript = [];
    let closed = stdin.readableEnded;
    let interrupted = false, consumed = 0, previousCR = false;
    const onData = chunk => {
        const bytes = [];
        for (const byte of chunk) {
            if (byte !== 10 || !previousCR) bytes.push(byte === 10 ? 13 : byte);
            previousCR = byte === 13;
        }
        for (const item of inputItems(Buffer.from(bytes))) queue.push(item);
        // Large pastes should block the producer until COM1 or the keyboard has room.
        if (queue.length - consumed >= 4096) stdin.pause();
    };
    const onEnd = () => { closed = true; };
    const onInterrupt = () => { interrupted = true; };
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    process.on('SIGINT', onInterrupt);
    stdin.resume();
    let result = initial;
    try {
        if (replay && !stdout.write(Buffer.from(replay, 'latin1'))) await once(stdout, 'drain');
        while (!interrupted && (!closed || consumed < queue.length) && result.phases - initial.phases < budget) {
            while (consumed < queue.length && sendInput(queue[consumed])) consumed++;
            if (consumed && (consumed === queue.length || consumed >= 4096)) {
                queue.splice(0, consumed);
                consumed = 0;
            }
            if (!closed && stdin.isPaused() && queue.length - consumed < 4096) stdin.resume();
            const before = result.phases;
            result = board.runPhases(Math.min(1024, budget - (before - initial.phases)));
            const output = Buffer.from(board.drainSerial());
            if (output.length) {
                if (capture) transcript.push(output);
                if (!stdout.write(output)) await once(stdout, 'drain');
            }
            if (result.phases === before) break;
            if (pace) await pace(result.phases);
            else await yieldPhaseBatch();
        }
    } finally {
        stdin.off('data', onData);
        stdin.off('end', onEnd);
        process.off('SIGINT', onInterrupt);
        stdin.pause();
    }
    return {result, serial: Buffer.concat(transcript).toString('latin1')};
}

// INT 13h addresses at most 1,024 cylinders of 16 heads and 63 sectors.
function readHardDisk(path, chs, option = '--hard-disk-chs') {
    const info = statSync(path);
    if (!info.isFile()) throw new Error('expected a regular file');
    const [cylinders, heads, sectors] = chs ? chs.split(',').map(Number) : [info.size / (16 * 63 * 512), 16, 63];
    if (!chs && !Number.isInteger(cylinders)) {
        throw new Error(`its size is no whole number of cylinders with 16 heads and 63 sectors; add ${option}`);
    }
    if (cylinders < 1 || cylinders > 1024 || cylinders * heads * sectors * 512 !== info.size) {
        throw new Error('its size does not match 1 to 1,024 cylinders of this geometry');
    }
    const image = Uint8Array.from(readFileSync(path));
    if (image.length !== info.size) throw new Error('hard-disk size changed while reading');
    return {image, cylinders, heads, sectors};
}

function writeNewFile(path, bytes) {
    const staging = mkdtempSync(join(dirname(path), '.wired-disk-'));
    try {
        const image = join(staging, 'image');
        writeFileSync(image, bytes);
        copyFileSync(image, path, constants.COPYFILE_EXCL);
    } finally {
        rmSync(staging, {recursive: true, force: true});
    }
}

/** A WAV file with one channel of 16 bits. */
function encodeWave(samples) {
    const rate = Math.round(ADLIB_SAMPLE_RATE), data = Buffer.alloc(samples.length * 2), header = Buffer.alloc(44);
    samples.forEach((sample, index) => data.writeInt16LE(Math.round(sample * 32767), index * 2));
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

/**
 * A router with DHCP and DNS at 10.0.0.1 and a web server, www.lan, which
 * also tells the host's time. If a folder is shared, it has the files of that,
 * also over FTP. That takes files into a second folder. Nothing reaches the real network unless `internet` says
 * what may, `web` or `all`.
 */
function joinSimulatedLAN(board, files, receive, internet) {
    const world = createLanWorld(internet && {
        egress: {mode: internet}, transport: realNetwork(),
        onDecision: ({allow, protocol, address, port, reason}) =>
            console.error(`${allow ? 'Allowed' : 'Refused'}: ${protocol} ${address}${port === null ? '' : `:${port}`}. ${reason}`)
    });
    if (internet) console.error(SAFETY_NOTES.join('\n'));
    world.addHost('www');
    world.serveHttp('www', files ? serveFiles(files) : () => ({status: 200, headers: {'content-type': 'text/plain'}, body: 'Hello from the simulated LAN\n'}));
    world.serveTime('www');
    if (files || receive) world.serveFtp('www', {find: files ?? (names => names.length ? null : {entries: []}), receive});
    world.lan.attach(board.networkCard);
    return world;
}

/**
 * Wait until the time outside has caught up with the board. An idle board runs faster, and would
 * give up on a server before its answer could arrive. Time the board has lost is not made up.
 */
function paceWithRealTime(phases) {
    let from = phases, since = performance.now();
    return async at => {
        const ahead = (at - from) * 1000 / RTC_PHASES_PER_SECOND - (performance.now() - since);
        if (ahead < 0) {
            from = at;
            since = performance.now();
        }
        if (ahead > 2) await delay(ahead);
        else await yieldPhaseBatch();
    };
}

/** The board with its long runs cut at each second, when the hosts look for segments to send again. */
function withLANClock(board, world) {
    let next = board.snapshot().phases + RTC_PHASES_PER_SECOND;
    const inSeconds = run => (budget, ...rest) => {
        const end = board.snapshot().phases + budget;
        for (;;) {
            const stop = Math.min(next, end), state = run(stop - board.snapshot().phases, ...rest);
            if (state.phases >= next) {
                world.tick();
                next += RTC_PHASES_PER_SECOND;
            }
            // Short of it, the CPU has halted for good or there is serial output.
            if (state.phases < stop || state.phases >= end) return state;
        }
    };
    return Object.create(board, {
        runPhases: {value: inSeconds(board.runPhases)},
        runWhileSerialQuiet: {value: inSeconds(board.runWhileSerialQuiet)}
    });
}

async function runFloppyImage(netBackend, cpuPackage, path, {
    phaseBudget, ramKiB, timing, serialReplies, serialUntil, serialMatch, saveFloppy, progressPhases, freedosShell,
    nextFloppyPaths, hardDiskPath, hardDiskCHS, saveHardDisk, bootHardDisk, secondDiskPath, secondDiskCHS, saveSecondDisk,
    saveCheckpoint, resumeCheckpoint, nativeBusPath, nativeUARTPath, nativePITPath, speaker, refreshTimer, keyboard, rtc, rtcSeconds, atPIC, npx, systemServices, extendedMemory, openBus, textScreen, cga, vga, savePicture, savePrint, saveSound, soundBlaster, network, share, receive, internet, forwards, terminal, terminalBudget
}) {
    const startup = timing ? performance.now() : 0;
    let floppyImage, floppyGeometry;
    try {
        const info = statSync(path);
        if (!info.isFile()) throw new Error('expected a regular file');
        floppyGeometry = resolveGeometry(undefined, info.size);
        floppyImage = Uint8Array.from(readFileSync(path));
        if (floppyImage.length !== info.size) throw new Error('diskette size changed while reading');
        if (freedosShell) floppyImage = prepareFreeDOSShellImage(floppyImage);
    } catch (error) {
        console.error(`Could not read the raw diskette image: ${error.message}`);
        process.exitCode = 1;
        return;
    }
    const nextFloppies = [];
    try {
        for (const next of nextFloppyPaths) {
            if (statSync(next).size !== floppyImage.length) throw new Error('its size differs from the first diskette');
            nextFloppies.push(Uint8Array.from(readFileSync(next)));
        }
    } catch (error) {
        console.error(`Could not read the next raw diskette image: ${error.message}`);
        process.exitCode = 1;
        return;
    }
    let hardDisk = null;
    try {
        if (hardDiskPath) hardDisk = {...readHardDisk(hardDiskPath, hardDiskCHS), boot: bootHardDisk};
        if (secondDiskPath) hardDisk.second = readHardDisk(secondDiskPath, secondDiskCHS, '--second-hard-disk-chs');
    } catch (error) {
        console.error(`Could not read the raw hard-disk image: ${error.message}`);
        process.exitCode = 1;
        return;
    }
    let board, restored, synthesizer, soundBlasterSamples;
    try {
        if (resumeCheckpoint && statSync(resumeCheckpoint).size > 16 * 1024 * 1024 + (hardDisk?.image.length ?? 0) + (hardDisk?.second?.image.length ?? 0)) {
            throw new RangeError(`wired checkpoint exceeds 16 MiB${hardDisk ? ' and the hard-disk images' : ''}`);
        }
        restored = resumeCheckpoint ? deserialize(readFileSync(resumeCheckpoint)) : undefined;
        const modules = new Map();
        const loadKernel = path => {
            if (!path) return undefined;
            if (!modules.has(path)) modules.set(path, new WebAssembly.Module(readFileSync(path)));
            return modules.get(path);
        };
        if (saveSound) synthesizer = new AdLibSynthesizer(restored?.phases);
        if (saveSound && soundBlaster) soundBlasterSamples = new SoundBlasterSamples(restored?.phases);
        board = createI80386DXMemoryBoard({
            enabled: true, netBackend, cpuPackage, sramBytes: ramKiB * 1024, atDMA: true, floppy: true, pit: true, speaker, refreshTimer, rtc, rtcSeconds, atPIC, npx, systemServices, extendedMemory, openBus, resetPort: systemServices && nativeBusPath === undefined,
            cga, vga, printer: savePrint !== undefined, network, adlib: saveSound !== undefined || soundBlaster, onAdLib: synthesizer && ((...write) => synthesizer.write(...write)),
            soundBlaster, onSoundBlaster: soundBlasterSamples && ((...level) => soundBlasterSamples.write(...level)), keyboard, keyboardIRQ: systemServices && nativeBusPath === undefined,
            pic: true, interrupts: true, com1: true, floppyBIOS: true, floppyImage, floppyGeometry,
            floppyWritable: saveFloppy !== undefined, hardDisk, checkpoint: restored,
            nativeBusModule: loadKernel(nativeBusPath),
            nativeUARTModule: loadKernel(nativeUARTPath),
            nativePITModule: loadKernel(nativePITPath)
        });
    } catch (error) {
        console.error(`Could not initialize the wired 386DX board: ${error.message}`);
        process.exitCode = 1;
        return;
    }
    let lanWorld = null;
    const openForwards = [];
    if (network) {
        let files, inbox;
        try {
            files = share && sharedFolder(share);
            inbox = receive && receivingFolder(receive);
        } catch (error) {
            console.error(`Could not open the folder: ${error.message}`);
            process.exitCode = 1;
            return;
        }
        lanWorld = joinSimulatedLAN(board, files, inbox, internet);
        board = withLANClock(board, lanWorld);
        try {
            for (const forward of forwards) {
                const open = await forwardPort(lanWorld, forward);
                openForwards.push(open);
                const range = first => (open.count > 1 ? `s ${first}-${first + open.count - 1}` : ` ${first}`);
                console.error(`Forwarding 127.0.0.1 port${range(open.hostPort)} to port${range(open.port)} of the machine.`);
            }
        } catch (error) {
            console.error(`Could not listen on this computer: ${error.message}`);
            for (const open of openForwards) open.close();
            process.exitCode = 1;
            return;
        }
    }
    if (!resumeCheckpoint) board.stepPhase({reset: true});
    const initial = board.snapshot();
    const startupMilliseconds = timing ? performance.now() - startup : undefined;
    if (phaseBudget > Number.MAX_SAFE_INTEGER - initial.phases) {
        console.error('The phase budget exceeds the safe counter range after resume.');
        process.exitCode = 1;
        return;
    }
    const startCPU = timing ? process.cpuUsage() : null;
    const started = timing ? performance.now() : 0;
    const measureTiming = state => {
        if (!timing) return undefined;
        const wallMilliseconds = performance.now() - started;
        const cpu = process.cpuUsage(startCPU);
        const phasesExecuted = state.phases - initial.phases;
        return {
            wallMilliseconds,
            hostCpuMilliseconds: (cpu.user + cpu.system) / 1000,
            phasesExecuted,
            phasesPerSecond: Math.round(phasesExecuted * 1000 / wallMilliseconds),
            instructionsPerSecond: Math.round((state.cpu.retired - initial.cpu.retired) * 1000 / wallMilliseconds)
        };
    };
    // Byte 1Ch (Ctrl-\) puts the next diskette in the drive. The one it replaces goes to the end of the row.
    // With --keyboard the rest are lists of scan codes.
    let keyAt = 0;
    const sendInput = item => {
        if (typeof item === 'object') {
            const {phases} = board.snapshot();
            if (phases < keyAt + item.wait || !board.keyboardIn(item.codes, {waitForRoom: true})) return false;
            keyAt = phases;
            return true;
        }
        if (item !== 0x1c || !nextFloppies.length) return board.serialIn(item, {waitForRoom: true});
        const removed = board.exportFloppyImage();
        if (!board.replaceFloppy(nextFloppies[0], {writable: saveFloppy !== undefined})) return false;
        nextFloppies.shift();
        nextFloppies.push(removed);
        return true;
    };
    const inputItems = bytes => {
        if (!keyboard) return bytes;
        if (!nextFloppies.length) return terminalKeystrokes(bytes);
        const items = [];
        for (let start = 0; start <= bytes.length;) {
            const change = bytes.indexOf(0x1c, start), end = change < 0 ? bytes.length : change;
            items.push(...terminalKeystrokes(bytes.subarray(start, end)));
            if (change >= 0) items.push(0x1c);
            start = end + 1;
        }
        return items;
    };
    const realTime = internet || forwards.length > 0;
    const pace = realTime ? paceWithRealTime(initial.phases) : null;
    // About ten milliseconds, after which the connections of the host get their turn.
    const batch = realTime ? 95_000 : Infinity;
    let result;
    let serial = '', serialInputBytes = 0, serialMarkerReached = false;
    try {
        const serialControl = serialReplies.length > 0 || serialUntil !== undefined;
        if (terminal) {
            ({result, serial} = await runFloppyTerminal(
                board, {sendInput, inputItems}, initial, terminalBudget, restored?.consoleReplay, Boolean(saveCheckpoint), pace));
        } else if (!serialControl && progressPhases === undefined && !pace) result = board.runPhases(phaseBudget);
        else {
            const replies = serialReplies.map(({input, after}) => ({
                input: inputItems(Buffer.from(input)), marker: Buffer.from(after).toString('latin1')
            }));
            const endMarker = Buffer.from(serialUntil ?? '').toString('latin1');
            // The serial BIOS emits CSI commands and ESC 7/8 around individual cells.
            const ansiControl = /\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|[78])/g;
            const ansiTail = /\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*)?(?![\s\S])/;
            const plainMarkers = serialMatch === 'plain';
            let plainText = '', pendingAnsi = '';
            let replyIndex = 0, inputOffset = 0, searchFrom = 0, markerSeen = false;
            let progressSerialOffset = 0;
            result = initial;
            const endPhase = initial.phases + phaseBudget;
            while (true) {
                const reply = replies[replyIndex];
                const marker = reply?.marker ?? endMarker;
                const matchText = plainMarkers ? plainText : serial;
                if (!markerSeen) {
                    markerSeen = matchText.includes(marker, searchFrom);
                    // Preserve enough of this batch to match a marker split across two batches.
                    if (!markerSeen) searchFrom = Math.max(searchFrom, matchText.length - marker.length + 1);
                }
                if (!reply && endMarker && markerSeen) {
                    serialMarkerReached = true;
                    break;
                }
                if (result.phases >= endPhase || (result.cpu.status === 'halted' && !(result.cpu.eflags & 0x200))) break;
                if (reply && markerSeen) {
                    while (inputOffset < reply.input.length && sendInput(reply.input[inputOffset])) {
                        inputOffset++;
                        serialInputBytes++;
                    }
                    if (inputOffset === reply.input.length) {
                        replyIndex++;
                        inputOffset = 0;
                        searchFrom = matchText.length;
                        markerSeen = false;
                    }
                }
                const phasesSinceReset = result.phases - initial.phases;
                const toProgress = progressPhases === undefined ? Infinity : progressPhases - phasesSinceReset % progressPhases;
                const budget = Math.min(toProgress, endPhase - result.phases, batch);
                if (serialControl && markerSeen && reply) result = board.runPhases(Math.min(1024, budget));
                else if (serialControl) result = board.runWhileSerialQuiet(budget, 1024);
                else result = board.runPhases(budget);
                if (pace) await pace(result.phases);
                const chunk = Buffer.from(board.drainSerial()).toString('latin1');
                serial += chunk;
                if (plainMarkers && chunk) {
                    const text = pendingAnsi + chunk;
                    pendingAnsi = text.match(ansiTail)?.[0] ?? '';
                    plainText += text.slice(0, text.length - pendingAnsi.length).replace(ansiControl, '');
                }
                if (result.phases - initial.phases === phasesSinceReset + toProgress) {
                    const {cs, eip, retired} = result.cpu;
                    console.error(JSON.stringify({event: 'floppy-progress', phases: result.phases - initial.phases,
                        cs, eip, retired, dmaBytes: result.isa8237.transferred,
                        serial: serial.slice(progressSerialOffset), timing: measureTiming(result)}));
                    progressSerialOffset = serial.length;
                }
            }
        }
    } catch (error) {
        if (!(error instanceof CircuitFault)) throw error;
        result = board.snapshot();
    }
    const rates = measureTiming(result);
    let outcome = 'phase-budget';
    if (result.fault) outcome = 'fault';
    else if (serialMarkerReached) outcome = 'serial-marker';
    else if (terminal) outcome = 'terminal-exit';
    else if (result.cpu.status === 'halted' && !(result.cpu.eflags & 0x200)) {
        outcome = result.cpu.csBase === 0xf0000 ? 'boot-rom-halt' : 'guest-halt';
    }
    const succeeded = outcome === (terminal ? 'terminal-exit' : serialUntil === undefined ? 'guest-halt' : 'serial-marker');
    if (!succeeded) process.exitCode = 1;
    serial += Buffer.from(board.drainSerial()).toString('latin1');
    const report = {netBackend, cpuPackage, phaseBudget, ramKiB, outcome, floppyGeometry, serial, ...result};
    if (textScreen) report.textScreen = board.readTextScreen();
    if (lanWorld) report.lan = {...lanWorld.describe(), frames: {...lanWorld.lan.counters},
        ...(openForwards.length && {forwards: openForwards.map(open => open.describe())})};
    for (const open of openForwards) open.close();
    lanWorld?.gateway.closeAll();
    if (savePrint) {
        const printed = Buffer.from(board.drainPrinter());
        try {
            writeNewFile(savePrint, printed);
            report.savedPrint = {path: savePrint, bytes: printed.length};
        } catch (error) {
            console.error(`Could not save the printed bytes: ${error.message}`);
            process.exitCode = 1;
        }
    }
    if (saveSound) {
        const samples = synthesizer.render(result.phases);
        soundBlasterSamples?.render(result.phases).forEach((sample, index) => {
            samples[index] = Math.max(-1, Math.min(1, samples[index] + sample / 2));
        });
        try {
            writeNewFile(saveSound, encodeWave(samples));
            report.savedSound = {path: saveSound, seconds: samples.length / ADLIB_SAMPLE_RATE, ...synthesizer.report()};
        } catch (error) {
            console.error(`Could not save the sound: ${error.message}`);
            process.exitCode = 1;
        }
    }
    if (savePicture) {
        const {mode, width, height, rgba} = board.renderDisplay();
        try {
            writeNewFile(savePicture, Buffer.concat([
                Buffer.from(`P6 ${width} ${height} 255\n`), Buffer.from(rgba.filter((_, index) => (index & 3) !== 3))
            ]));
            report.savedPicture = {path: savePicture, mode, width, height};
        } catch (error) {
            console.error(`Could not save the picture: ${error.message}`);
            process.exitCode = 1;
        }
    }
    if (serialReplies.length) report.serialInputBytes = serialInputBytes;
    if (serialUntil !== undefined) report.serialMarkerReached = serialMarkerReached;
    if (rates) report.timing = {startupMilliseconds, ...rates};
    if (nativeBusPath) report.busEngine = 'wasm';
    if (nativeUARTPath) report.uartEngine = 'wasm';
    if (nativePITPath) report.pitEngine = 'wasm';
    if (resumeCheckpoint) report.resumedFromPhase = initial.phases;
    if (!succeeded && [saveFloppy, saveHardDisk, saveSecondDisk].some(path => path !== undefined)) {
        console.error(`Did not save the changed disks, because the run ended with ${outcome}.${
            outcome === 'phase-budget' && !saveCheckpoint ? ' With --save-checkpoint a later run can go on from there.' : ''}`);
    }
    if (succeeded && saveFloppy !== undefined) {
        try {
            if (result.floppy.phase === 'exec') throw new Error('floppy transfer is still in progress');
            writeNewFile(saveFloppy, board.exportFloppyImage());
            report.savedFloppy = saveFloppy;
        } catch (error) {
            console.error(`Could not save the raw diskette image: ${error.message}`);
            process.exitCode = 1;
        }
    }
    for (const [drive, path, name] of [[0, saveHardDisk, 'savedHardDisk'], [1, saveSecondDisk, 'savedSecondHardDisk']]) {
        if (!succeeded || path === undefined) continue;
        try {
            if ((drive ? result.hardDisk.second : result.hardDisk).status & 0x88) throw new Error('hard-disk transfer is still in progress');
            writeNewFile(path, board.exportHardDiskImage(drive));
            report[name] = path;
        } catch (error) {
            console.error(`Could not save the raw hard-disk image: ${error.message}`);
            process.exitCode = 1;
        }
    }
    if (saveCheckpoint && !result.fault) {
        try {
            // The serial marker may arrive partway through an instruction.
            // Save at the next admitted boundary without changing its timing.
            for (let i = 0; i < 65536 && !board.canCheckpoint(); i++) board.stepPhase();
            const saved = board.saveCheckpoint();
            saved.consoleReplay = (restored?.consoleReplay ?? '') + serial;
            const staging = mkdtempSync(join(dirname(saveCheckpoint), '.wired-checkpoint-'));
            try {
                const state = join(staging, 'state');
                writeFileSync(state, serialize(saved));
                copyFileSync(state, saveCheckpoint, constants.COPYFILE_EXCL);
            } finally {
                rmSync(staging, {recursive: true, force: true});
            }
            report.savedCheckpoint = saveCheckpoint;
            report.checkpointPhase = saved.phases;
        } catch (error) {
            console.error(`Could not save the wired checkpoint: ${error.message}`);
            process.exitCode = 1;
        }
    }
    if (terminal) console.error(JSON.stringify(report, null, 2));
    else console.log(JSON.stringify(report, null, 2));
}

function runPOST(netBackend, cpuPackage, hold) {
    const board = createI80386DXMemoryBoard({enabled: true, netBackend, cpuPackage, hold});
    board.stepPhase({reset: true});
    if (hold) {
        for (let phase = 0; phase < 16; phase++) {
            assert.equal(board.stepPhase({holdLevel: true}), null);
            assert.equal(board.snapshot().hlda, 1);
            assert.equal(board.snapshot().cpu.retired, 0);
        }
    }
    const result = board.runPhases(512);
    if (hold) assert.equal(result.hlda, 0);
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

function runNMI(netBackend, cpuPackage) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, nmi: true, rom: createI80386DXNMIROM()
    });
    board.stepPhase({reset: true});
    assert.equal(board.runPhases(240).cpu.status, 'halted');
    board.stepPhase({nmiLevel: true});
    const result = board.runPhases(240);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.lastVector, 2);
    assert.equal(result.cpu.sp, 0x8000);
    assert.equal(result.postWrites, 1);
    console.log(JSON.stringify({netBackend, cpuPackage, ...result}, null, 2));
}

function runDMA(netBackend, cpuPackage) {
    const rom = createI80386DXBootROM();
    rom.set([0x66, 0xa1, 0x03, 0x05, 0xe6, 0x80, 0xf4], 0x100); // MOV EAX,[0503h]; OUT 80h,AL; HLT
    const board = createI80386DXMemoryBoard({enabled: true, netBackend, cpuPackage, dma: true, rom});
    board.stepPhase({reset: true});
    assert.ok(board.requestDMA({kind: 'memory-write', address: 0x503, width: 4, value: 0x89abcdef}));
    const written = board.runPhases(512);
    assert.equal(written.dma.status, 'complete');
    assert.equal(written.cpu.eax, 0x89abcdef);
    assert.equal(written.postByte, 0xef);
    assert.equal(written.hlda, 0);
    assert.ok(board.requestDMA({kind: 'memory-read', address: 0x503, width: 4}));
    const result = board.runPhases(256);
    assert.equal(result.dma.readValue, 0x89abcdef);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.hlda, 0);
    console.log(JSON.stringify({netBackend, cpuPackage, ...result}, null, 2));
}

function run8237(netBackend, cpuPackage, atDMA, mode) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, isa8237: true, atDMA, rom: createI80386DX8237ROM({cascade: atDMA, mode})
    });
    board.stepPhase({reset: true});
    assert.ok(board.stageDMA8237(Uint8Array.of(0xef, 0xcd, 0xab, 0x89)));
    const result = board.runPhases(850);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eax, 0x89abcdef);
    assert.equal(result.postByte, 0xef);
    assert.equal(result.isa8237.transferred, 4);
    assert.equal(result.isa8237.terminalCounts, 1);
    assert.equal(result.hlda, 0);
    console.log(JSON.stringify({netBackend, cpuPackage, ...result}, null, 2));
}

function runATDMA16(netBackend, cpuPackage, channel, mode) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, atDMA: true, rom: createI80386DX8237WordROM({channel, mode})
    });
    board.stepPhase({reset: true});
    assert.ok(board.stageDMA8237(Uint16Array.of(0xcdef, 0x89ab), {channel}));
    const result = board.runPhases(850);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eax, 0x89abcdef);
    assert.equal(result.postByte, 0xef);
    assert.equal(result.dmaWords[channel].transferred, 2);
    assert.equal(result.dmaWords[channel].terminalCounts, 1);
    assert.equal(result.isa8237.transferred, 0);
    assert.equal(result.hlda, 0);
    console.log(JSON.stringify({netBackend, cpuPackage, ...result}, null, 2));
}

function runATDMAWrap(netBackend, cpuPackage) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, atDMA: true, sramBytes: 0x40000, rom: createI80386DX8237WordWrapROM()
    });
    board.stepPhase({reset: true});
    assert.ok(board.stageDMA8237(Uint16Array.of(0xcdef, 0x89ab), {channel: 6}));
    const transfers = [], posts = [];
    for (let phase = 0; phase < 850; phase++) {
        const receipt = board.stepPhase();
        if (receipt?.channel === 6) transfers.push(receipt.address);
        const state = board.snapshot();
        if (receipt?.kind === 'io-write' && receipt.address === 0x80) posts.push(state.postByte);
        if (state.cpu.status === 'halted') break;
    }
    const result = board.snapshot();
    assert.deepEqual(transfers, [0x3fffe, 0x20000]);
    assert.deepEqual(posts, [0xef, 0xab]);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eax, 0x89ab);
    assert.equal(result.dmaWords[6].terminalCounts, 1);
    console.log(JSON.stringify({netBackend, cpuPackage, transfers, posts, ...result}, null, 2));
}

function runATDMAEOP(netBackend, cpuPackage) {
    const channel = 6;
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, atDMA: true,
        rom: createI80386DX8237WordROM({channel, mode: 'block', autoInit: true})
    });
    board.stepPhase({reset: true});
    assert.ok(board.stageDMA8237(Uint16Array.of(0xcdef, 0x89ab), {channel}));
    for (let phase = 0; phase < 850; phase++) {
        board.stepPhase();
        if (board.snapshot().dmaWords[channel].handshake.dack6_n === 0) break;
    }
    assert.equal(board.snapshot().dmaWords[channel].handshake.dack6_n, 0);
    board.setDMA8237EOP('secondary', true);
    assert.equal(board.stepPhase({holdReady: true}), null);
    board.setDMA8237EOP('secondary', false);
    const stopped = board.runPhases(240);
    const stoppedChannel = stopped.dmaWords[channel];
    assert.equal(stopped.cpu.status, 'halted');
    assert.equal(stopped.cpu.eax, 0xcdef);
    assert.equal(stoppedChannel.transferred, 1);
    assert.equal(stoppedChannel.externalEnds, 1);
    assert.equal(stoppedChannel.channel6.curAddr, 0x281);
    assert.equal(stoppedChannel.channel6.curCount, 1);
    assert.equal(stoppedChannel.channel6.masked, false);

    assert.ok(board.stageDMA8237(Uint16Array.of(0x1234, 0x5678), {channel}));
    const result = board.runPhases(240);
    assert.equal(result.dmaWords[channel].transferred, 3);
    assert.equal(result.dmaWords[channel].terminalCounts, 1);
    const bytes = [0x502, 0x503, 0x504, 0x505].map(address =>
        board.inspectMemory(`ram${address & 3}`).bytes[address >>> 2]);
    assert.deepEqual(bytes, [0x34, 0x12, 0x78, 0x56]);
    console.log(JSON.stringify({netBackend, cpuPackage, afterExternalEOP: stoppedChannel, bytes, ...result}, null, 2));
}

function runFloppy(netBackend, cpuPackage) {
    const media = createI80386DXFloppyDemoImage();
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, atDMA: true, floppy: true, pic: true,
        rom: createI80386DXFloppyROM({pic: true}), ...media
    });
    board.stepPhase({reset: true});
    const result = board.runPhases(10000);
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    const byte = address => banks[address & 3][address >>> 2];
    const sector = Uint8Array.from({length: 512}, (_, index) => byte(0x600 + index));
    const status = Array.from({length: 7}, (_, index) => byte(0x510 + index));
    const picPoll = byte(0x518);
    assert.deepEqual(sector, media.floppyImage);
    assert.deepEqual(status, [0, 0, 0, 1, 0, 1, 2]);
    assert.equal(picPoll, 0x86);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.isa8237.terminalCounts, 1);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eax, 0xc9a47f5a);
    assert.equal(result.postByte, 0x5a);
    console.log(JSON.stringify({netBackend, cpuPackage, status, picPoll, ...result}, null, 2));
}

function runFloppyBoot(netBackend, cpuPackage) {
    const media = createI80386DXFloppyBootImage();
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, atDMA: true, floppy: true, pic: true, interrupts: true,
        rom: createI80386DXFloppyBootROM(), ...media
    });
    board.stepPhase({reset: true});
    const result = board.runPhases(10000);
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    const byte = address => banks[address & 3][address >>> 2];
    const sector = Uint8Array.from({length: 512}, (_, index) => byte(0x7c00 + index));
    const marker = Array.from({length: 4}, (_, index) => byte(0x500 + index));
    assert.deepEqual(sector, media.floppyImage);
    assert.deepEqual(marker, [0xb7, 0x42, 0x57, 0x33]);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.cs, 0);
    assert.equal(result.cpu.eax, 0x335742b7);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.cpu.lastVector, 0x0e);
    assert.equal(result.cpu.sp, 0x8000);
    assert.equal(result.postByte, 0xb7);
    console.log(JSON.stringify({netBackend, cpuPackage, bootAddress: 0x7c00, marker, ...result}, null, 2));
}

function runFloppyStage2(netBackend, cpuPackage, int13, trackRead, seekRead) {
    const media = createI80386DXFloppyStage2Image({int13, trackRead, seekRead});
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, atDMA: true, floppy: true, pic: true, interrupts: true, com1: true,
        ...(int13 ? {floppyBIOS: true} : {rom: createI80386DXFloppyBootROM()}), ...media
    });
    board.stepPhase({reset: true});
    const result = board.runPhases(24000);
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    const byte = address => banks[address & 3][address >>> 2];
    const memory = (address, length) => Uint8Array.from({length}, (_, index) => byte(address + index));
    const marker = Array.from({length: 4}, (_, index) => byte(0x500 + index));
    const serial = Buffer.from(board.drainSerial()).toString('ascii');
    assert.deepEqual(memory(0x7c00, 512), media.floppyImage.subarray(0, 512));
    const payloadOffset = seekRead ? chsToLba(media.floppyGeometry, 1, 1, 2) * 512 : 512;
    const payload = media.floppyImage.subarray(payloadOffset);
    assert.deepEqual(memory(0x8000, payload.length), payload);
    assert.deepEqual(marker, [0xd2, 0x42, 0x57, 0x33]);
    assert.equal(result.isa8237.transferred, 512 + payload.length);
    assert.equal(result.isa8237.terminalCounts, 2);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.interruptCount, int13 ? 3 : 2);
    assert.equal(result.cpu.softwareInterruptCount ?? 0, Number(int13));
    assert.equal(result.cpu.lastVector, 0x0e);
    assert.equal(result.cpu.sp, 0x8000);
    assert.equal(result.postByte, 0xd2);
    assert.equal(serial, 'Stage 2\r\n');
    console.log(JSON.stringify({netBackend, cpuPackage, bootAddresses: [0x7c00, 0x8000], marker, serial, ...result}, null, 2));
}

function runFloppyWrite(netBackend, cpuPackage, bios) {
    const media = bios ? createI80386DXFloppyBIOSWriteImage() : createI80386DXFloppyWriteImage();
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage, atDMA: true, floppy: true, floppyWritable: true, pic: true, interrupts: true,
        ...(bios ? {floppyBIOS: true} : {rom: createI80386DXFloppyWriteROM()}), ...media
    });
    board.stepPhase({reset: true});
    const result = board.runPhases(bios ? 32000 : 24000);
    const expected = bios ? media.floppyImage.slice(512) : media.floppyImage.slice(0, 512);
    expected.set([0xd6, 0x6b, 0x34, 0x21]);
    expected.set([0xfe, 0xdc, 0xba, 0x98], 508);
    const exported = board.exportFloppyImage();
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    const readback = Uint8Array.from({length: 512}, (_, index) => {
        const address = (bios ? 0x8200 : 0x800) + index;
        return banks[address & 3][address >>> 2];
    });
    assert.deepEqual(exported.subarray(0, 512), media.floppyImage.subarray(0, 512));
    assert.deepEqual(exported.subarray(512), expected);
    assert.deepEqual(readback, expected);
    assert.ok(media.floppyImage.subarray(512).every(byte => byte === 0xe5));
    assert.equal(result.isa8237.transferred, bios ? 2048 : 1536);
    assert.equal(result.isa8237.terminalCounts, bios ? 4 : 3);
    assert.equal(result.cpu.interruptCount, bios ? 7 : 3);
    assert.equal(result.cpu.softwareInterruptCount ?? 0, bios ? 3 : 0);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0xd6);
    console.log(JSON.stringify({netBackend, cpuPackage, verifiedSector: 2, ...result}, null, 2));
}
