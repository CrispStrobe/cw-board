import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assembleRaw} from '../src/i8086-asm.js';
import {GEOMETRIES, imageSize} from '../src/upd765.js';
import {createI80386DXFloppyBIOSWriteImage, createI80386DXFloppyBootImage} from '../src/experimental/i80386dx-memory-board.js';

const cli = fileURLToPath(new URL('../scripts/run-i80386dx-memory-board.mjs', import.meta.url));

function runImage(context, change, ...flags) {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-raw-floppy-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const raw = Buffer.alloc(imageSize(GEOMETRIES['360k']));
    raw.set(createI80386DXFloppyBootImage().floppyImage);
    change(raw);
    const path = join(directory, 'boot disk.img');
    writeFileSync(path, raw);
    const processResult = spawnSync(process.execPath, [cli, '--experimental', '--pga', '--compiled', `--floppy-image=${path}`, ...flags], {encoding: 'utf8'});
    assert.ifError(processResult.error);
    let progress = [];
    if (flags.some(flag => flag.startsWith('--progress-phases=')) && processResult.stderr) {
        progress = processResult.stderr.trim().split('\n').map(line => JSON.parse(line));
    } else assert.match(processResult.stderr, /^(?:Forwarding 127\.0\.0\.1 ports? [\d-]+ to ports? [\d-]+ of the machine\.\n)*(?:Did not save the changed disks, .*\n)?$/);
    assert.deepEqual(readFileSync(path), raw);
    return {status: processResult.status, report: JSON.parse(processResult.stdout), progress, stderr: processResult.stderr};
}

test('raw floppy CLI uses the image geometry and preserves the disk file', context => {
    const {status, report} = runImage(context, () => {});
    assert.equal(status, 0);
    assert.equal(report.outcome, 'guest-halt');
    assert.equal(report.postByte, 0xb7);
    assert.deepEqual(report.floppyGeometry, GEOMETRIES['360k']);
    assert.equal(report.floppy.writeProtected, true);
    assert.equal(report.isa8237.transferred, 512);
});

test('raw floppy CLI reports the stopped CS:IP and phase budget separately', context => {
    const {status, report} = runImage(context, () => {}, '--phase-budget=5', '--timing');
    assert.equal(status, 1);
    assert.equal(report.outcome, 'phase-budget');
    assert.equal(report.phaseBudget, 5);
    assert.equal(report.timing.phasesExecuted, 5);
    assert.ok(report.timing.wallMilliseconds > 0);
    assert.ok(report.timing.hostCpuMilliseconds > 0);
    assert.equal(report.timing.phasesPerSecond, Math.round(5000 / report.timing.wallMilliseconds));
    assert.equal(report.timing.instructionsPerSecond,
        Math.round(report.cpu.retired * 1000 / report.timing.wallMilliseconds));
    assert.equal(report.fault, null);
});

test('raw floppy CLI accepts a long boot budget and stops early at a guest halt', context => {
    const {status, report} = runImage(context, () => {}, '--phase-budget=12500000', '--timing');
    assert.equal(status, 0);
    assert.equal(report.phaseBudget, 12_500_000);
    assert.equal(report.outcome, 'guest-halt');
    assert.ok(report.timing.phasesExecuted < 24_000);
});

test('raw floppy CLI rejects a budget that would put the phase count outside the safe integer range', () => {
    const result = spawnSync(process.execPath, [
        cli, '--experimental', '--floppy-image=unused.img', `--phase-budget=${Number.MAX_SAFE_INTEGER}`
    ], {encoding: 'utf8'});
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /phase-budget.*safe integer range/);
    assert.equal(result.stdout, '');
});

test('raw floppy CLI reports a breakpoint without a handler at the boot entry point', context => {
    const {status, report} = runImage(context, raw => { raw[0] = 0xcc; });
    assert.equal(status, 1);
    assert.equal(report.outcome, 'fault');
    assert.equal(report.fault.code, 'UNINITIALIZED_BOOT_VECTOR');
    assert.equal(report.cpu.cs, 0);
    assert.equal(report.cpu.eip, 0x7c00);
    assert.equal(report.isa8237.transferred, 512);
});

test('raw floppy CLI keeps BIOS teletype output when guest execution later faults', context => {
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,0e2eh
        int 10h
        db 0cch
    `, 0x7c00)));
    assert.equal(status, 1);
    assert.equal(report.outcome, 'fault');
    assert.equal(report.serial, '.');
    assert.equal(report.fault.code, 'UNINITIALIZED_BOOT_VECTOR');
    assert.equal(report.cpu.softwareInterruptCount, 1);
    assert.equal(report.cpu.eip, 0x7c05);
    assert.equal(report.isa8237.transferred, 512);
});

test('raw floppy CLI exposes the chosen conventional memory through INT 12h', context => {
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        int 12h
        cmp ax,640
        jne failed
        mov ax,632
        mov [0413h],ax
        mov ax,0200h
        mov ds,ax
        int 12h
        cmp ax,632
        jne failed
        mov al,0d6h
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `, 0x7c00)), '--ram-kib=640');
    assert.equal(status, 0);
    assert.equal(report.ramKiB, 640);
    assert.equal(report.postByte, 0xd6);
});

