import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {RTC_PHASES_PER_SECOND} from '../src/experimental/i80386dx-rtc.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const START = Date.UTC(2026, 11, 24, 23, 59, 58) / 1000;
const OPTIONS = {
    cpuPackage: 'pga132', floppy: true, floppyBIOS: true, atDMA: true, pic: true, interrupts: true, atPIC: true, rtc: true
};

function imageOf(program) {
    const image = new Uint8Array(512);
    image.set(assembleRaw(`
        xor ax,ax
        mov ds,ax
        mov ss,ax
        mov sp,7000h
        ${program}`, 0x7c00, {longJumps: true}));
    image.set([0x55, 0xaa], 0x1fe);
    return image;
}

const media = program => ({
    rtcSeconds: START, floppyImage: imageOf(program),
    floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512}
});

function boot(netBackend, program, options) {
    const board = createI80386DXMemoryBoard({enabled: true, netBackend, ...OPTIONS, ...media(program), ...options});
    if (!options?.checkpoint) board.stepPhase({reset: true});
    return board;
}

const ended = ({postByte}) => postByte === 0xa5 || postByte === 0xff;

function run(board, budget = 64, limit = 120000) {
    let state = board.snapshot();
    const end = state.phases + limit;
    // The bootstrap also halts, while it waits for the diskette.
    while (!ended(state) || state.cpu.status !== 'halted') {
        assert.ok(state.phases < end, `the program did not end, POST ${state.postByte}`);
        state = board.runPhases(budget);
    }
    return state;
}

const hook = (vector, label) => `
    mov ax,offset ${label}
    mov [${vector * 4}],ax
    mov word ptr [${vector * 4 + 2}],0`;
const setClock = (register, value) => `
    mov al,${register}
    out 70h,al
    mov al,${value}
    out 71h,al`;
const unmask = irq => `
    in al,0a1h
    and al,${0xff & ~(1 << (irq - 8))}
    out 0a1h,al`;
const ending = `
    mov al,0a5h
    out 80h,al
    hlt
failed:
    mov al,0ffh
    out 80h,al
    hlt`;

// Three periodic clock interrupts. Each handler checks both in-service registers.
const PERIODIC = `
    ${hook(0x70, 'tick')}
    mov bx,0
    ${unmask(8)}
    ${setClock(0x0a, 0x23)}
    ${setClock(0x0b, 0x42)}
    sti
wait_ticks:
    cmp bx,3
    jb wait_ticks
    cli
    ${ending}
tick:
    inc bx
    mov al,0ch
    out 70h,al
    in al,71h
    cmp al,0c0h
    jne failed
    mov al,0bh
    out 0a0h,al
    out 20h,al
    in al,0a0h
    cmp al,1
    jne failed
    in al,20h
    cmp al,4
    jne failed
    mov al,20h
    out 0a0h,al
    out 20h,al
    iret`;

// The UART asks through another input of the secondary PIC.
const uartOn = irq => ({
    com1: true,
    editWires: wires => wires.map(link => link.from === 'com1' && link.fromTerminal === 'irq' ?
        {from: 'inputs', fromTerminal: 'gnd', to: 'pic', toTerminal: 'ir4'} :
        link.to === 'pic_secondary' && link.toTerminal === `ir${irq - 8}` ?
            {...link, from: 'com1', fromTerminal: 'irq'} : link)
});
const askThroughUART = `
    mov dx,3fch
    mov al,8
    out dx,al
    mov dx,3f9h
    mov al,2
    out dx,al`;

