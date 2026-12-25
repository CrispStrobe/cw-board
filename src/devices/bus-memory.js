/**
 * Parallel bus memories — the 28-pin JEDEC pair that sits on every 6502
 * and Z80 breadboard machine in the corpus:
 *
 *   62256   32K x 8 static RAM   (/CS /OE /WE)
 *   28c256  32K x 8 EEPROM       (/CE /OE /WE) — same package, same
 *           bus, one pin renamed and non-volatile contents.
 *
 * Clean-room from the JEDEC 28-pin 32Kx8 pinout.
 *
 * ─── Why these were inert, and what "modelled" means here ───────────────
 *
 * The engine already understood these chips at MACHINE level: both
 * m6502-extract.js and z80-extract.js read their wiring to work out
 * which address lines and chip-selects a hand-built computer used, and
 * hand the result to an emulated machine. What did not exist was a BOARD
 * model — so on the electrical side the parts drew, wired, and stamped
 * nothing. examples-gate.test.mjs still lists them under DESIGNER_ONLY
 * for that reason.
 *
 * This adds the board half: address and control pins are real CMOS
 * loads, and the data bus is really driven during a read. That is what
 * makes a probe on D0 read a stored byte rather than a floating node.
 *
 * ─── The bidirectional data bus ────────────────────────────────────────
 *
 * D0-D7 are inputs during a write and outputs during a read, which is
 * the same hazard 74HC245 has: if the chip keeps driving as the cycle
 * turns around, the bus reads back its own stale output instead of what
 * the CPU is putting there. So this follows the '245's remedy exactly —
 * a cycle change RELEASES every data drive for one solve pass, and only
 * the pass after that samples or drives. Writes therefore need two
 * settles, which is what a real bus cycle takes anyway.
 *
 * ─── Writes are EDGE-committed, and that is not a shortcut ─────────────
 *
 * /CS, /OE and /WE are all active LOW, and an unwired terminal reads
 * 0 V. So a memory whose control pins are not yet driven — which is
 * every bench for the first solve pass, before any MCU has set a pin —
 * sees itself SELECTED with /WE ASSERTED and writes 0x00 over address 0.
 * Measured, not theorised: params.contents[0] came back as 0 while
 * contents[1] and [2] survived, because exactly one such phantom cycle
 * ran at power-on.
 *
 * The fix is also the more truthful model. A real SRAM latches the data
 * bus on the TRAILING edge of the write pulse, so this samples into a
 * pending byte for as long as the cycle lasts and commits when the cycle
 * ends. A /WE that is merely stuck low never produces a trailing edge
 * and so never writes. One more guard is needed for the power-on case,
 * where the very first cycle observed is already a write and its "end"
 * would otherwise look like a legitimate trailing edge: a write commits
 * only if the part was seen DESELECTED at some point beforehand. A chip
 * that has never been deselected has not been addressed by anything.
 *
 * ─── Contents ──────────────────────────────────────────────────────────
 *
 * params.contents = array of bytes, loaded at address 0 — the same
 * convention board-ics.js's AT24C64 uses. An unwritten 62256 powers up
 * indeterminate; we choose 0x00. An unprogrammed 28c256 reads 0xFF,
 * which is what an erased floating-gate part actually does, so the two
 * genuinely differ in their power-on fill.
 *
 * params.readOnly (28c256 only, default false) refuses /WE writes, for
 * a socketed part programmed off-board. It is NOT the default, because
 * a 28C256 in circuit really is byte-writable.
 *
 * @module
 */

import { registerDevice } from '../devices.js';

const R_OUT = 50;
const R_OFF = 1e9;
// Input pins draw nothing here, on purpose. These models used to declare
// `ctx.conductance(pin, null, 1 / R_INPUT)` with R_INPUT = 1e6 — a call that
// names no second terminal, which stampTwoTerminal's air-leg guard declines,
// so it never stamped. 1 MOhm is not a CMOS input either (a 74HC draws 1 uA
// max). The ideal high-Z input IS the model, and GMIN keeps every pin a real
// node. See spec-updates/ideal-high-z-inputs.md.

const ADDR_BITS = 15;        // a0 .. a14, 32K x 8
const DATA_BITS = 8;         // d0 .. d7

const DATA = Array.from({ length: DATA_BITS }, (_, i) => `d${i}`);
const IDEAL_READ_LEVELS = Object.freeze([
    Object.freeze({vTh: 0, rTh: R_OUT}),
    Object.freeze({vTh: 5, rTh: R_OUT})
]);
const idealReadDrives = new Array(256);
const RELEASED_DIGITAL_DRIVES = Object.freeze({});
function digitalReadDrives(byte) {
    return idealReadDrives[byte] ??= Object.freeze(Object.fromEntries(
        DATA.map((pin, index) => [pin, IDEAL_READ_LEVELS[(byte >>> index) & 1]])));
}
const commitNothing = () => {};