test('raw floppy CLI saves the picture of the color graphics adapter', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-picture-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const picture = join(directory, 'screen.ppm');
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,4
        int 10h
        mov ax,0c02h
        mov cx,1
        mov dx,0
        int 10h
        hlt
    `, 0x7c00)), '--system-services', '--cga', '--phase-budget=1000000', '--text-screen', `--save-picture=${picture}`);
    assert.equal(status, 0);
    assert.equal(report.textScreen, null);
    assert.deepEqual(report.savedPicture, {path: picture, mode: 4, width: 320, height: 200});
    const header = 'P6 320 200 255\n', bytes = readFileSync(picture);
    assert.equal(bytes.toString('latin1', 0, header.length), header);
    assert.equal(bytes.length, header.length + 320 * 200 * 3);
    assert.deepEqual([...bytes.subarray(header.length, header.length + 9)], [0, 0, 0, 0xff, 0x55, 0xff, 0, 0, 0]);
    for (const [flags, message] of [
        [['--cga'], /Use --cga with --system-services/], [['--vga'], /Use --vga without --cga/],
        [['--vga', '--cga', '--system-services'], /Use --vga without --cga/],
        [['--system-services', `--save-picture=${picture}`], /Use one --save-picture/]
    ]) {
        const refused = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', ...flags], {encoding: 'utf8'});
        assert.equal(refused.status, 1);
        assert.match(refused.stderr, message);
    }
});

test('raw floppy CLI saves what the printer got', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-print-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const path = join(directory, 'page.bin');
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        xor dx,dx
        mov ax,48h
        int 17h
        mov ax,0feh
        int 17h
        hlt
    `, 0x7c00)), '--system-services', '--phase-budget=1000000', `--save-print=${path}`);
    assert.equal(status, 0);
    assert.deepEqual(report.savedPrint, {path, bytes: 2});
    assert.deepEqual([...readFileSync(path)], [0x48, 0xfe]);
    const refused = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', `--save-print=${path}`], {encoding: 'utf8'});
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Use one --save-print/);
});

test('raw floppy CLI joins a simulated LAN', context => {
    // The low byte of the station address, read through the data port.
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov dx,280h
        mov al,22h
        out dx,al
        mov dl,8ah
        mov al,1
        out dx,al
        mov dl,88h
        mov al,10
        out dx,al
        mov dl,80h
        mov al,0ah
        out dx,al
        mov dl,90h
        in al,dx
        out 80h,al
        hlt
    `, 0x7c00)), '--phase-budget=1000000', '--network=0x280,5');
    assert.equal(status, 0);
    assert.equal(report.postByte, 1);
    assert.deepEqual([report.network.mac, report.network.running], [[2, 0, 0, 0x8b, 0x86, 1], true]);
    assert.deepEqual([report.lan.hosts, report.lan.egress.mode, report.lan.frames.sent], [[{name: 'www.lan', address: '10.0.0.2'}], 'off', 0]);
    const refused = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', '--network=3'], {encoding: 'utf8'});
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Use one --network/);
    const alone = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', '--share=.'], {encoding: 'utf8'});
    assert.equal(alone.status, 1);
    assert.match(alone.stderr, /Use one --share=folder with --network/);
    const twice = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', '--network', '--receive=.', '--receive=.'], {encoding: 'utf8'});
    assert.equal(twice.status, 1);
    assert.match(twice.stderr, /Use one --receive=folder with --network/);
    for (const options of [['--internet=web'], ['--network', '--internet'], ['--network', '--internet=off']]) {
        const refused = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', ...options], {encoding: 'utf8'});
        assert.equal(refused.status, 1);
        assert.match(refused.stderr, /Use one --internet=web or --internet=all with --network/);
    }
    for (const options of [['--forward=0:80'], ['--network', '--forward'], ['--network', '--forward=0:0']]) {
        const refused = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', ...options], {encoding: 'utf8'});
        assert.equal(refused.status, 1);
        assert.match(refused.stderr, /Use --forward=HOSTPORT:PORT or --forward=HOSTPORT:ADDRESS:PORT with --network/);
    }
    const forwarding = runImage(context, raw => raw.set([0xfa, 0xf4]), '--network', '--forward=0:80', '--forward=0:10.0.0.50:23');
    assert.equal(forwarding.status, 0);
    assert.deepEqual(forwarding.report.lan.forwards.map(({address, port, connections}) => [address, port, connections]),
        [[null, 80, 0], ['10.0.0.50', 23, 0]]);
});

test('raw floppy CLI saves the sound of an AdLib card', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-sound-'));
    context.after(() => rmSync(directory, {recursive: true, force: true}));
    const path = join(directory, 'tone.wav');
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        xor ax,ax
        mov ds,ax
        cld
        mov si,offset tone
        mov cx,10
    next:
        mov dx,388h
        lodsb
        out dx,al
        inc dx
        lodsb
        out dx,al
        loop next
        mov cx,0ffffh
    hold:
        loop hold
        cli
        hlt
    tone:
        db 20h, 1, 40h, 10h, 60h, 0f0h, 80h, 77h, 0a0h, 98h, 23h, 1, 43h, 0, 63h, 0f0h, 83h, 77h, 0b0h, 31h
    `, 0x7c00)), '--phase-budget=3000000', `--save-sound=${path}`);
    assert.equal(status, 0);
    assert.equal(report.adlib.keys, 1);
    const wave = readFileSync(path);
    assert.deepEqual([wave.toString('latin1', 0, 4), wave.readUInt32LE(24), wave.length - 44], ['RIFF', 49716, wave.readUInt32LE(40)]);
    assert.equal((wave.length - 44) / 2, Math.floor(report.phases / 192));
    assert.equal(wave.readInt16LE(44), 0);
    // One voice at its full level is an eighth of the scale.
    assert.ok(new Int16Array(wave.buffer.slice(wave.byteOffset + 44, wave.byteOffset + wave.length)).slice(-1000).some(sample => sample > 4000));
    const refused = spawnSync(process.execPath, [cli, '--experimental', '--floppy-image=boot.img', '--save-sound'], {encoding: 'utf8'});
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Use one --save-sound/);
});

