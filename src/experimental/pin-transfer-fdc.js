import {UPD765} from '../upd765.js';
import {CircuitFault} from './digital-circuit.js';

/** Sector execution driven by acknowledged external DMA cycles. */
export class PinTransferFDC extends UPD765 {
    _pio() { return this.nonDma; }

    _pumpDma() {} // The board advances the sector through DACK, not a memory callback.

    acceptPinByte(value, terminalCount) {
        if (this.phase !== 'exec') throw new CircuitFault('FDC_DMA_PHASE', 'DACK without execution');
        if (terminalCount) this.exec.tc = true;
        if (this.exec.toHost) this._advanceOut();
        else this._acceptIn(value);
        if (this.phase === 'exec' && this.exec.tc) this._endTransferOnTc();
    }
}
