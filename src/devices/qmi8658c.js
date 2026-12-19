/**
 * QMI8658C I²C acceleration, angular rate and die temperature model.
 * Inputs follow the MPU6050 model's ax/ay/az (g), gx/gy/gz (degrees/s)
 * and ambient temperature (°C), sampled at the configured output rate.
 * The model covers polled register reads and the SyncSample handshake.
 * It uses ideal samples without analog warm-up, noise or digital filtering.
 * FIFO, interrupts and the motion co-processor are outside this model.
 * https://www.qstcorp.com/upload/pdf/202210/13-52-27%20QMI8658C%20Datasheet%20Rev%20A%20%281%29.pdf
 */
import { registerDevice } from '../devices.js';
import { ambient } from '../world.js';
import { createI2CSlave, feedI2CSlave } from './i2c-slave.js';

const CTRL1 = 0x02;
const CTRL2 = 0x03;
const CTRL3 = 0x04;
const CTRL7 = 0x08;
const CTRL9 = 0x0a;
const CAL1_L = 0x0b;
const STATUSINT = 0x2d;
const STATUS0 = 0x2e;
const TEMP_L = 0x33;
const AZ_H = 0x3a;
const GZ_H = 0x40;
const RESET_RESULT = 0x4d;
const RESET = 0x60;
const RESET_NS = 15_000_000n;

const GYRO_RATES = [7174.4, 3587.2, 1793.6, 896.8, 448.4, 224.2, 112.1, 56.05, 28.025];
const ACCEL_RATES = [0, 0, 0, 1000, 500, 250, 125, 62.5, 31.25, 0, 0, 0, 128, 21, 11, 3];
const GYRO_LOCK_US = [2, 2, 4, 6, 12, 12, 12, 12, 12];
const ACCEL_LOCK_US = [0, 0, 0, 6, 12, 24, 48, 48, 48, 0, 0, 0, 40, 100, 200, 270];
const LOW = { vTh: 0, rTh: 50 };
const RELEASED = { vTh: 0, rTh: 1e9 };

const sampleWord = (value, units) => Math.min(32767, Math.max(-32768, Math.round(units * value)));

function clearSample(state) {
    state.available = false;
    state.lockAt = null;
    state.locked = false;
}

function resetRegisters(state, readyAt) {
    state.regs.fill(0);
    state.regs[0] = 0x05;
    state.sample.fill(0);
    state.nextSample = null;
    state.clockGated = true;
    state.commandDone = false;
    state.resetAt = readyAt;
    clearSample(state);
}

function resetInterface(state) {
    state.ptr = 0;
    state.powered = false;
    state.drives.sda = RELEASED;
    resetRegisters(state, 0n);
    state._i2c = createI2CSlave(state.handlers);
}

function sampleConfiguration(regs) {
    const sensors = regs[CTRL7] & 3;
    const gyro = (sensors & 2) !== 0;
    const rateCode = regs[gyro ? CTRL3 : CTRL2] & 0x0f;
    const rate = sensors && (gyro ? GYRO_RATES : ACCEL_RATES)[rateCode];
    const lockDelay = (gyro ? GYRO_LOCK_US : ACCEL_LOCK_US)[rateCode];
    return {period: rate ? BigInt(Math.round(1e9 / rate)) : null,
        lockDelay: lockDelay ? BigInt(lockDelay * 1000) : null};
}

function captureSample(part, state) {
    const {regs, sample} = state;
    const params = part.params || {};
    const accelScale = 16384 >> Math.min(3, (regs[CTRL2] >> 4) & 7);
    const gyroScale = 2048 >> ((regs[CTRL3] >> 4) & 7);
    sample[0] = sampleWord(ambient(part, 'temperature', 25), 256);
    sample[1] = regs[CTRL7] & 1 ? sampleWord(params.ax ?? 0, accelScale) : 0;
    sample[2] = regs[CTRL7] & 1 ? sampleWord(params.ay ?? 0, accelScale) : 0;
    sample[3] = regs[CTRL7] & 1 ? sampleWord(params.az ?? 1, accelScale) : 0;
    sample[4] = regs[CTRL7] & 2 ? sampleWord(params.gx ?? 0, gyroScale) : 0;
    sample[5] = regs[CTRL7] & 2 ? sampleWord(params.gy ?? 0, gyroScale) : 0;
    sample[6] = regs[CTRL7] & 2 ? sampleWord(params.gz ?? 0, gyroScale) : 0;
    state.available = true;
}