/**
 * One parallel memory, 32Kx8 unless it has more address pins.
 * @param {string} selPin   'csb' (SRAM) or 'ceb' (EEPROM) — pin 20.
 * @param {string[]} terminals  physical DIP order.
 * @param {number} fill     power-on byte.
 * @param {boolean} eeprom  honour params.readOnly.
 * @param {number} addressBits  number of address pins.
 */
function parallelMemory(selPin, terminals, fill, eeprom, addressBits = ADDR_BITS) {
    const size = 2 ** addressBits;
    const addressPins = Array.from({ length: addressBits }, (_, i) => `a${i}`);
    function advance(part, state, vcc, cycle, addr, sampleByte, deferWrite, ideal = false) {
        // Cycle turnaround: release the bus for one solve pass before
        // sampling or driving it, or the chip reads back its own
        // stale output as if the CPU had put it there. Leaving a write
        // cycle is also where the pending byte lands — a real SRAM
        // latches on the trailing edge of the pulse.
        if (cycle !== state._cycle) {
            const leavingWrite = state._cycle === 'write';
            state._cycle = cycle;
            state.addr = addr;
            state._out = -1;
            if (leavingWrite && state._armed && state._pending) {
                const { a, byte } = state._pending;
                if (!(eeprom && part?.params?.readOnly)) {
                    // TIMING APPROXIMATION for the 28C256: the byte lands
                    // on the trailing edge. The part's millisecond-scale
                    // internal write time, /DATA polling and toggle-bit busy
                    // status are not modelled; callers must not read this
                    // as a qualified programming-delay model (ENG-31).
                    if(deferWrite)deferWrite(a,byte);
                    else state.mem[a] = byte;
                }
            }
            state._pending = null;
            if (cycle !== 'write') state._armed = true;
            if (ideal) state.drives = RELEASED_DIGITAL_DRIVES;
            else if (Object.keys(state.drives).length) state.drives = {};
            return true;
        }

        if (cycle === 'idle') {
            state.addr = addr;
            state._armed = true;
            if (state._out === -1) return false;
            state._out = -1;
            state.drives = {};
            return true;
        }

        if (cycle === 'write') {
            state.addr = addr;
            state._pending = { a: addr, byte: ideal ? sampleByte : sampleByte() };
            return false;   // a write changes storage, not any drive
        }

        // read
        const byte = state.mem[addr];
        if (addr === state.addr && byte === state._out) return false;
        state.addr = addr;
        state._out = byte;
        if (ideal) state.drives = digitalReadDrives(byte);
        else {
            if (Object.isFrozen(state.drives)) state.drives = {};
            for (let i = 0; i < DATA_BITS; i++) {
                state.drives[DATA[i]] = {vTh: ((byte >>> i) & 1) ? vcc : 0, rTh: R_OUT};
            }
        }
        return true;
    }

    const model = {
        terminals,

        init(part) {
            const mem = new Uint8Array(size).fill(fill);
            const contents = part?.params?.contents;
            if (Array.isArray(contents) || ArrayBuffer.isView(contents)) {
                const n = Math.min(size, contents.length);
                for (let i = 0; i < n; i++) mem[i] = contents[i] & 0xff;
            }
            return {
                drives: {}, mem, addr: 0, _cycle: '', _out: -1,
                _pending: null,     // byte sampled during the current write
                _armed: false,      // has the part ever been deselected?
            };
        },

        // Address and control pins are CMOS inputs: they draw nothing, which
        // is now what the model actually does — no stamp. The 1 MOhm
        // declarations that used to sit here named no second terminal and
        // never stamped (spec-updates/ideal-high-z-inputs.md).
        update(part, state, read, _timeNs, deferWrite = null) {
            const vcc = read('vcc') || 5.0;
            const th = vcc * 0.5;

            const selected = read(selPin) < th;      // active LOW
            const oe = read('oeb') < th;             // active LOW
            const we = read('web') < th;             // active LOW

            // /WE wins over /OE on both parts: a write cycle never drives.
            const cycle = !selected ? 'idle' : we ? 'write' : oe ? 'read' : 'idle';

            let addr = 0;
            for (let i = 0; i < addressBits; i++) {
                if (read(addressPins[i]) > th) addr |= 1 << i;
            }

            return advance(part, state, vcc, cycle, addr, () => {
                let byte = 0;
                for (let i = 0; i < DATA_BITS; i++) {
                    if (read(DATA[i]) > th) byte |= 1 << i;
                }
                return byte;
            }, deferWrite);
        },
    };
    // Explicit contract for ideal-digital adapters: update advances only when
    // an input changes or its previous call requested another solve pass.
    // Keep the function identity, so replacing update invalidates this opt-in.
    model.eventDrivenUpdate = model.update;
    // The exact same edge algorithm may stage its sole storage mutation for
    // all-peer digital preflight. Ordinary analog update keeps immediate writes.
    const update=model.update;
    model.transactionalUpdate=update;
    model.previewUpdate=(part,state,read)=>{
        const writes=[];
        const changed=update(part,state,read,undefined,(address,byte)=>writes.push([address,byte]));
        return {changed,commit:()=>{for(const [address,byte] of writes)state.mem[address]=byte;}};
    };
    // The compiled digital bridge validates the physical pins before staging
    // a cycle. It uses the same turnaround and write-edge rules as update().
    model.previewDigital = (part, state, cycle, address, byte) => {
        let pendingAddress, pendingByte;
        const turnaround = state._cycle !== cycle;
        const defer = turnaround && state._cycle === 'write' ? (a, data) => {
            pendingAddress = a;
            pendingByte = data;
        } : null;
        const changed = advance(part, state, 5, cycle, address, byte, defer, true);
        return {changed, output: state._out, needsSample: turnaround && cycle !== 'idle',
            commit: pendingAddress === undefined ? commitNothing :
            () => { state.mem[pendingAddress] = pendingByte; }};
    };
    // On the packed path drives and the pending write are replaced as a
    // whole, so a staging adapter may retain the prior references.
    model.shareableDigitalPreview = model.previewDigital;
    // A settlement which has sampled every peer bank can commit the same
    // transition in place instead of previewing it on a copied state.
    model.advanceDigital = (part, state, cycle, address, byte) => {
        advance(part, state, 5, cycle, address, byte, null, true);
    };
    // Replacing previewDigital also invalidates the in-place opt-in.
    model.inPlaceDigitalPreview = model.previewDigital;
    return model;
}

