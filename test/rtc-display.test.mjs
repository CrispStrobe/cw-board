// DS1307, DS3231 and MAX7219 goldens. The RTC harness is an open-drain I2C
// master as the AT24C02 test; the matrix harness is LedControl's exact
// packet discipline (16 bits, latch on LOAD rising).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerRtcDisplay } from '../src/devices/rtc-display.js';

registerRtcDisplay();

const V = { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] };
const G = { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] };
const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });

function rtcRig(kind, params = {}) {
    const batteryBacked = kind === 'ds1307';
    const board = new BoardImpl(5.0);
    board.setNetlist([V, G,
        ...(batteryBacked ? [{ id: 'R3', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] }] : []),
        { id: 'R1', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
        { id: 'R2', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
        { id: 'U1', kind, params, terminals: ['vcc', 'gnd', 'sda', 'scl', ...(batteryBacked ? ['sqw'] : [])] },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: ['P1.0', 'P1.1', ...(batteryBacked ? ['P1.2'] : [])] },
    ], [
        net('nv', ['VCC', 'vcc'], ['R1', 'a'], ['R2', 'a'], ...(batteryBacked ? [['R3', 'a']] : [['U1', 'vcc']])),
        ...(batteryBacked ? [net('rtcPower', ['MCU', 'P1.2'], ['U1', 'vcc']),
            net('squareWave', ['U1', 'sqw'], ['R3', 'b'])] : []),
        net('ng', ['GND', 'gnd'], ['U1', 'gnd']),
        net('nscl', ['MCU', 'P1.0'], ['R1', 'b'], ['U1', 'scl']),
        net('nsda', ['MCU', 'P1.1'], ['R2', 'b'], ['U1', 'sda']),
    ]);
    let t = 0n;
    const tick = () => { t += 5_000n; board.advanceTo(t); };
    const scl = (h) => { board.setPin('P1.0', 'opendrain', h); tick(); };
    const sda = (h) => { board.setPin('P1.1', 'opendrain', h); tick(); };
    const sdaRead = () => board.readAnalog('P1.1') > 2.5;
    const start = () => { sda(true); scl(true); sda(false); scl(false); };
    const stop = () => { sda(false); scl(true); sda(true); };
    const wByte = (b) => {
        for (let i = 7; i >= 0; i--) { sda(!!((b >> i) & 1)); scl(true); scl(false); }
        sda(true); scl(true); const ack = !sdaRead(); scl(false);
        return ack;
    };
    const rByte = (ack) => {
        sda(true);
        let v = 0;
        for (let i = 7; i >= 0; i--) { scl(true); if (sdaRead()) v |= 1 << i; scl(false); }
        sda(!ack); scl(true); scl(false); sda(true);
        return v;
    };
    const beginRead = reg => {
        start(); assert.ok(wByte(0xd0)); assert.ok(wByte(reg));
        start(); assert.ok(wByte(0xd1));
    };
    const readRegs = (reg, n) => {
        beginRead(reg);
        const out = [];
        for (let i = 0; i < n; i++) out.push(rByte(i < n - 1));
        stop();
        return out;
    };
    const writeRegs = (reg, bytes) => {
        start(); assert.ok(wByte(0xd0)); assert.ok(wByte(reg));
        for (const b of bytes) assert.ok(wByte(b));
        stop();
    };
    const advanceNs = ns => { t += ns; board.advanceTo(t); };
    const advance = ms => advanceNs(BigInt(ms) * 1_000_000n);
    const power = enabled => { board.setPin('P1.2', 'pushpull', enabled); tick(); };
    if (batteryBacked) power(true);
    return { board, readRegs, writeRegs, advance, advanceNs, start, stop, wByte, rByte, beginRead, power };
}

