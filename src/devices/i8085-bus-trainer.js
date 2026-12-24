// SPDX-License-Identifier: MIT
import {registerDevice} from '../devices.js';
import {I8085Machine} from '../i8085.js';

const SUPPLY = 5;
const MONITOR_PORT = 0x42;
const AD = Array.from({length: 8}, (_, bit) => 'AD' + bit);
const A_HIGH = Array.from({length: 8}, (_, bit) => 'A' + (bit + 8));
const LATCH = Array.from({length: 8}, (_, bit) => 'LA' + bit);
const INPUTS = ['RUN', 'IN0', 'RST75', 'TRAP'];
export const I8085_BUS_TERMINALS = [
  ...AD, ...A_HIGH, 'ALE', 'RDb', 'WRb', 'IOM', ...LATCH, ...INPUTS,
  'OUT0', 'OUT1', '5v', 'gnd'
];

function instructionPeriod(part) {
  const hz = part.params?.instructionHz ?? 40;
  if (!Number.isFinite(hz) || hz < 1 || hz > 1000) {
    throw new RangeError('8085 bus trainer instructionHz must be a number from 1 to 1000');
  }
  return BigInt(Math.round(1e9 / hz));
}

function resetState(state) {
  state.machine = new I8085Machine();
  state.inputs = {};
  state.phase = 'idle';
  state.instruction = null;
  state.request = null;
  state.reply = null;
  state._wakeNs = null;
}

function readByte(read, pins, ground) {
  return pins.reduce((byte, pin, bit) => byte | (Number(read(pin) - ground >= SUPPLY / 2) << bit), 0);
}

function drive(state, pin, high) {
  const previous = state.drives[pin];
  if (high === null) {
    if (!previous) return false;
    delete state.drives[pin];
    return true;
  }
  const vTh = high ? SUPPLY : 0;
  if (previous?.vTh === vTh) return false;
  state.drives[pin] = {vTh, rTh: 35};
  return true;
}

function publishBus(state) {
  const request = state.request;
  const strobe = state.phase === 'strobe';
  const addressPhase = state.phase === 'address' || state.phase === 'hold';
  // During a read the CPU releases AD. Placed SRAM drives the read byte.
  const ad = addressPhase ? request.address : request?.rw === 'w' ? request.data : null;
  const out = state.machine.ioOutputs[MONITOR_PORT];
  let changed = false;
  for (const [pin, level] of [
    ['ALE', state.phase === 'address'], ['RDb', !(strobe && request.rw === 'r')],
    ['WRb', !(strobe && request.rw === 'w')], ['IOM', request?.kind === 'io'],
    ['OUT0', out & 1], ['OUT1', out & 2]
  ]) {
    if (drive(state, pin, level)) changed = true;
  }
  for (let bit = 0; bit < 8; bit++) {
    if (drive(state, AD[bit], ad === null ? null : ad & (1 << bit))) changed = true;
    if (drive(state, A_HIGH[bit], (request?.address ?? 0) & (1 << (bit + 8)))) changed = true;
  }
  return changed;
}

function queueTransfer(state, transfer, timeNs, period) {
  if (!transfer.done) {
    state.request = transfer.value;
    state.phase = 'address';
    state._wakeNs = timeNs + period / 32n;
    return;
  }
  state.instruction = null;
  state.request = null;
  state.reply = null;
  state.phase = 'idle';
  state._wakeNs = state.machine.halted && !state.machine.canAcceptInterrupt() ? null : state.instructionStarted + period;
  for (const log of [state.machine.memWrites, state.machine.ioWrites, state.machine.busTrace, state.machine.interruptLog]) {
    if (log.length > 256) log.splice(0, log.length - 256);
  }
}

function advanceTransfer(state, read, ground, timeNs, period) {
  switch (state.phase) {
    case 'idle':
      state.instruction = state.machine.busInstruction();
      state.instructionStarted = timeNs;
      queueTransfer(state, state.instruction.next(), timeNs, period);
      return;
    case 'address':
      state.phase = 'hold';
      break;
    case 'hold':
      state.phase = 'strobe';
      break;
    case 'strobe': {
      const {kind, rw, data} = state.request;
      const addressLow = readByte(read, LATCH, ground);
      state.reply = {
        addressLow,
        data: kind === 'io' ? state.machine.accessPort(rw, addressLow, data) : readByte(read, AD, ground)
      };
      // Keep address and write data stable while /WE rises. SRAM commits on
      // this edge and releases any previous read before the next ALE pulse.
      state.phase = 'release';
      break;
    }
    case 'release':
      queueTransfer(state, state.instruction.next(state.reply), timeNs, period);
      return;
  }
  state._wakeNs = timeNs + period / 32n;
}

export function registerI8085BusTrainer() {
  registerDevice('i8085-bus-trainer', {
    terminals: I8085_BUS_TERMINALS,
    automaticSupplyFallbackTerminals: new Set(['5v']),
    vcc: SUPPLY,
    init(part) {
      instructionPeriod(part);
      const state = {drives: {'5v': {vTh: SUPPLY, rTh: 0.1}, gnd: {vTh: 0, rTh: 0.1}}};
      resetState(state);
      publishBus(state);
      return state;
    },
    reset(part, state) {
      resetState(state);
      publishBus(state);
    },
    stamp(ctx) {
      for (const pin of [...INPUTS, ...LATCH]) ctx.conductance(pin, 'gnd', 1 / 33000);
    },
    update(part, state, read, timeNs) {
      const ground = read('gnd');
      const levels = Object.fromEntries(INPUTS.map(pin => [pin, read(pin) - ground >= SUPPLY / 2]));
      const period = instructionPeriod(part);

      if (levels.RUN !== Boolean(state.inputs.RUN)) {
        if (levels.RUN) {
          resetState(state);
          state._wakeNs = timeNs + period;
        } else {
          state.instruction = null;
          state.request = null;
          state.reply = null;
          state.phase = 'idle';
          state._wakeNs = null;
        }
      }
      if (levels.RUN) {
        if (levels.TRAP && !state.inputs.TRAP) state.machine.raiseInterrupt('trap');
        if (levels.RST75 && !state.inputs.RST75) state.machine.raiseInterrupt('rst75');
        state.machine.ioInputs[MONITOR_PORT] = Number(levels.IN0);
        if (state.machine.canAcceptInterrupt()) state._wakeNs ??= timeNs + period;
      }
      state.inputs = levels;
      if (state._wakeNs !== null && timeNs >= state._wakeNs) {
        // An edit to the rate takes effect on the next instruction. It
        // cannot shorten an address or write hold that is already underway.
        if (state.phase === 'idle') state.instructionPeriod = period;
        advanceTransfer(state, read, ground, timeNs, state.instructionPeriod);
      }
      return publishBus(state);
    }
  });
}
