/**
 * line-follower — LAB-32: sensor / comparator / bridge line follower without an MCU.
 *
 * The model is deliberately three combinational hardware stages:
 *   1. three analogue line sensors (left, centre, right), each 0..1 where a
 *      larger value means the line is under that sensor;
 *   2. a comparator bank that turns each sensor into a digital bit, with an
 *      optional hysteresis band so a reading hovering at the threshold does
 *      not chatter;
 *   3. two H-bridge drivers whose duties are selected by a fixed truth table
 *      — no processor, no memory of the last error.
 *
 * Truth table (bit = sensor above threshold):
 *   L C R   mode       leftWheel rightWheel
 *   0 0 0   lost-line   0         0         (bridges disabled, fault reported)
 *   0 0 1   right       outer     inner
 *   0 1 0   center      cruise    cruise
 *   0 1 1   right       outer     inner
 *   1 0 0   left        inner     outer
 *   1 0 1   straddle    cruise    cruise
 *   1 1 0   left        inner     outer
 *   1 1 1   wide        cruise    cruise
 *
 * inner < cruise < outer, so the inner wheel is the side the line is on:
 * a line under the left sensor slows the left wheel and speeds the right,
 * steering the follower toward the line without any software.
 *
 * @module
 */

function need(condition, message) {
    if (!condition) throw new RangeError(message);
}

function sensorValue(name, value) {
    need(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1,
        `sensor "${name}" must be a finite number in 0..1`);
    return value;
}

export class ComparatorBank {
    constructor({ threshold = 0.5, hysteresis = 0 } = {}) {
        need(typeof threshold === 'number' && Number.isFinite(threshold) && threshold > 0 && threshold < 1,
            'threshold must be finite and between 0 and 1');
        need(typeof hysteresis === 'number' && Number.isFinite(hysteresis) && hysteresis >= 0 && hysteresis < 0.5,
            'hysteresis must be finite and in 0..0.5');
        this.threshold = threshold;
        this.hysteresis = hysteresis;
        this.bits = { left: false, center: false, right: false };
    }

    read(sensors = {}) {
        const values = {
            left: sensorValue('left', sensors.left ?? 0),
            center: sensorValue('center', sensors.center ?? 0),
            right: sensorValue('right', sensors.right ?? 0),
        };
        const bits = {};
        for (const name of ['left', 'center', 'right']) {
            const value = values[name];
            if (this.hysteresis === 0) {
                bits[name] = value >= this.threshold;
            } else {
                const previous = this.bits[name];
                bits[name] = value >= this.threshold + this.hysteresis ? true
                    : value <= this.threshold - this.hysteresis ? false : previous;
            }
        }
        this.bits = bits;
        return { values, bits: { ...bits } };
    }

    reset() {
        this.bits = { left: false, center: false, right: false };
        return this;
    }
}

export class HBridgeDriver {
    constructor({ maxDuty = 1, deadband = 0 } = {}) {
        need(typeof maxDuty === 'number' && Number.isFinite(maxDuty) && maxDuty > 0 && maxDuty <= 1,
            'maxDuty must be finite and in (0, 1]');
        need(typeof deadband === 'number' && Number.isFinite(deadband) && deadband >= 0 && deadband < maxDuty,
            'deadband must be finite and below maxDuty');
        this.maxDuty = maxDuty;
        this.deadband = deadband;
        this.command = 0;
        this.state = { speed: 0, direction: 'coast', duty: 0, enable: false };
    }

    drive(speed) {
        need(typeof speed === 'number' && Number.isFinite(speed) && speed >= -1 && speed <= 1,
            'bridge command must be a finite number in -1..1');
        this.command = speed;
        const magnitude = Math.abs(speed) * this.maxDuty;
        const enabled = magnitude > this.deadband;
        this.state = {
            speed,
            direction: !enabled ? 'coast' : speed > 0 ? 'forward' : 'reverse',
            duty: enabled ? magnitude : 0,
            enable: enabled,
        };
        return this.snapshot();
    }