describe('DS3231', () => {
    it('keeps BCD time from power-on; register pointer wraps', () => {
        const r = rtcRig('ds3231');
        r.writeRegs(0x00, [0x30, 0x59, 0x23]);   // 23:59:30, 24h mode
        r.advance(31_000);
        const [sec, min, hour, , date] = r.readRegs(0x00, 5);
        assert.equal(sec, 0x01);
        assert.equal(min, 0x00);
        assert.equal(hour, 0x00, 'midnight rolled');
        assert.equal(date, 0x02, 'date advanced');
    });

    it('OSF powers up set and clears only when written zero — the lostPower dance', () => {
        const r = rtcRig('ds3231');
        assert.equal(r.readRegs(0x0f, 1)[0] & 0x80, 0x80, 'OSF set at power-on');
        r.writeRegs(0x0f, [0x00]);
        assert.equal(r.readRegs(0x0f, 1)[0] & 0x80, 0x00, 'cleared by writing zero');
    });

    it('temperature registers encode quarter degrees', () => {
        const r = rtcRig('ds3231', { temperature: 26.75 });
        const [msb, lsb] = r.readRegs(0x11, 2);
        assert.equal(msb, 26);
        assert.equal(lsb >> 6, 3, '0.75 °C = three quarters');
    });
});

describe('DS1307', () => {
    it('starts halted and rolls from 11:59:59 PM into leap day in 12-hour mode', () => {
        const r = rtcRig('ds1307');
        r.advance(2000);
        assert.deepEqual(r.readRegs(0, 7), [0x80, 0, 0, 1, 1, 1, 0]);
        r.writeRegs(0, [0x59, 0x59, 0x71, 3, 0x28, 2, 0x24]);
        r.advance(1000);
        assert.deepEqual(r.readRegs(0, 7), [0, 0, 0x52, 4, 0x29, 2, 0x24]);
        r.writeRegs(0, [0x80]);
        r.advance(2000);
        assert.equal(r.readRegs(0, 1)[0], 0x80);
    });

    it('keeps the I2C START snapshot across a midnight rollover', () => {
        const r = rtcRig('ds1307');
        r.writeRegs(0, [0x59, 0x59, 0x23, 3, 0x28, 2, 0x24]);
        r.beginRead(0);
        r.advance(1000);
        assert.equal(r.rByte(true), 0x59);
        assert.equal(r.rByte(true), 0x59);
        assert.equal(r.rByte(false), 0x23);
        r.stop();
        assert.deepEqual(r.readRegs(0, 5), [0, 0, 0, 4, 0x29]);
    });

    it('wraps the SRAM address and preserves time and RAM on battery backup', () => {
        const r = rtcRig('ds1307');
        r.writeRegs(0x3f, [0x42, 0x01]);
        r.writeRegs(0x08, [0xa5]);
        assert.deepEqual(r.readRegs(0x3f, 2), [0x42, 0x01]);
        r.power(false);
        r.start();
        assert.equal(r.wByte(0xd0), false);
        r.stop();
        r.advance(2000);
        r.power(true);
        assert.equal(r.readRegs(0, 1)[0], 0x03);
        assert.equal(r.readRegs(0x08, 1)[0], 0xa5);
        assert.equal(r.readRegs(0x3f, 1)[0], 0x42);
    });

    it('drives an open-drain square wave and masks reserved control bits', () => {
        const r = rtcRig('ds1307');
        const high = () => r.board.nodeVoltage('squareWave') > 2.5;
        assert.equal(high(), false);
        r.writeRegs(7, [0xec]);
        assert.equal(r.readRegs(7, 1)[0], 0x80);
        assert.equal(high(), true);
        r.writeRegs(7, [0x10]);
        r.writeRegs(0, [0]);
        assert.equal(high(), false);
        r.advance(500);
        assert.equal(high(), true);
        r.advance(500);
        assert.equal(high(), false);
        assert.equal(r.readRegs(0, 1)[0], 1);
    });

    it('schedules the faster square waves at their fractional nanosecond periods', () => {
        const r = rtcRig('ds1307');
        const state = r.board.getDeviceState('U1');
        const high = () => r.board.nodeVoltage('squareWave') > 2.5;
        r.writeRegs(0, [0]);
        for (const [mode, frequency] of [[0x11, 4096n], [0x12, 8192n], [0x13, 32768n]]) {
            r.writeRegs(7, [mode]);
            const edge = state._wakeNs;
            const level = high();
            r.advanceNs(edge - r.board.getTime() - 1n);
            assert.equal(high(), level);
            r.advanceNs(1n);
            assert.equal(high(), !level);
            const halfPeriod = 1_000_000_000n / (2n * frequency);
            const spacing = state._wakeNs - edge;
            assert.ok(spacing === halfPeriod || spacing === halfPeriod + 1n);
        }
    });
});

