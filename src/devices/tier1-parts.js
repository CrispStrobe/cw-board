import {shaftElectricalStep} from '../mechanical-shaft.js';
/**
 * Tier 1 parts from the target catalogue — the gap-closers.
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import { rose } from './edge-detect.js';
import { stepMotorVelocity, motorDirectionOf, advanceShaftAngle } from './dc-motor.js';
import { lightLevel } from '../world.js';
import { ambientSpectralShare } from '../optics.js';
import { photodiodeCurrent, solarCellParams, solarCellCurrent } from '../photo-junctions.js';

const R_OUT = 50;
// Input pins draw nothing here, on purpose. These models used to declare
// `ctx.conductance(pin, null, 1 / R_INPUT)` with R_INPUT = 1e6 — a call that
// names no second terminal, which stampTwoTerminal's air-leg guard declines,
// so it never stamped. 1 MOhm is not a CMOS input either (a 74HC draws 1 uA
// max). The ideal high-Z input IS the model, and GMIN keeps every pin a real
// node. See spec-updates/ideal-high-z-inputs.md.

export function registerTier1Parts() {

  // ─── Photodiode ───────────────────────────────────────────────────
  // Reverse-biased diode that generates current proportional to light.
  // In photoconductive mode: acts as a light-controlled current source.
  // Photocurrent in parallel with the photodiode's own junction
  // (photo-junctions.js): reverse-biased it is the light-proportional source
  // it always was; driven forward by its load it clamps at the junction's
  // open-circuit voltage instead of pushing a node past the supply.
  registerDevice('photodiode', {
    terminals: ['anode', 'cathode'],
    init() { return { drives: {}, _current: 0 }; },
    stamp(ctx, part, state) {
      if (!ctx.netFor('anode') || !ctx.netFor('cathode')) return;
      const iL = state._current;
      ctx.nonlinearCurrents('photo-junction', (read, scale) => {
        const [i, g] = photodiodeCurrent(iL * scale, read('anode') - read('cathode'));
        return {
          region: 'smooth',
          currents: new Map([['anode', i], ['cathode', -i]]),
          jacobian: new Map([
            ['anode', new Map([['anode', g], ['cathode', -g]])],
            ['cathode', new Map([['anode', -g], ['cathode', g]])],
          ]),
          residualOhms: 1e6,
        };
      });
    },
    update(part, state) {
      const light = lightLevel(part, 0);
      const iMax = part.params?.iMax ?? 0.001; // 1mA at full light
      const newCurrent = light * iMax;
      if (Math.abs(newCurrent - state._current) < 1e-7) return false;
      state._current = newCurrent;
      return true;
    },
  });

  // ─── LED photocurrent (solver-only) ───────────────────────────────
  // Added by BoardImpl._expandLedPhotocurrents across an LED that set
  // params.photoSensitivity (amps at full light): a light-proportional
  // current out of the anode, in parallel with the LED's own junction, which
  // is what clamps it in forward bias (the LED's photovoltaic open-circuit
  // voltage) — so, unlike the photodiode, it needs no junction of its own.
  // The light is the drawn LED's (`part.lightOf`), on the LDR control path.
  // Solver-only parts get no device state (the board initialises state for
  // drawn parts), so the current is evaluated at stamp time, which is also
  // what makes a setControl or a world change take effect in the same solve.
  // With params.ambientSpectrum the room light has a colour, and the LED sees
  // only the part of it shorter than its own wavelength (src/optics.js).
  const ledPhotoAmps = (part) => Math.max(0, lightLevel(part.lightOf ?? part, 0))
    * Number(part.params?.photoSensitivity ?? 0) * ambientSpectralShare(part.lightOf ?? part);
  registerDevice('led_photocurrent', {
    terminals: ['anode', 'cathode'],
    init() { return { drives: {} }; },
    stamp(ctx, part) {
      const i = ledPhotoAmps(part);
      if (!i) return;
      ctx.current('anode', i);
      ctx.current('cathode', -i);
    },
    branchCurrents(part) {
      const i = ledPhotoAmps(part);
      return new Map([['anode', i], ['cathode', -i]]);
    },
  });

  // ─── Soil moisture sensor ─────────────────────────────────────────
  // Resistance between probes varies with moisture (like a resistive sensor).
  // Dry = high R, wet = low R. Also has analog output pin (voltage divider).
  registerDevice('soil_moisture', {
    terminals: ['vcc', 'gnd', 'out'],
    init(part) {
      const moisture = part.params?.moisture ?? 0;
      const vOut = 5.0 * (1 - moisture); // dry = high voltage, wet = low
      return { drives: { out: { vTh: vOut, rTh: R_OUT } }, _moisture: moisture };
    },
    stamp(ctx) { /* output via state.drives */ },
    update(part, state, read) {
      const moisture = part.params?.moisture ?? 0;
      if (Math.abs(moisture - state._moisture) < 0.01) return false;
      const vcc = read('vcc') || 5.0;
      state._moisture = moisture;
      state.drives.out = { vTh: vcc * (1 - moisture), rTh: R_OUT };
      return true;
    },
  });

  // ELEGOO-style three-pin water-level board. Approximate its loaded
  // analog output with a divider between the actual supply terminals.
  registerDevice('water_level_probe', {
    terminals: ['vcc', 'gnd', 'out'],
    stamp(ctx, part) {
      if (!ctx.netFor('vcc') || !ctx.netFor('gnd')) return;
      const wetness = part.params?.wetness ?? 0;
      // The kit specifies a maximum 4.2 V signal at 5 V. Wetness describes
      // the simulated response across that range, independent of depth units.
      const ratio = Number.isFinite(wetness) ? Math.min(100, Math.max(0, wetness)) * 0.0084 : 0;
      const outputConductance = 1 / 1000;
      ctx.conductance('out', 'gnd', (1 - ratio) * outputConductance);
      if (ratio > 0) ctx.conductance('vcc', 'out', ratio * outputConductance);
    },
  });

  // ─── Relay DPDT ───────────────────────────────────────────────────
  // Double-pole double-throw: two independent SPDT switches controlled by one coil.
  registerDevice('relay_dpdt', {
    terminals: ['coil_a', 'coil_b', 'com1', 'nc1', 'no1', 'com2', 'nc2', 'no2'],
    init() { return { drives: {}, energized: false, _pendingState: null }; },
    // A board reset is a new run from rest: the coil starts unpowered, so the
    // armature drops out, and a pending switch's deadline (an instant of the
    // previous run) is dropped with it. Kept, the contacts started the new run
    // already closed, or a pending pull-in waited for the old deadline.
    reset(part, state) { state.energized = false; state._pendingState = null; },
    stamp(ctx, part, state) {
      const coilR = part.params?.coilR ?? 200;
      ctx.conductance('coil_a', 'coil_b', 1 / coilR);
      const rContact = 0.1;
      const rOpen = 1e9;
      if (state.energized) {
        ctx.conductance('com1', 'no1', 1 / rContact);
        ctx.conductance('com1', 'nc1', 1 / rOpen);
        ctx.conductance('com2', 'no2', 1 / rContact);
        ctx.conductance('com2', 'nc2', 1 / rOpen);
      } else {
        ctx.conductance('com1', 'nc1', 1 / rContact);
        ctx.conductance('com1', 'no1', 1 / rOpen);
        ctx.conductance('com2', 'nc2', 1 / rContact);
        ctx.conductance('com2', 'no2', 1 / rOpen);
      }
    },
    update(part, state, read, tNs) {
      const pullInV = part.params?.pullInV ?? 3.7;
      const dropOutV = part.params?.dropOutV ?? 1.5;
      const switchTimeMs = part.params?.switchTimeMs ?? 5;
      const switchTimeNs = BigInt(Math.round(switchTimeMs * 1e6));
      const vCoil = Math.abs(read('coil_a') - read('coil_b'));
      let target = state.energized;
      if (vCoil > pullInV) target = true;
      else if (vCoil < dropOutV) target = false;
      if (target === state.energized && !state._pendingState) return false;
      if (target !== state.energized && !state._pendingState) {
        if (switchTimeNs === 0n) { state.energized = target; return true; }
        state._pendingState = { target, deadlineNs: tNs + switchTimeNs };
        return false;
      }
      if (state._pendingState && state._pendingState.target !== target) {
        state._pendingState = null; return false;
      }
      if (state._pendingState && tNs >= state._pendingState.deadlineNs) {
        state.energized = state._pendingState.target;
        state._pendingState = null;
        return true;
      }
      return false;
    },
  });

  // ─── Solar cell ───────────────────────────────────────────────────
  // Single-diode photovoltaic model (photo-junctions.js solarCellCurrent):
  // photocurrent ∝ light in parallel with the cell junction(s) and a shunt
  // resistance, behind a series resistance. It used to be a straight line —
  // voc·light behind a fixed rInternal, referenced to ground rather than to
  // its own neg lead — so there was no knee, no fill factor and no
  // maximum-power point, and Voc fell linearly with light.
  registerDevice('solar_cell', {
    terminals: ['pos', 'neg'],
    init(part) {
      return { drives: {}, _light: lightLevel(part, 1.0) };
    },
    stamp(ctx, part, state) {
      if (!ctx.netFor('pos') || !ctx.netFor('neg')) return;
      const p = solarCellParams(part.params ?? {});
      const iph = p.iph * state._light;
      ctx.nonlinearCurrents('solar-cell', (read, scale) => {
        const [i, g] = solarCellCurrent(read('pos') - read('neg'), iph * scale, p);
        return {
          region: 'smooth',
          currents: new Map([['pos', i], ['neg', -i]]),
          jacobian: new Map([
            ['pos', new Map([['pos', g], ['neg', -g]])],
            ['neg', new Map([['pos', -g], ['neg', g]])],
          ]),
          residualOhms: 1e3,
        };
      });
    },
    update(part, state) {
      const light = lightLevel(part, 1.0);
      if (Math.abs(light - state._light) < 0.01) return false;
      state._light = light;
      return true;
    },
  });

  // ─── Gearmotor ───────────────────────────────────────────────────
  // DC motor with gear ratio: output speed = motor speed / ratio.
  // SIGNED like dc_motor (Lite task B14): `velocity` is the rotor's signed
  // angular velocity, + forward (current a -> b), - reverse, stepped by the
  // dc_motor's own stepMotorVelocity; `omega` and `outputRpm` stay speeds
  // (magnitudes), `direction` is what the `direction of motor` reporter reads.
  // Until 2026-10 omega was clamped at 0, so a gearmotor driven backwards
  // (an L293D in reverse) sat still.
  const gearmotorInitialState = () => ({ drives: {}, velocity: 0, omega: 0, outputRpm: 0, direction: 'stopped', angle: 0, _angleAtSec: 0, _lastTNs: 0n });
  registerDevice('gearmotor', {
    terminals: ['a', 'b'],
    init() { return gearmotorInitialState(); },
    // A board reset is a new run from rest, as for dc_motor: the rotor stops
    // and the integrator's clock restarts with the board's. Kept, the rotor
    // span on at its old speed from t = 0, and `_angleAtSec` (seconds of the
    // previous run) lay in the future, so motorShaftAngle froze the shaft
    // until board time caught up with it.
    reset(part, state) { Object.assign(state, gearmotorInitialState()); },
    stamp(ctx, part, state) {
      const R = part.params?.windingR ?? 10;
      const kV = part.params?.kV ?? 0.01;
      // dc_motor's stamp: back-EMF (kV x signed velocity, + at a) behind the
      // winding resistance. This model's own Norton pair had the EMF INVERTED
      // (the bug dc_motor shed earlier, test/referenced-drives.test.mjs): an
      // open-circuit motor braked itself, a driven one ran at ~40 % of V/kV,
      // and once signed, a coasting rotor that reached 0 crept into reverse.
      ctx.theveninBetween('a', 'b', kV * state.velocity, R);
    },
    update(part, state, read, tNs) {
      if (shaftElectricalStep(part, state, read, tNs)) return false;
      const R = part.params?.windingR ?? 10;
      const kV = part.params?.kV ?? 0.01;
      const kT = part.params?.kT ?? kV;
      const J = part.params?.J ?? 0.001;
      const ratio = part.params?.gearRatio ?? 48;
      if (state._lastTNs === 0n) { state._lastTNs = tNs; return false; }
      const dtSec = Number(tNs - state._lastTNs) / 1e9;
      state._lastTNs = tNs;
      if (dtSec <= 0) return false;
      const v0 = state.velocity;
      const current = (read('a') - read('b') - kV * v0) / R;
      const v1 = stepMotorVelocity(v0, kT * current, 0, J, dtSec);
      state.velocity = v1;
      state.omega = Math.abs(v1);
      state.direction = motorDirectionOf(v1);
      advanceShaftAngle(state, v0, v1, dtSec, Number(tNs) / 1e9);
      state.outputRpm = (state.omega * 60 / (2 * Math.PI)) / ratio;
      return Math.abs(v1 - v0) > 0.1;
    },
  });

  // ─── 74HC75: 4-bit level-triggered latch ──────────────────────────
  // Transparent when enable HIGH, latches on falling edge of enable.
  //
  // BOTH outputs. The real DIP16 brings out Q and /Q for all four bits —
  // that is what fills a sixteen-pin package for a four-bit latch — and
  // this modelled Q only, so four of the chip's pins could be wired on a
  // board and reached by nothing in the app. Naming follows the 74HC73
  // and '74 next door: q_bar, not qn.
  registerDevice('74hc75', {
    terminals: ['1d', '2d', '3d', '4d', '1e', '2e',
                '1q', '2q', '3q', '4q',
                '1q_bar', '2q_bar', '3q_bar', '4q_bar', 'vcc', 'gnd'],
    init() {
      return {
        drives: { '1q': { vTh: 0, rTh: R_OUT }, '2q': { vTh: 0, rTh: R_OUT },
                  '3q': { vTh: 0, rTh: R_OUT }, '4q': { vTh: 0, rTh: R_OUT },
                  '1q_bar': { vTh: 0, rTh: R_OUT }, '2q_bar': { vTh: 0, rTh: R_OUT },
                  '3q_bar': { vTh: 0, rTh: R_OUT }, '4q_bar': { vTh: 0, rTh: R_OUT } },
        _latch: [0, 0, 0, 0],
        _lastEn: [false, false],
      };
    },
    update(part, state, read) {
      const vcc = read('vcc') || 5.0;
      const threshold = vcc * 0.5;
      let changed = false;
      // Enable 1 controls bits 1,2; Enable 2 controls bits 3,4
      const en1 = read('1e') > threshold;
      const en2 = read('2e') > threshold;
      // Level-triggered: transparent while enable HIGH
      const bits = [read('1d') > threshold ? 1 : 0, read('2d') > threshold ? 1 : 0,
                    read('3d') > threshold ? 1 : 0, read('4d') > threshold ? 1 : 0];
      for (let i = 0; i < 2; i++) {
        if (en1) { if (bits[i] !== state._latch[i]) { state._latch[i] = bits[i]; changed = true; } }
      }
      for (let i = 2; i < 4; i++) {
        if (en2) { if (bits[i] !== state._latch[i]) { state._latch[i] = bits[i]; changed = true; } }
      }
      state._lastEn = [en1, en2];
      // Reconcile every pass rather than only when the latch moves. The old
      // form wrote the drives inside `if (changed)`, which was harmless while
      // init's zeros matched a zero latch — but /Q starts HIGH, so a
      // conditional write would leave all four inverted outputs stuck low
      // until the first bit happened to change.
      for (let i = 0; i < 4; i++) {
        const q = state._latch[i] ? vcc : 0;
        const qb = state._latch[i] ? 0 : vcc;
        if (state.drives[`${i + 1}q`].vTh !== q) {
          state.drives[`${i + 1}q`] = { vTh: q, rTh: R_OUT };
          changed = true;
        }
        if (state.drives[`${i + 1}q_bar`].vTh !== qb) {
          state.drives[`${i + 1}q_bar`] = { vTh: qb, rTh: R_OUT };
          changed = true;
        }
      }
      return changed;
    },
  });

  // ─── 74HC283: 4-bit binary full adder ─────────────────────────────
  // A0-A3 + B0-B3 + Cin → S0-S3 + Cout. Purely combinational.
  registerDevice('74hc283', {
    terminals: ['a0','a1','a2','a3','b0','b1','b2','b3','cin','s0','s1','s2','s3','cout','vcc','gnd'],
    init() {
      return { drives: { s0:{vTh:0,rTh:R_OUT}, s1:{vTh:0,rTh:R_OUT},
                         s2:{vTh:0,rTh:R_OUT}, s3:{vTh:0,rTh:R_OUT}, cout:{vTh:0,rTh:R_OUT} } };
    },
    update(part, state, read) {
      const vcc = read('vcc') || 5.0;
      const t = vcc * 0.5;
      const a = (read('a0')>t?1:0)|(read('a1')>t?2:0)|(read('a2')>t?4:0)|(read('a3')>t?8:0);
      const b = (read('b0')>t?1:0)|(read('b1')>t?2:0)|(read('b2')>t?4:0)|(read('b3')>t?8:0);
      const cin = read('cin') > t ? 1 : 0;
      const sum = a + b + cin;
      const s = sum & 0xF;
      const cout = (sum >> 4) & 1;
      let changed = false;
      for (let i = 0; i < 4; i++) {
        const bit = (s >> i) & 1;
        const d = { vTh: bit ? vcc : 0, rTh: R_OUT };
        if ((state.drives[`s${i}`]?.vTh ?? -1) !== d.vTh) { state.drives[`s${i}`] = d; changed = true; }
      }
      const cd = { vTh: cout ? vcc : 0, rTh: R_OUT };
      if ((state.drives.cout?.vTh ?? -1) !== cd.vTh) { state.drives.cout = cd; changed = true; }
      return changed;
    },
  });

  // ─── Header (passive connector) ──────────────────────────────────
  // Just terminal pairs — no electrical behavior, purely a wiring helper.
  registerDevice('header', {
    terminals: ['p1','p2','p3','p4','p5','p6','p7','p8'],
    init() { return { drives: {} }; },
    stamp() { /* purely passive — terminals only */ },
    update() { return false; },
  });

  // ─── USB-A connector ──────────────────────────────────────────────
  // 5V power + data lines. Power modeled as a voltage source.
  registerDevice('usb_a', {
    terminals: ['vbus', 'dm', 'dp', 'gnd'],
    init() { return { drives: { vbus: { vTh: 5.0, rTh: 0.5 } } }; },
    update() { return false; },
  });

  // ─── IR remote transmitter ────────────────────────────────────────
  // Modulated IR LED. Electrically an LED; state tracks protocol data.
  registerDevice('ir_remote', {
    terminals: ['anode', 'cathode'],
    init() { return { drives: {}, transmitting: false }; },
    stamp(ctx) { ctx.conductance('anode', 'cathode', 1 / 110); },
    update(part, state, read) {
      const v = read('anode') - read('cathode');
      const newTx = v > 1.0;
      if (newTx === state.transmitting) return false;
      state.transmitting = newTx;
      return false;
    },
  });

  // ─── Clock display (TM1637-style 4-digit 7-segment) ───────────────
  // 2-wire serial interface (CLK + DIO). Stores 4 digits + colon state.
  registerDevice('clock_display', {
    terminals: ['clk', 'dio', 'vcc', 'gnd'],
    init() {
      return { drives: {}, digits: [0, 0, 0, 0], colon: false,
               _bitCount: 0, _byte: 0 }; // _lastClk: primed (edge-detect.js)
    },
    update(part, state, read) {
      // Simplified TM1637 protocol: clock in bytes, decode as segment data
      const vcc = read('vcc') || 5.0;
      const threshold = vcc * 0.5;
      const clk = read('clk') > threshold;
      const dio = read('dio') > threshold;

      if (rose(state, '_lastClk', clk, read)) {
        // Rising clock edge: sample DIO
        state._byte = (state._byte << 1) | (dio ? 1 : 0);
        state._bitCount++;
        if (state._bitCount >= 8) {
          // Got a byte — simplified: treat as digit data
          const idx = Math.min(3, Math.floor(state._bitCount / 8) - 1);
          state.digits[idx] = state._byte & 0x7F;
          state.colon = !!(state._byte & 0x80);
          state._byte = 0;
          state._bitCount = 0;
        }
      }
      return false; // display state only, no electrical change
    },
  });
}