    snapshot() { return { command: this.command, ...this.state }; }

    reset() {
        this.command = 0;
        this.state = { speed: 0, direction: 'coast', duty: 0, enable: false };
        return this;
    }
}

export const LINE_FOLLOWER_TRUTH_TABLE = Object.freeze({
    '000': Object.freeze({ mode: 'lost-line', left: 0, right: 0, fault: 'lost-line' }),
    '001': Object.freeze({ mode: 'right', target: 'outer', inner: 'inner' }),
    '010': Object.freeze({ mode: 'center', target: 'cruise', inner: 'cruise' }),
    '011': Object.freeze({ mode: 'right', target: 'outer', inner: 'inner' }),
    '100': Object.freeze({ mode: 'left', target: 'inner', inner: 'outer' }),
    '101': Object.freeze({ mode: 'straddle', target: 'cruise', inner: 'cruise' }),
    '110': Object.freeze({ mode: 'left', target: 'inner', inner: 'outer' }),
    '111': Object.freeze({ mode: 'wide', target: 'cruise', inner: 'cruise' }),
});

export class LineFollower {
    constructor({
        threshold = 0.5, hysteresis = 0,
        cruise = 0.6, inner = 0.3, outer = 0.8,
        leftDriver = new HBridgeDriver(), rightDriver = new HBridgeDriver(),
    } = {}) {
        for (const [name, value] of [['cruise', cruise], ['inner', inner], ['outer', outer]]) {
            need(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1,
                `${name} speed must be finite and in 0..1`);
        }
        need(inner < cruise && cruise < outer, 'wheel speeds must satisfy inner < cruise < outer');
        this.threshold = threshold;
        this.hysteresis = hysteresis;
        this.cruise = cruise;
        this.inner = inner;
        this.outer = outer;
        this.comparators = new ComparatorBank({ threshold, hysteresis });
        this.leftDriver = leftDriver;
        this.rightDriver = rightDriver;
        this.last = null;
    }

    /** Evaluate one combinational cycle from the three sensor readings. */
    update(sensors = {}) {
        const { values, bits } = this.comparators.read(sensors);
        const key = `${bits.left ? 1 : 0}${bits.center ? 1 : 0}${bits.right ? 1 : 0}`;
        const row = LINE_FOLLOWER_TRUTH_TABLE[key];
        let leftSpeed, rightSpeed, mode, fault = null;
        if (row.mode === 'lost-line') {
            leftSpeed = row.left;
            rightSpeed = row.right;
            mode = row.mode;
            fault = row.fault;
        } else if (row.mode === 'center' || row.mode === 'straddle' || row.mode === 'wide') {
            leftSpeed = this.cruise;
            rightSpeed = this.cruise;
            mode = row.mode;
        } else if (row.mode === 'left') {
            leftSpeed = this.inner;
            rightSpeed = this.outer;
            mode = row.mode;
        } else {
            leftSpeed = this.outer;
            rightSpeed = this.inner;
            mode = row.mode;
        }
        const leftBridge = this.leftDriver.drive(leftSpeed);
        const rightBridge = this.rightDriver.drive(rightSpeed);
        const snapshot = {
            sensors: values,
            bits: { ...bits },
            key, mode,
            leftSpeed, rightSpeed,
            bridges: { left: leftBridge, right: rightBridge },
            fault,
        };
        this.last = snapshot;
        return snapshot;
    }

    reset() {
        this.comparators.reset();
        this.leftDriver.reset();
        this.rightDriver.reset();
        this.last = null;
        return this;
    }

    report() {
        if (!this.last) return { mode: 'idle', fault: null };
        return {
            mode: this.last.mode,
            fault: this.last.fault,
            leftSpeed: this.last.leftSpeed,
            rightSpeed: this.last.rightSpeed,
            leftBridge: this.leftDriver.snapshot(),
            rightBridge: this.rightDriver.snapshot(),
        };
    }
}

export default LineFollower;
