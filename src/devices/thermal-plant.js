// SPDX-License-Identifier: MPL-2.0
/**
 * Closed-loop control plants (`PLANT-01`):
 *  - `ThermalPlant`: first-order thermal system (heater power + cooling fan
 *    PWM/tach + ambient temperature + time constant tau -> analog sensor output)
 *    for PID/PI control labs.
 *  - `DiscreteTransferBlock`: general discrete-time difference equation H(z)
 *    for DSP and digital control lessons.
 */

export class ThermalPlant {
    /**
     * @param {{
     *   ambientC?: number,
     *   initialC?: number,
     *   maxRiseC?: number,
     *   tauSec?: number,
     *   fanCoolingFactor?: number,
     *   sensorMode?: 'lm35' | 'tmp36'
     * }} [opts]
     */
    constructor (opts = {}) {
        this.ambientC = opts.ambientC ?? 25.0;
        this.tempC = opts.initialC ?? this.ambientC;
        this.maxRiseC = opts.maxRiseC ?? 100.0; // steady-state rise above ambient at heater=1, fan=0
        this.tauSec = Math.max(1e-3, opts.tauSec ?? 10.0);
        this.fanCoolingFactor = Math.max(0, opts.fanCoolingFactor ?? 2.0);
        this.sensorMode = opts.sensorMode || 'tmp36';
        this.heaterDuty = 0;
        this.fanDuty = 0;
        this.fanRpm = 0;
    }

    /**
     * Advance the thermal ODE by `dtSec` using exact exponential integration
     * for piecewise-constant inputs (unconditionally stable for any dtSec > 0).
     */
    step (dtSec, heaterDuty = this.heaterDuty, fanDuty = this.fanDuty) {
        const dt = Math.max(0, Number(dtSec) || 0);
        this.heaterDuty = Math.min(1, Math.max(0, Number(heaterDuty) || 0));
        this.fanDuty = Math.min(1, Math.max(0, Number(fanDuty) || 0));
        this.fanRpm = this.fanDuty * 3000;

        // Effective cooling rate k = (1 + fanCoolingFactor * fanDuty) / tauSec
        const k = (1 + this.fanCoolingFactor * this.fanDuty) / this.tauSec;
        // Steady-state temperature: T_inf = T_amb + (maxRiseC * heaterDuty) / (1 + fanCoolingFactor * fanDuty)
        const tInf = this.ambientC + (this.maxRiseC * this.heaterDuty) / (1 + this.fanCoolingFactor * this.fanDuty);
        if (dt > 0) {
            this.tempC = tInf + (this.tempC - tInf) * Math.exp(-k * dt);
        }
        return this.tempC;
    }

    /** Analog temperature sensor voltage (TMP36: 0.5V + 10mV/C; LM35: 10mV/C). */
    sensorVoltage () {
        if (this.sensorMode === 'lm35') {
            return Math.max(0, this.tempC * 0.01);
        }
        return Math.max(0, 0.5 + this.tempC * 0.01);
    }

    reset (tempC = this.ambientC) {
        this.tempC = tempC;
        this.heaterDuty = 0;
        this.fanDuty = 0;
        this.fanRpm = 0;
    }
}

export class DiscreteTransferBlock {
    /**
     * Evaluates H(z) = (b[0] + b[1] z^-1 + ... + b[M] z^-M) / (1 + a[1] z^-1 + ... + a[N] z^-N).
     * Note: `a` may be passed as `[1, a1, ...]` or `[a1, ...]` (if `a[0] === 1`, normalized automatically).
     *
     * @param {{ b: number[], a?: number[], minOut?: number, maxOut?: number }} opts
     */
    constructor ({b, a = [1], minOut = -Infinity, maxOut = Infinity}) {
        if (!Array.isArray(b) || b.length === 0) {
            throw new Error('DiscreteTransferBlock requires non-empty numerator coefficients b');
        }
        const a0 = Array.isArray(a) && a.length > 0 ? Number(a[0]) : 1;
        if (!Number.isFinite(a0) || a0 === 0) {
            throw new Error('DiscreteTransferBlock denominator a[0] must be finite and non-zero');
        }
        this.b = b.map(c => Number(c) / a0);
        this.a = (Array.isArray(a) ? a.slice(1) : []).map(c => Number(c) / a0);
        this.minOut = minOut;
        this.maxOut = maxOut;
        this._x = new Array(this.b.length).fill(0);
        this._y = new Array(this.a.length).fill(0);
    }

    /** Clock one discrete sample `x` and return output `y`. */
    step (x) {
        this._x.pop();
        this._x.unshift(Number(x) || 0);
        let y = 0;
        for (let i = 0; i < this.b.length; i++) y += this.b[i] * this._x[i];
        for (let i = 0; i < this.a.length; i++) y -= this.a[i] * this._y[i];
        if (y < this.minOut) y = this.minOut;
        if (y > this.maxOut) y = this.maxOut;
        if (this._y.length > 0) {
            this._y.pop();
            this._y.unshift(y);
        }
        return y;
    }

    reset () {
        this._x.fill(0);
        this._y.fill(0);
    }
}