test('raw floppy CLI adds the DAC of a Sound Blaster to the saved sound', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-sound-'));
    context.after(() => rmSync(directory, {recursive: true, force: true}));
    const path = join(directory, 'level.wav');
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov dx,22ch
        mov al,0d1h
        out dx,al
        mov al,10h
        out dx,al
        mov al,0c0h
        out dx,al
        mov cx,2000
    hold:
        loop hold
        cli
        hlt
    `, 0x7c00)), '--phase-budget=3000000', '--sound-blaster', `--save-sound=${path}`);
    assert.equal(status, 0);
    assert.deepEqual([report.soundBlaster.speaker, report.soundBlaster.level], [true, 0xc0]);
    const wave = readFileSync(path);
    assert.deepEqual([wave.readInt16LE(44), wave.readInt16LE(wave.length - 2)], [0, Math.round(0.25 * 32767)]);
    const refused = spawnSync(process.execPath, [cli, '--experimental', '--sound-blaster'], {encoding: 'utf8'});
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Use --sound-blaster with/);
});

test('raw floppy CLI saves the picture of a VGA mode', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-picture-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const picture = join(directory, 'screen.ppm');
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,13h
        int 10h
        mov ax,0c2ch
        mov cx,1
        mov dx,0
        int 10h
        hlt
    `, 0x7c00)), '--system-services', '--vga', '--phase-budget=3000000', `--save-picture=${picture}`);
    assert.equal(status, 0);
    assert.deepEqual(report.savedPicture, {path: picture, mode: 0x13, width: 320, height: 200});
    const header = 'P6 320 200 255\n', bytes = readFileSync(picture);
    assert.equal(bytes.length, header.length + 320 * 200 * 3);
    assert.deepEqual([...bytes.subarray(header.length, header.length + 9)], [0, 0, 0, 0xff, 0xff, 0, 0, 0, 0]);
});

test('raw floppy CLI adds the INT 15h services on request', context => {
    const probe = raw => raw.set(assembleRaw(`
        mov ax,8600h
        xor cx,cx
        mov dx,100
        int 15h
        jc failed
        mov ax,8800h
        int 15h
        jc failed
        in al,64h
        test al,3
        jnz failed
        mov al,5ah
        jmp report
    failed:
        mov al,0ffh
    report:
        out 80h,al
        hlt
    `, 0x7c00));
    const extended = runImage(context, probe, '--system-services', '--text-screen');
    assert.equal(extended.report.outcome, 'guest-halt');
    assert.deepEqual(extended.report.textScreen, Array(25).fill(''));
    assert.equal(extended.report.postByte, 0x5a);
    for (const [option, kib] of [['--extended-memory', 2048], ['--extended-memory=4096', 4096], ['--extended-memory=8192', 8192]]) {
        const large = runImage(context, raw => raw.set(assembleRaw(`
            mov ah,88h
            int 15h
            mov al,ah
            out 80h,al
            hlt
        `, 0x7c00)), '--system-services', option);
        assert.equal(large.report.outcome, 'guest-halt');
        assert.equal(large.report.postByte, kib >>> 8);
    }
    const refused = spawnSync(process.execPath, [cli, '--experimental', '--pga', '--compiled',
        '--floppy-image=boot.img', '--extended-memory=3000'], {encoding: 'utf8'});
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Use one --extended-memory/);
    const open = runImage(context, raw => raw.set(assembleRaw(`
        mov dx,5658h
        out dx,al
        in al,dx
        out 80h,al
        hlt
    `, 0x7c00)), '--open-bus');
    assert.equal(open.report.outcome, 'guest-halt');
    assert.equal(open.report.postByte, 0xff);
    const stock = runImage(context, probe);
    assert.equal(stock.status, 1);
    assert.equal(stock.report.fault.code, 'UNINITIALIZED_BOOT_VECTOR');
    assert.equal('textScreen' in stock.report, false);
});