// The handler of IRQ12 waits a while for IRQ8, which has a higher priority.
const nested = (icw4, ticks) => `
    cli
    ${[[0x20, 0x11], [0x21, 0x08], [0x21, 0x04], [0x21, icw4], [0x21, 0xbb]].map(([port, value]) => `
        mov al,${value}
        out ${port},al`).join('')}
    ${hook(0x70, 'tick')}
    ${hook(0x74, 'uart')}
    mov bx,0
    ${unmask(8)}
    ${unmask(12)}
    ${askThroughUART}
    sti
wait_uart:
    cmp bh,1
    jne wait_uart
    cli
    cmp bl,1                 ; Without nesting the clock follows the UART.
    jne failed
    cmp ah,${ticks}
    jne failed
    ${ending}
uart:
    mov dx,3fah
    in al,dx
    ${setClock(0x0a, 0x23)}
    ${setClock(0x0b, 0x42)}
    mov cx,400
    sti
wait_tick:
    cmp bl,1
    loopne wait_tick
    cli
    mov ah,bl
    mov bh,1
    jmp end_interrupt
tick:
    inc bl
    ${setClock(0x0b, 0x02)}
    mov al,0ch
    out 70h,al
    in al,71h
end_interrupt:
    mov al,20h
    out 0a0h,al
    mov al,0bh
    out 0a0h,al
    in al,0a0h
    cmp al,0
    jne leave
    mov al,20h
    out 20h,al
leave:
    iret`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: only special full nesting lets IRQ8 interrupt the handler of IRQ12`, () => {
        for (const [icw4, ticks] of [[0x11, 1], [0x01, 0], [0x1d, 1], [0x0d, 0]]) {
            const state = run(boot(backend, nested(icw4, ticks), uartOn(12)));
            assert.equal(state.postByte, 0xa5, `ICW4 ${icw4}`);
            assert.deepEqual([state.picSecondary.isr, state.pic.isr], [0, 0]);
        }
    });

    test(`${backend}: IRQ8 arrives through both PICs as INT 70h`, () => {
        const state = run(boot(backend, PERIODIC));
        assert.equal(state.postByte, 0xa5);
        assert.deepEqual([state.picSecondary.isr, state.picSecondary.mask, state.pic.isr, state.pic.mask], [0, 0xfe, 0, 0xbb]);
    });

    test(`${backend}: IRQ9 reaches the handler of INT 0Ah`, () => {
        const state = run(boot(backend, `
            ${hook(0x0a, 'old_irq2')}
            ${unmask(9)}
            ${askThroughUART}
            sti
        wait_irq:
            jmp wait_irq
        old_irq2:
            mov dx,3fah
            in al,dx
            cmp al,2
            jne failed
            mov al,20h
            out 20h,al
            ${ending}`, uartOn(9)));
        assert.equal(state.postByte, 0xa5);
        assert.deepEqual([state.picSecondary.isr, state.pic.isr], [0, 0]);
    });

    test(`${backend}: the secondary PIC serves its pending requests by priority`, () => {
        // Both ask while interrupts are off; IRQ8 comes before IRQ13 and the second one makes a new edge.
        const state = run(boot(backend, `
            ${hook(0x70, 'clock')}
            ${hook(0x75, 'serial')}
            mov bx,0
            ${unmask(8)}
            ${unmask(13)}
            ${askThroughUART}
            ${setClock(0x0a, 0x23)}
            ${setClock(0x0b, 0x42)}
            mov al,0ah
            out 0a0h,al
        wait_both:
            in al,0a0h
            cmp al,21h
            jne wait_both
            sti
        wait_irqs:
            cmp bx,2
            jb wait_irqs
            cli
            ${ending}
        clock:
            cmp bx,0
            jne failed
            jmp served
        serial:
            cmp bx,1
            jne failed
        served:
            inc bx
            mov al,20h
            out 0a0h,al
            out 20h,al
            iret`, uartOn(13)));
        assert.equal(state.postByte, 0xa5);
    });

    test(`${backend}: the vector follows the cascade wires`, () => {
        const swap = {cas0: 'cas1', cas1: 'cas0'};
        assert.throws(() => run(boot(backend, PERIODIC, {editWires: wires => wires.map(link =>
            link.to === 'pic_secondary' && swap[link.toTerminal] ? {...link, toTerminal: swap[link.toTerminal]} : link)})),
        /FLOATING/);
        assert.throws(() => run(boot(backend, PERIODIC, {editWires: wires => wires.filter(link =>
            link.to !== 'pic_secondary' || link.toTerminal !== 'cas1')})), /FLOATING/);
        // Without its request wire the secondary PIC stays unheard.
        assert.throws(() => run(boot(backend, PERIODIC, {editWires: wires => wires.map(link =>
            link.from === 'pic_secondary' && link.fromTerminal === 'int' ?
                {...link, from: 'inputs', fromTerminal: 'gnd'} : link)})), /did not end/);
    });
}

test('the result does not depend on the solver or the batch length', () => {
    const states = [['reference', 5000], ['compiled', 1], ['compiled', 7], ['compiled', 64], ['compiled', 5000]]
        .map(([backend, budget]) => run(boot(backend, PERIODIC), budget));
    for (const state of states) assert.deepEqual(state, states[0]);
});

test('a checkpoint carries the secondary PIC', () => {
    const expected = run(boot('compiled', PERIODIC));
    const first = boot('compiled', PERIODIC);
    let saved = 0, inService = 0;
    for (let state = first.snapshot(); !ended(state); state = first.runPhases(331)) {
        if (state.picSecondary.mask !== 0xfe) continue;
        while (!first.canCheckpoint()) first.stepPhase();
        saved++;
        inService += first.snapshot().picSecondary.isr;
        assert.deepEqual(run(boot('compiled', PERIODIC, {checkpoint: first.saveCheckpoint()})), expected);
    }
    assert.ok(inService > 0 && inService < saved, `${inService} of ${saved} checkpoints in a handler`);
});

test('INT 1Ah sets and cancels an alarm', () => {
    const program = `
        ${hook(0x4a, 'alarm')}
        mov ah,6
        mov cx,2359h
        mov dx,5900h
        int 1ah
        jc failed
        mov ah,6
        int 1ah
        jnc failed
        mov bx,0
        sti
        mov al,11h
        out 80h,al
    wait_alarm:
        cmp bx,1
        jne wait_alarm
        mov ah,7
        int 1ah
        jc failed
        mov ah,6
        int 1ah
        jc failed
        cli
        ${ending}
    alarm:
        inc bx
        iret`;
    const states = [['reference', 64], ['compiled', 1], ['compiled', 5000]].map(([backend, budget]) => {
        const first = boot(backend, program);
        while (first.snapshot().postByte !== 0x11 || !first.canCheckpoint()) first.stepPhase();
        // Skip most of the second before the alarm.
        const checkpoint = first.saveCheckpoint();
        checkpoint.rtc.clock.cyclePhase = RTC_PHASES_PER_SECOND - 2000;
        return run(boot(backend, program, {checkpoint}), budget);
    });
    for (const state of states) {
        assert.equal(state.postByte, 0xa5);
        assert.equal(state.rtc.seconds, START + 1);
        assert.deepEqual(state, states[0]);
    }
});

test('the clock asks through IRQ8 after each update', () => {
    const program = `
        ${hook(0x70, 'updated')}
        ${unmask(8)}
        ${setClock(0x0b, 0x12)}
        mov al,0ch
        out 70h,al
        mov al,11h
        out 80h,al
        sti
    wait_update:
        jmp wait_update
    updated:
        in al,71h
        cmp al,90h
        jne failed
        ${ending}`;
    const states = [['reference', 64], ['compiled', 1], ['compiled', 5000]].map(([backend, budget]) => {
        const first = boot(backend, program);
        while (first.snapshot().postByte !== 0x11 || !first.canCheckpoint()) first.stepPhase();
        const checkpoint = first.saveCheckpoint();
        checkpoint.rtc.clock.cyclePhase = RTC_PHASES_PER_SECOND - 2000;
        return run(boot(backend, program, {checkpoint}), budget);
    });
    for (const state of states) {
        assert.equal(state.postByte, 0xa5);
        assert.deepEqual(state, states[0]);
    }
});

test('a drawn second PIC works like the stock one', () => {
    const expected = run(boot('compiled', PERIODIC));
    const {document} = draw386Board({...OPTIONS, ...media(PERIODIC)});
    const {board, options} = createI80386DXCircuitBoard(document, {floppyBIOS: true, ...media(PERIODIC)});
    assert.equal(options.atPIC, true);
    board.stepPhase({reset: true});
    assert.deepEqual(run(board), expected);
});

test('buffered mode on both PICs leaves the clock interrupt as it is', () => {
    const buffered = [[0x20, 0x11], [0x21, 0x08], [0x21, 0x04], [0x21, 0x0d], [0x21, 0xbb],
        [0xa0, 0x11], [0xa1, 0x70], [0xa1, 0x02], [0xa1, 0x09], [0xa1, 0xff]].map(([port, value]) => `
        mov al,${value}
        out 0${port.toString(16)}h,al`).join('');
    const state = run(boot('compiled', `cli${buffered}${PERIODIC}`));
    assert.equal(state.postByte, 0xa5);
    assert.deepEqual([state.picSecondary.isr, state.picSecondary.mask, state.pic.isr, state.pic.mask], [0, 0xfe, 0, 0xbb]);
});

test('the board refuses what its PICs cannot do', () => {
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, atPIC: 1}), /atPIC/);
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, atPIC: true}), /atPIC requires/);
    const setup = (port, words) => () => run(boot('compiled', words.map((word, index) => `
        mov al,${word}
        out ${port + (index ? 1 : 0)},al`).join('') + ending));
    assert.throws(setup(0x20, [0x13]), /UNSUPPORTED_PIC_MODE.*cascaded/);
    assert.throws(setup(0xa0, [0x11, 0x70, 0x04]), /UNSUPPORTED_PIC_MODE.*ICW3/);
    assert.throws(setup(0xa0, [0x11, 0x70, 0x02, 0x03]), /UNSUPPORTED_PIC_MODE.*secondary/);
    assert.throws(setup(0xa0, [0x11, 0x70, 0x02, 0x11]), /UNSUPPORTED_PIC_MODE.*nesting/);
    assert.throws(setup(0x20, [0x11, 0x08, 0x04, 0x09]), /UNSUPPORTED_PIC_MODE.*buffered.*primary/);
    assert.throws(setup(0xa0, [0x11, 0x70, 0x02, 0x0d]), /UNSUPPORTED_PIC_MODE.*buffered.*secondary/);
    assert.throws(setup(0x20, [0x11, 0x08, 0x04, 0x00]), /UNSUPPORTED_PIC_MODE.*8086 mode/);
});
