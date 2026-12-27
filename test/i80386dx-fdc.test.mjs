import assert from 'node:assert/strict';
import test from 'node:test';
import {Wired386DXFloppy} from '../src/experimental/i80386dx-fdc.js';

const LAST_CYLINDER = 79;
const DOR = 2, FIFO = 5;

function controller(options) {
    const fdc = new Wired386DXFloppy(new Uint8Array(1474560), undefined, false, options);
    fdc.write(DOR, 0);
    fdc.write(DOR, 0x1c);
    return fdc;
}

const send = (fdc, ...bytes) => bytes.forEach(byte => fdc.write(FIFO, byte));

/** The status and the cylinder of SENSE INTERRUPT, or 80h alone. */
function sense(fdc) {
    send(fdc, 8);
    const results = [];
    while (fdc.phase === 'result') results.push(fdc.read(FIFO));
    return results;
}

test('the four reset statuses wait for their questions', () => {
    const fdc = controller();
    assert.deepEqual(Array.from({length: 5}, () => sense(fdc)), [[0xc0, 0], [0xc1, 0], [0xc2, 0], [0xc3, 0], [0x80]]);
});

test('the end of a seek replaces reset statuses which nobody asked for', () => {
    const fdc = controller();
    send(fdc, 15, 0, 5);
    assert.equal(fdc.irq, true);
    assert.deepEqual([sense(fdc), sense(fdc)], [[0x20, 5], [0x80]]);
    assert.equal(fdc.irq, false);
    send(fdc, 15, 0, 6);
    send(fdc, 7, 0);
    assert.deepEqual([sense(fdc), sense(fdc)], [[0x20, 0], [0x20, 0]], 'seeks do not replace each other');
});

test('a command takes back the interrupt of a reset which nobody asked about', () => {
    const fdc = controller();
    const levels = [];
    fdc.hooks.onIrqChange = level => levels.push(level);
    assert.equal(fdc.irq, true);
    assert.equal(fdc.extendsCommand(3), false, 'IRQ6 moves with this byte');
    send(fdc, 3);
    assert.equal(fdc.irq, false);
    assert.equal(fdc.extendsCommand(0xdf), true);
    send(fdc, 0xdf, 2);
    assert.equal(fdc.extendsCommand(7), true);
    send(fdc, 7, 0);
    assert.deepEqual(levels, [false, true], 'the end of the recalibration makes a new edge');
    assert.deepEqual([sense(fdc), sense(fdc)], [[0x20, 0], [0x80]]);
});

test('the reset statuses outlast a command which reports nothing', () => {
    const fdc = controller();
    send(fdc, 3, 0xdf, 2);
    assert.deepEqual(Array.from({length: 5}, () => sense(fdc)), [[0xc0, 0], [0xc1, 0], [0xc2, 0], [0xc3, 0], [0x80]]);
});

test('one recalibration comes home from the last cylinder only with recalibratesFully', () => {
    const recalibrated = options => {
        const fdc = controller(options);
        send(fdc, 15, 0, LAST_CYLINDER);
        sense(fdc);
        send(fdc, 7, 0);
        return sense(fdc);
    };
    assert.deepEqual(recalibrated(), [0x70, 2]);
    assert.deepEqual(recalibrated({recalibratesFully: true}), [0x20, 0]);
});

test('a drive which is not there never reaches track 0', () => {
    const fdc = controller({recalibratesFully: true});
    send(fdc, 7, 1);
    assert.deepEqual([sense(fdc), sense(fdc)], [[0x71, 0], [0x80]]);
});