test('raw floppy CLI prints the kernel-style teletype marker and restores BX and flags', context => {
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov sp,0705h
        mov bx,0a5b6h
        stc
        push bx
        pushf
        mov ax,0e31h
        mov bx,0f0h
        int 10h
        xor ax,ax
        popf
        pop bx
        jnc failed
        mov ax,bx
        cmp ax,0a5b6h
        jne failed
        mov al,0d7h
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `, 0x7c00)));
    assert.equal(status, 0);
    assert.equal(report.serial, '1');
    assert.equal(report.postByte, 0xd7);
    assert.equal(report.cpu.sp, 0x0705);
    assert.equal(report.cpu.softwareInterruptCount, 1);
});

test('raw floppy CLI waits for a guest marker and sends each key without UART overrun', context => {
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,0100h
        int 16h
        jnz failed
        mov ax,0e3dh
        int 10h
        mov ax,0e3eh
        int 10h
        xor ax,ax
        int 16h
        cmp al,'A'
        jne failed
        xor ax,ax
        int 16h
        cmp al,'B'
        jne failed
        xor ax,ax
        int 16h
        cmp al,13
        jne failed
        mov al,5ah
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `, 0x7c00)), '--serial-after==>', '--serial-input=AB\r');
    assert.equal(status, 0);
    assert.equal(report.outcome, 'guest-halt');
    assert.equal(report.serial, '=>');
    assert.equal(report.serialInputBytes, 3);
    assert.equal(report.postByte, 0x5a);
});

test('raw floppy CLI reports zero input bytes when the guest halts before the marker', context => {
    const {status, report} = runImage(context, () => {}, '--serial-after=Ready?', '--serial-input=1');
    assert.equal(status, 0);
    assert.equal(report.serial, '');
    assert.equal(report.serialInputBytes, 0);
    assert.equal(report.postByte, 0xb7);
});

test('raw floppy CLI waits for a new occurrence of each prompt before replying', context => {
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,0e21h
        int 10h
        mov ax,0e3eh
        int 10h
        xor ax,ax
        int 16h
        cmp al,'A'
        jne failed

        mov cx,180
    delay_prompt:
        loop delay_prompt
        mov ax,0100h
        int 16h
        jnz failed
        mov ax,0e3eh
        int 10h
        xor ax,ax
        int 16h
        cmp al,'B'
        jne failed
        xor ax,ax
        int 16h
        cmp al,13
        jne failed

        mov ax,0e21h
        int 10h
        xor ax,ax
        int 16h
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `, 0x7c00)), '--serial-after=>', '--serial-input=A', '--serial-after=>', '--serial-input=B\r',
    '--serial-until=!', '--timing');
    assert.equal(status, 0);
    assert.equal(report.outcome, 'serial-marker');
    assert.equal(report.serial, '!>>!');
    assert.equal(report.serialInputBytes, 3);
    assert.equal(report.serialMarkerReached, true);
    assert.ok(report.timing.phasesExecuted < report.phaseBudget);
    assert.notEqual(report.postByte, 0xff);
});

test('raw floppy CLI matches a serial stop marker across batches without sending input', context => {
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,0e4fh
        int 10h
        mov cx,180
    delay_marker:
        loop delay_marker
        mov ax,0e4bh
        int 10h
        xor ax,ax
        int 16h
    `, 0x7c00)), '--serial-until=OK');
    assert.equal(status, 0);
    assert.equal(report.outcome, 'serial-marker');
    assert.equal(report.serial, 'OK');
    assert.equal(report.serialMarkerReached, true);
    assert.equal(report.serialInputBytes, undefined);
});

test('raw floppy CLI fails a serial assertion when the guest halts before the marker', context => {
    const {status, report} = runImage(context, () => {}, '--serial-until=Ready?');
    assert.equal(status, 1);
    assert.equal(report.outcome, 'guest-halt');
    assert.equal(report.serialMarkerReached, false);
    assert.equal(report.postByte, 0xb7);
});

test('raw floppy CLI requires a marker for every reply in a sequence', () => {
    const result = spawnSync(process.execPath, [
        cli, '--experimental', '--floppy-image=unused.img',
        '--serial-after=First?', '--serial-input=A', '--serial-input=B'
    ], {encoding: 'utf8'});
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Pair each input with a --serial-after=marker/);
    assert.equal(result.stdout, '');
});