describe('MAX7219', () => {
    function rig(chips = ['U1']) {
        const board = new BoardImpl(5.0);
        const cascaded = chips.includes('U2');
        board.setNetlist([V, G,
            ...chips.map(id => ({ id, kind: 'max7219', params: {}, terminals: ['vcc', 'gnd', 'din', 'clk', 'cs', 'dout'] })),
            { id: 'MCU', kind: 'mcu', params: {}, terminals: ['P1.0', 'P1.1', 'P1.2', 'P1.3'] },
        ], [
            net('nv', ['VCC', 'vcc'], ...chips.map(id => [id, 'vcc'])),
            net('ng', ['GND', 'gnd'], ...chips.map(id => [id, 'gnd'])),
            net('nd', ['MCU', 'P1.0'], ['U1', 'din']),
            net('nk', ['MCU', 'P1.1'], ...chips.map(id => [id, 'clk'])),
            net('nc', ['MCU', 'P1.2'], ...chips.map(id => [id, 'cs'])),
            net('cascade', ['U1', 'dout'], cascaded ? ['U2', 'din'] : ['MCU', 'P1.3']),
        ]);
        board.setPower(true);
        let t = 0n;
        const tick = () => { t += 2_000n; board.advanceTo(t); };
        const pin = (p, h) => { board.setPin(p, 'pushpull', h); tick(); };
        // Hold LOAD low for all words, with the farthest destination first.
        const packet = (...words) => {
            pin('P1.2', false);
            for (const word of words) {
                for (let i = 15; i >= 0; i--) {
                    pin('P1.1', false);
                    pin('P1.0', !!((word >> i) & 1));
                    pin('P1.1', true);
                }
            }
            pin('P1.1', false);
            pin('P1.2', true);
        };
        return { board, pin, packet, st: (id = 'U1') => board.getDeviceState(id) };
    }

    it('digit packets land in the framebuffer; shutdown gates the display', () => {
        const m = rig();
        assert.equal(m.st().shutdown, true, 'datasheet power-on state');
        m.packet(0x0c01);                         // leave shutdown
        m.packet(0x0b07);                         // scan all
        m.packet(0x01aa);                         // row 0
        m.packet(0x0855);                         // row 7
        const s = m.st();
        assert.equal(s.shutdown, false);
        assert.equal(s.digits[0], 0xaa);
        assert.equal(s.digits[7], 0x55);
        m.packet(0x00ff);                         // the no-op filler
        assert.equal(m.st().digits[0], 0xaa, 'no-op writes nothing');
    });

    it('DOUT presents DIN from clock 1 on falling edge 16, even with LOAD high', () => {
        const m = rig();
        const dout = () => m.board.nodeVoltage('cascade') > 2.5;
        m.pin('P1.2', true);
        for (let clock = 1; clock <= 17; clock++) {
            m.pin('P1.0', clock === 1);
            m.pin('P1.1', true);
            assert.equal(dout(), clock === 17, `DOUT during rising edge ${clock}`);
            m.pin('P1.1', false);
            assert.equal(dout(), clock === 16, `DOUT after falling edge ${clock}`);
        }
    });

    for (const chips of [['U1', 'U2'], ['U2', 'U1']]) {
        it(`latches both words on a shared LOAD with model order ${chips.join(', ')}`, () => {
            const m = rig(chips);
            m.packet(0x0c01, 0x0c01);
            assert.equal(m.st('U1').shutdown, false);
            assert.equal(m.st('U2').shutdown, false);
            m.packet(0x0155, 0x01aa);
            assert.equal(m.st('U1').digits[0], 0xaa);
            assert.equal(m.st('U2').digits[0], 0x55);
            m.packet(0x08a3, 0x00ff);
            m.packet(0x00ff, 0x080f);
            assert.equal(m.st('U1').digits[7], 0x0f);
            assert.equal(m.st('U2').digits[7], 0xa3);
        });
    }
});
