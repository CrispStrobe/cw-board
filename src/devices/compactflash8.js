/**
 * 8-bit CompactFlash task-file card as a board-level device.
 *
 * The CompactFlash8 state machine in ../compactflash.js already owns the
 * register model (eight task-file offsets, LBA registers, 512-byte staging
 * buffer, bounds errors and removable media). This device model exposes it on
 * the DIP terminal surface so a real drawn board or a bit-banged MCU bus can
 * read and write sectors through the physical pins:
 *
 *   /CS low, /RD low, /WE high -> read selected register onto D0-D7
 *   /CS low, /WE low            -> latch D0-D7 and commit on /WE rising edge
 *   A0-A2                       -> register offset (DATA..STATUS/COMMAND)
 *
 * Like the bus-memory parts, the card releases D0-D7 when deselected or
 * during a write; a read cycle drives the bus only while /RD is active.
 * Pins that are not driven by a wiring harness float at 0 V, which would
 * look like selected + write at power-on; `_armed` requires the card to have
 * been deselected or idle at least once before a write edge can commit, so a
 * phantom power-on cycle cannot erase the image.
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import { CompactFlash8 } from '../compactflash.js';

const R_OUT = 50;

/** Complete DIP-40 teaching surface (same terminal order as the sidecar). */
export const COMPACTFLASH8_TERMINALS = Object.freeze([
    'vss', 'csb', 'rdb', 'wrb', 'a0', 'a1', 'a2', 'd0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'irq',
    'nc1', 'nc2', 'nc3', 'nc4',
    'vcc', 'nc5', 'nc6', 'nc7', 'nc8', 'nc9', 'nc10', 'nc11', 'nc12', 'nc13', 'nc14', 'nc15', 'nc16', 'nc17',
    'nc18', 'nc19', 'nc20', 'nc21', 'nc22', 'nc23',
]);

function imageFromParam(value) {
    if (value === null || value === undefined) return null;
    if (!(value instanceof Uint8Array) && !Array.isArray(value)) {
        throw new RangeError('compactflash8 image must be a byte array or null');
    }
    return value instanceof Uint8Array ? value.slice() : Uint8Array.from(value);
}

export function registerCompactFlash8() {
    registerDevice('compactflash8', {
        terminals: COMPACTFLASH8_TERMINALS,

        init(part) {
            const card = new CompactFlash8({
                image: imageFromParam(part?.params?.image),
                sectors: part?.params?.sectors ?? 8,
                present: part?.params?.present ?? true,
            });
            return {
                card,
                drives: {},
                _prevRead: false,
                _prevWrite: false,
                _readAddr: 0,
                _writeAddr: 0,
                _writeByte: 0,
                _armed: false,
            };
        },

        update(part, state, read) {
            const vcc = read('vcc') || 5.0;
            const vss = read('vss') || 0.0;
            const th = vss + (vcc - vss) * 0.5;
            const selected = read('csb') < th;
            const rd = read('rdb') < th;
            const wr = read('wrb') < th;
            let addr = 0;
            for (let i = 0; i < 3; i++) {
                if (read(`a${i}`) > th) addr |= 1 << i;
            }
            const readActive = selected && rd && !wr;
            const writeActive = selected && wr;
            let changed = false;

            if (!writeActive) state._armed = true;

            // Read cycle: sample the register once when /RD enters (or the
            // register address changes while /RD stays low), hold the byte on
            // D0-D7 until the strobe releases.
            if (readActive && (!state._prevRead || state._readAddr !== addr)) {
                const byte = state.card.readPort(addr) & 0xff;
                state._readAddr = addr;
                for (let i = 0; i < 8; i++) {
                    state.drives[`d${i}`] = {
                        vTh: ((byte >> i) & 1) ? vcc : vss,
                        rTh: R_OUT,
                    };
                }
                changed = true;
            }
            if (!readActive && state._prevRead) {
                for (let i = 0; i < 8; i++) delete state.drives[`d${i}`];
                changed = true;
            }
            state._prevRead = readActive;

            // Write cycle: capture addr/data while /WE is low, commit the
            // byte on the rising edge of /WE (or deselection).
            if (writeActive) {
                let byte = 0;
                for (let i = 0; i < 8; i++) {
                    if (read(`d${i}`) > th) byte |= 1 << i;
                }
                state._writeAddr = addr;
                state._writeByte = byte;
            } else if (state._prevWrite && state._armed) {
                state.card.writePort(state._writeAddr, state._writeByte);
                changed = true;
            }
            state._prevWrite = writeActive;

            return changed;
        },
    });
}

export default registerCompactFlash8;