test('raw floppy CLI saves guest writes to a separate image', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-floppy-export-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const path = join(directory, 'saved disk.img');
    const {floppyImage} = createI80386DXFloppyBIOSWriteImage();
    const raw = Buffer.alloc(imageSize(GEOMETRIES['360k']));
    raw.set(floppyImage);
    const {status, report} = runImage(context, disk => disk.set(raw), '--phase-budget=32000', `--save-floppy=${path}`);

    assert.equal(status, 0);
    assert.equal(report.outcome, 'guest-halt');
    assert.equal(report.savedFloppy, path);
    assert.equal(report.floppy.writeProtected, false);
    assert.equal(report.postByte, 0xd6);
    const expected = Buffer.from(raw);
    expected.set([0xd6, 0x6b, 0x34, 0x21], 512);
    expected.set([0xfe, 0xdc, 0xba, 0x98], 1020);
    assert.deepEqual(readFileSync(path), expected);
    assert.deepEqual(readdirSync(directory), ['saved disk.img']);
});

test('raw floppy CLI does not publish an image after an exhausted phase budget', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-floppy-export-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const path = join(directory, 'saved.img');
    const {status, report, stderr} = runImage(context, () => {}, '--phase-budget=5', `--save-floppy=${path}`);
    assert.equal(status, 1);
    assert.equal(report.outcome, 'phase-budget');
    assert.equal(report.savedFloppy, undefined);
    assert.equal(existsSync(path), false);
    assert.equal(stderr, 'Did not save the changed disks, because the run ended with phase-budget. With --save-checkpoint a later run can go on from there.\n');
});

test('raw floppy CLI refuses to replace the input image even when it is also the save path', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-floppy-export-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const path = join(directory, 'boot.img');
    const {floppyImage} = createI80386DXFloppyBootImage();
    const raw = Buffer.alloc(imageSize(GEOMETRIES['360k']));
    raw.set(floppyImage);
    writeFileSync(path, raw);
    const result = spawnSync(process.execPath, [
        cli, '--experimental', '--compiled', `--floppy-image=${path}`, `--save-floppy=${path}`
    ], {encoding: 'utf8'});

    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Could not save the raw diskette image: EEXIST/);
    assert.equal(JSON.parse(result.stdout).savedFloppy, undefined);
    assert.deepEqual(readFileSync(path), raw);
    assert.deepEqual(readdirSync(directory), ['boot.img']);
});

test('raw floppy CLI can save an image at a requested serial marker while the guest is running', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-floppy-export-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const path = join(directory, 'saved.img');
    const boot = assembleRaw(`
        mov ax,0e4bh
        int 10h
        xor ax,ax
        int 16h
    `, 0x7c00);
    const {status, report} = runImage(context, disk => disk.set(boot), '--serial-until=K', `--save-floppy=${path}`);

    assert.equal(status, 0);
    assert.equal(report.outcome, 'serial-marker');
    assert.equal(report.savedFloppy, path);
    assert.equal(report.cpu.status, 'running');
    const saved = readFileSync(path);
    assert.equal(saved.length, imageSize(GEOMETRIES['360k']));
    assert.deepEqual(saved.subarray(0, boot.length), Buffer.from(boot));
});