function advanceSample(part, state, time) {
    state.time = time;
    if (state.lockAt !== null && time >= state.lockAt) {
        state.locked = true;
        state.lockAt = null;
    }
    if (state.nextSample === null || time < state.nextSample) return;
    const {period} = sampleConfiguration(state.regs);
    const elapsed = time - state.nextSample;
    state.nextSample += ((elapsed / period) + 1n) * period;
    if (!state.locked && state.lockAt === null) captureSample(part, state);
}

function writeRegister(state, address, value) {
    const {regs, time} = state;
    if (address === RESET && value === 0xb0) {
        resetRegisters(state, time + RESET_NS);
        return;
    }
    if (time < state.resetAt || address < CTRL1 || address > 0x12) return;
    if (address === CTRL7 || address === CTRL2 || address === CTRL3) {
        if (regs[address] !== value) {
            regs[address] = value;
            const {period} = sampleConfiguration(regs);
            state.nextSample = period === null ? null : time + period;
            clearSample(state);
        }
        return;
    }
    regs[address] = value;
    if (address === CTRL9) {
        if (value === 0x12) {
            state.clockGated = !(regs[CAL1_L] & 1);
            state.commandDone = true;
        } else if (value === 0) state.commandDone = false;
    }
}

function readRegister(state, address) {
    const {regs} = state;
    if (address === RESET_RESULT) return state.time >= state.resetAt ? 0x80 : 0;
    if (address === STATUSINT) {
        const status = (state.commandDone ? 0x80 : 0) | (state.locked ? 2 : 0) | (state.available ? 1 : 0);
        if ((regs[CTRL7] & 0x80) && !state.clockGated && state.available && !state.locked && state.lockAt === null) {
            const {lockDelay} = sampleConfiguration(regs);
            if (lockDelay !== null) state.lockAt = state.time + lockDelay;
        }
        return status;
    }
    if (address === STATUS0) return state.available ? regs[CTRL7] & 3 : 0;
    if (address >= TEMP_L && address <= GZ_H) {
        const offset = address - TEMP_L;
        const value = (state.sample[offset >> 1] >> (8 * (offset & 1))) & 0xff;
        if ((regs[CTRL7] & 2 ? GZ_H : AZ_H) === address) clearSample(state);
        return value;
    }
    return regs[address];
}

export function registerQMI8658C() {
    registerDevice('qmi8658c', {
        terminals: ['vcc', 'gnd', 'sda', 'scl', 'sa0'],

        init() {
            const state = {drives: {sda: RELEASED}, regs: new Uint8Array(128), sample: new Int16Array(7),
                ptr: 0, first: false, time: 0n, powered: false, address: 0x6a};
            resetRegisters(state, 0n);
            const increment = () => {
                if (state.regs[CTRL1] & 0x40) state.ptr = (state.ptr + 1) & 0x7f;
            };
            state.handlers = {
                onAddress(address, rw) {
                    if (address !== state.address) return false;
                    state.first = rw === 0;
                    return true;
                },
                onWriteByte(value) {
                    if (state.first) {
                        state.ptr = value & 0x7f;
                        state.first = false;
                    } else {
                        writeRegister(state, state.ptr, value);
                        increment();
                    }
                },
                onReadByte() {
                    const value = readRegister(state, state.ptr);
                    increment();
                    return value;
                },
            };
            state._i2c = createI2CSlave(state.handlers);
            return state;
        },

        reset(part, state) {
            resetInterface(state);
        },

        update(part, state, read, time) {
            const supply = read('vcc');
            const powered = supply >= 1.7;
            if (!powered && state.powered) resetInterface(state);
            state.powered = powered;
            if (powered) advanceSample(part, state, time);
            const high = terminal => read(terminal) >= supply * 0.7;
            state.address = read.connected('sa0') ? (high('sa0') ? 0x6a : 0x6b)
                : (part.params?.address === 0x6b ? 0x6b : 0x6a);
            const drive = powered && feedI2CSlave(state._i2c, high('scl'), high('sda')) ? LOW : RELEASED;
            const changed = drive !== state.drives.sda;
            state.drives.sda = drive;
            return changed;
        },
    });
}