// JEDEC 28-pin 32Kx8, in PACKAGE order: pins 1-14 down the left, then
// pins 28-15 down the right — the order bw-circuit-ui's own sidecars
// already declare, and the order a DIP symbol renders in.
//   1 A14   2 A12   3 A7  4 A6  5 A5  6 A4  7 A3
//   8 A2    9 A1   10 A0 11 D0 12 D1 13 D2 14 GND
//  28 VCC  27 /WE  26 A13 25 A8 24 A9 23 A11 22 /OE
//  21 A10  20 /CS  19 D7 18 D6 17 D5 16 D4 15 D3
const DIP28 = (sel) => [
    'a14', 'a12', 'a7', 'a6', 'a5', 'a4', 'a3',
    'a2', 'a1', 'a0', 'd0', 'd1', 'd2', 'gnd',
    'vcc', 'web', 'a13', 'a8', 'a9', 'a11', 'oeb',
    'a10', sel, 'd7', 'd6', 'd5', 'd4', 'd3',
];

// JEDEC 32-pin 512Kx8 SRAM, also in package order:
//   1 A18   2 A16   3 A14  4 A12  5 A7  6 A6  7 A5  8 A4
//   9 A3   10 A2   11 A1  12 A0  13 D0 14 D1 15 D2 16 GND
//  32 VCC  31 A15  30 A17 29 /WE 28 A13 27 A8 26 A9 25 A11
//  24 /OE  23 A10  22 /CE 21 D7  20 D6 19 D5 18 D4 17 D3
const DIP32 = [
    'a18', 'a16', 'a14', 'a12', 'a7', 'a6', 'a5', 'a4',
    'a3', 'a2', 'a1', 'a0', 'd0', 'd1', 'd2', 'gnd',
    'vcc', 'a15', 'a17', 'web', 'a13', 'a8', 'a9', 'a11',
    'oeb', 'a10', 'csb', 'd7', 'd6', 'd5', 'd4', 'd3',
];

/** A 512Kx8 SRAM for boards which bring their own model. It is not in the device catalogue. */
export const createSRAM512K = () => parallelMemory('csb', DIP32, 0x00, false, 19);

/**
 * A 1Mx8 SRAM, also outside the catalogue. The chip has 44 pins: its second
 * chip enable, doubled supply and unconnected pins are left out, so the
 * terminals are not in package order.
 */
export const createSRAM1M = () => parallelMemory('csb', [...DIP32, 'a19'], 0x00, false, 20);

export function registerBusMemory() {
    // SRAM: volatile, powers up indeterminate — we choose 0x00.
    registerDevice('62256', parallelMemory('csb', DIP28('csb'), 0x00, false));
    // EEPROM: an erased floating-gate part reads 0xFF.
    registerDevice('28c256', parallelMemory('ceb', DIP28('ceb'), 0xff, true));
}