test('raw floppy CLI reports progress at phase boundaries without breaking scripted serial input', context => {
    const {status, report, progress} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,0e4bh
        int 10h
        xor ax,ax
        int 16h
        cmp al,'A'
        jne failed
        mov ax,0e58h
        int 10h
        xor ax,ax
        int 16h
    failed:
        hlt
    `, 0x7c00)), '--serial-after=K', '--serial-input=A', '--phase-budget=8000', '--progress-phases=2000', '--timing');

    assert.equal(status, 1);
    assert.equal(report.outcome, 'phase-budget');
    assert.equal(report.serial, 'KX');
    assert.equal(report.serialInputBytes, 1);
    assert.deepEqual(progress.map(record => record.phases), [2000, 4000, 6000, 8000]);
    assert.ok(progress.every(record => record.event === 'floppy-progress'));
    assert.ok(progress.every((record, index) => !index || record.dmaBytes >= progress[index - 1].dmaBytes));
    assert.equal(progress.at(-1).dmaBytes, 512);
    assert.equal(progress.map(record => record.serial).join(''), 'KX');
    assert.equal(progress.at(-1).cs, report.cpu.cs);
    assert.equal(progress.at(-1).eip, report.cpu.eip);
    assert.equal(progress.at(-1).retired, report.cpu.retired);
    for (const [index, record] of progress.entries()) {
        const {timing} = record;
        assert.equal(timing.phasesExecuted, record.phases);
        assert.equal(timing.phasesPerSecond, Math.round(record.phases * 1000 / timing.wallMilliseconds));
        assert.equal(timing.instructionsPerSecond, Math.round(record.retired * 1000 / timing.wallMilliseconds));
        assert.ok(timing.wallMilliseconds >= (progress[index - 1]?.timing.wallMilliseconds ?? 0));
        assert.ok(timing.hostCpuMilliseconds >= (progress[index - 1]?.timing.hostCpuMilliseconds ?? 0));
    }
    assert.ok(report.timing.wallMilliseconds >= progress.at(-1).timing.wallMilliseconds);
});

test('raw floppy CLI rejects a progress interval of zero before opening the image', () => {
    const result = spawnSync(process.execPath, [
        cli, '--experimental', '--floppy-image=unused.img', '--progress-phases=0'
    ], {encoding: 'utf8'});
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Use one positive --progress-phases with --floppy-image/);
    assert.equal(result.stdout, '');
});

const formattedPromptBoot = assembleRaw(`
    mov bx,0007h
    mov cx,1
    mov ax,095bh
    int 10h
    mov ax,0959h
    int 10h
    mov ax,092ch
    int 10h
    mov ax,094eh
    int 10h
    mov ax,095dh
    int 10h
    mov ax,093fh
    int 10h
    xor ax,ax
    int 16h
    cmp al,'N'
    jne failed
    mov ax,094fh
    int 10h
    mov ax,094bh
    int 10h
    xor ax,ax
    int 16h
failed:
    hlt
`, 0x7c00);

test('raw floppy CLI matches painted prompt and stop markers through split ANSI commands', context => {
    const {status, report, progress} = runImage(context, raw => raw.set(formattedPromptBoot),
        '--serial-after=[Y,N]?', '--serial-input=N', '--serial-until=OK',
        '--serial-match=plain', '--phase-budget=64000', '--progress-phases=257');

    assert.equal(status, 0, JSON.stringify({
        outcome: report.outcome, cpu: report.cpu, sent: report.serialInputBytes, serial: report.serial
    }));
    assert.equal(report.outcome, 'serial-marker');
    assert.equal(report.serialInputBytes, 1);
    assert.equal(report.serialMarkerReached, true);
    assert.match(report.serial, /\x1b\[0;37;40m/);
    assert.equal(report.serial.includes('[Y,N]?'), false);
    assert.equal(report.serial.includes('OK'), false);
    assert.ok(progress.some(({serial}) => /\x1b(?:\[[0-9;?]*)?$/.test(serial)));
});

test('raw floppy CLI preserves literal marker matching by default for a painted prompt', context => {
    const {status, report} = runImage(context, raw => raw.set(formattedPromptBoot),
        '--serial-after=[Y,N]?', '--serial-input=N', '--serial-until=OK');

    assert.equal(status, 1);
    assert.equal(report.outcome, 'phase-budget');
    assert.equal(report.serialInputBytes, 0);
    assert.equal(report.serialMarkerReached, false);
    assert.match(report.serial, /\x1b\[0;37;40m\?/);
});

test('raw floppy CLI matches UTF-8 markers from styled CP437 cells', context => {
    const boot = assembleRaw(`
        mov bx,7
        mov cx,1
        mov ax,0982h
        int 10h
        mov ax,091bh
        int 10h
        xor ax,ax
        int 16h
        cmp al,'N'
        jne done
        mov ax,0e7fh
        int 10h
    done:
        hlt
    `, 0x7c00);
    const {status, report} = runImage(context, raw => raw.set(boot),
        '--serial-after=é←', '--serial-input=N', '--serial-until=⌂', '--serial-match=plain');

    assert.equal(status, 0);
    assert.equal(report.outcome, 'serial-marker');
    assert.equal(report.serialInputBytes, 1);
    const output = Buffer.from(report.serial, 'latin1').toString('utf8');
    assert.match(output, /é\x1b8\x1b7\x1b\[0;37;40m←\x1b8⌂/);
});

test('raw floppy CLI matches a Unicode prompt written by BIOS string output', context => {
    const boot = assembleRaw(`
        xor ax,ax
        mov es,ax
        mov bp,offset prompt
        mov ax,1302h
        xor bx,bx
        mov cx,2
        xor dx,dx
        int 10h
        xor ax,ax
        int 16h
        cmp al,'Y'
        jne done
        mov ax,0e7fh
        int 10h
    done:
        hlt
    prompt:
        db 82h,1eh,1bh,2fh
    `, 0x7c00);
    const {status, report} = runImage(context, raw => raw.set(boot),
        '--serial-after=é←', '--serial-input=Y', '--serial-until=⌂', '--serial-match=plain');

    assert.equal(status, 0);
    assert.equal(report.outcome, 'serial-marker');
    assert.equal(report.serialInputBytes, 1);
    const output = Buffer.from(report.serial, 'latin1').toString('utf8');
    assert.match(output, /é\x1b\[0;97;42m←\x1b8⌂/);
});

test('raw floppy CLI saves a serial boundary and resumes the same wired state', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-checkpoint-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const path = join(directory, 'boot.img');
    const checkpoint = join(directory, 'boot.chk');
    const raw = Buffer.alloc(imageSize(GEOMETRIES['360k']));
    raw.set(createI80386DXFloppyBootImage().floppyImage);
    raw.set(assembleRaw(`
        mov ax,0e3eh
        int 10h
        mov al,0b7h
        out 80h,al
        hlt
    `, 0x7c00));
    writeFileSync(path, raw);
    const run = (...args) => spawnSync(process.execPath, [
        cli, '--experimental', '--pga', '--compiled', `--floppy-image=${path}`, ...args
    ], {encoding: 'utf8'});
    const saved = run('--serial-until=>', `--save-checkpoint=${checkpoint}`);
    assert.ifError(saved.error);
    assert.equal(saved.status, 0, saved.stderr);
    const boundary = JSON.parse(saved.stdout);
    assert.equal(boundary.outcome, 'serial-marker');
    assert.equal(boundary.serial, '>');
    assert.ok(boundary.checkpointPhase >= boundary.phases);
    const resume = run(`--resume-checkpoint=${checkpoint}`, '--timing');
    assert.ifError(resume.error);
    assert.equal(resume.status, 0, resume.stderr);
    const result = JSON.parse(resume.stdout);
    assert.equal(result.resumedFromPhase, boundary.checkpointPhase);
    assert.equal(result.outcome, 'guest-halt');
    assert.equal(result.postByte, 0xb7);
    assert.equal(result.serial, '');
    assert.equal(result.timing.phasesExecuted, result.phases - result.resumedFromPhase);

    const terminal = run(`--resume-checkpoint=${checkpoint}`, '--terminal', '--phase-budget=1024');
    assert.ifError(terminal.error);
    assert.equal(terminal.status, 0, terminal.stderr);
    assert.equal(terminal.stdout, '>');
    assert.equal(JSON.parse(terminal.stderr).resumedFromPhase, boundary.checkpointPhase);
    assert.deepEqual(readFileSync(path), raw);
});

test('raw floppy CLI attaches, saves and boots a hard-disk image', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-hard-disk-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const source = join(directory, 'disk.img'), saved = join(directory, 'saved.img');
    const disk = Buffer.alloc(4 * 2 * 9 * 512);
    disk.set(assembleRaw(`
        mov al,dl
        out 80h,al
        cli
        hlt
    `, 0x7c00));
    disk.set([0x55, 0xaa], 510);
    writeFileSync(source, disk);
    const attach = (path, ...more) => ['--at-pic', '--system-services', `--hard-disk=${path}`,
        '--hard-disk-chs=4,2,9', '--phase-budget=20000000', ...more];
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        mov ax,301h
        mov bx,7c00h
        mov cx,309h
        mov dx,180h
        int 13h
        mov al,ah
        out 80h,al
        cli
        hlt
    `, 0x7c00)), ...attach(source, `--save-hard-disk=${saved}`));
    assert.equal(status, 0);
    assert.equal(report.postByte, 0);
    assert.equal(report.savedHardDisk, saved);
    assert.deepEqual(readFileSync(source), disk);
    const written = readFileSync(saved);
    assert.equal(written.readUInt16LE(disk.length - 2), 0xaa55);
    assert.deepEqual(written.subarray(0, -512), disk.subarray(0, -512));

    const booted = runImage(context, () => {}, ...attach(saved, '--boot-hard-disk'));
    assert.equal(booted.status, 0);
    assert.equal(booted.report.postByte, 0x80);

    // The boot sector of the saved disk goes to a second, smaller disk.
    const second = join(directory, 'second.img'), savedSecond = join(directory, 'saved-second.img');
    writeFileSync(second, Buffer.alloc(3 * 2 * 9 * 512, 0x5a));
    const copied = runImage(context, image => image.set(assembleRaw(`
        xor ax,ax
        mov es,ax
        mov ax,201h
        mov bx,8000h
        mov cx,309h
        mov dx,180h
        int 13h
        mov ax,301h
        mov cx,209h
        mov dx,181h
        int 13h
        mov al,ah
        out 80h,al
        cli
        hlt
    `, 0x7c00)), ...attach(saved, `--second-hard-disk=${second}`, '--second-hard-disk-chs=3,2,9', `--save-second-hard-disk=${savedSecond}`));
    assert.equal(copied.status, 0);
    assert.equal(copied.report.postByte, 0);
    assert.equal(copied.report.savedSecondHardDisk, savedSecond);
    const expected = readFileSync(second);
    written.copy(expected, expected.length - 512, written.length - 512);
    assert.deepEqual(readFileSync(savedSecond), expected);

    const refuse = (message, ...flags) => {
        const result = spawnSync(process.execPath, [cli, '--experimental', '--pga', '--compiled', ...flags], {encoding: 'utf8'});
        assert.equal(result.status, 1);
        assert.match(result.stderr, message);
    };
    refuse(/Use one --second-hard-disk=path/, '--floppy-image=boot.img', `--second-hard-disk=${second}`);
    refuse(/Use one --hard-disk=path/, '--floppy-image=boot.img', `--hard-disk=${source}`);
    refuse(/with --hard-disk\./, '--floppy-image=boot.img', '--boot-hard-disk');
    const floppy = join(directory, 'boot.img');
    writeFileSync(floppy, Buffer.alloc(imageSize(GEOMETRIES['360k'])));
    refuse(/add --hard-disk-chs/, `--floppy-image=${floppy}`, '--at-pic', '--system-services', `--hard-disk=${source}`);
    refuse(/does not match/, `--floppy-image=${floppy}`, '--at-pic', '--system-services', `--hard-disk=${source}`, '--hard-disk-chs=4,2,8');
});

test('raw floppy CLI runs the refresh toggle of port B', context => {
    const {status, report} = runImage(context, image => image.set(assembleRaw(`
        mov cx,40
    again:
        in al,61h
        and al,10h
        cmp al,ah
        je again
        mov ah,al
        loop again
        mov al,cl
        out 80h,al
        cli
        hlt
    `, 0x7c00)), '--speaker', '--refresh-timer');
    assert.equal(status, 0);
    assert.equal(report.postByte, 0);

    const result = spawnSync(process.execPath, [cli, '--experimental', '--pga', '--compiled', '--floppy-image=boot.img', '--refresh-timer'],
        {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Use --refresh-timer with --speaker/);
});

test('raw floppy CLI changes diskettes on byte 1Ch of the input', context => {
    const directory = mkdtempSync(join(tmpdir(), 'wired-386dx-next-floppy-'));
    context.after(() => rmSync(directory, {force: true, recursive: true}));
    const next = join(directory, 'next.img');
    const image = Buffer.alloc(imageSize(GEOMETRIES['360k']));
    image[512] = 0x42;
    writeFileSync(next, image);
    // Each key reads the first byte of sector 2, which only the second diskette has set.
    const program = raw => raw.set(assembleRaw(`
        mov ax,0e3fh
        int 10h
        mov bp,3
    again:
        mov ah,0
        int 16h
        mov di,3
    retry:                          ; The first read after a change reports it
        mov ax,201h
        mov bx,8000h
        mov cx,2
        mov dx,0
        int 13h
        jnc loaded
        dec di
        jnz retry
        mov byte ptr [8000h],'!'
    loaded:
        mov al,[8000h]
        cmp al,0
        jne print
        mov al,'0'
    print:
        mov ah,0eh
        int 10h
        dec bp
        jnz again
        cli
        hlt
    `, 0x7c00));
    const {status, report} = runImage(context, program, `--next-floppy=${next}`, '--phase-budget=60000000',
        '--serial-after=?', '--serial-input=a', '--serial-after=0', '--serial-input=\x1cb', '--serial-after=B', '--serial-input=\x1cc');
    assert.equal(status, 0);
    assert.equal(report.serial, '?0B0');

    const refuse = (message, ...flags) => {
        const result = spawnSync(process.execPath, [cli, '--experimental', '--pga', '--compiled', ...flags], {encoding: 'utf8'});
        assert.equal(result.status, 1);
        assert.match(result.stderr, message);
    };
    refuse(/--terminal or --serial-input/, `--floppy-image=${next}`, `--next-floppy=${next}`);
    const short = join(directory, 'short.img');
    writeFileSync(short, image.subarray(0, 512));
    refuse(/size differs/, `--floppy-image=${next}`, `--next-floppy=${short}`, '--serial-input=x');
});

test('raw floppy CLI sends terminal input through the keyboard', context => {
    const {status, report} = runImage(context, raw => raw.set(assembleRaw(`
        sti
        mov ax,0e3eh
        int 10h
        xor ax,ax
        int 16h
        cmp ax,1e41h
        jne failed
        xor ax,ax
        int 16h
        cmp ax,2100h
        jne failed
        ; Alt is still down when the program takes the key.
        mov ah,2
        int 16h
        cmp al,8
        jne failed
        xor ax,ax
        int 16h
        cmp ax,4800h
        jne failed
        mov al,5ah
        out 80h,al
        cli
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        cli
        hlt
    `, 0x7c00)), '--system-services', '--keyboard', '--serial-after=>', '--serial-input=A\x1bf\x1b[A', '--phase-budget=4000000');
    assert.equal(status, 0);
    assert.equal(report.postByte, 0x5a);
    const result = spawnSync(process.execPath, [cli, '--experimental', '--pga', '--compiled', '--floppy-image=boot.img', '--keyboard'],
        {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Use --keyboard with --system-services/);
});
