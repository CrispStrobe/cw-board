// SPDX-License-Identifier: MIT
// Slow, instruction-level trainer modules. Board owns the clock and wire
// voltages. These headers expose the lesson I/O, not the CPU package pins.
import {registerDevice} from '../devices.js';
import {Cdp1802Machine} from '../cdp1802.js';
import {I8085Machine} from '../i8085.js';
import {M6809Trainer, M6809_TRAINER} from '../m6809-trainer.js';

const SUPPLY = 5;
const TRACE_WINDOW = 256;
const I8085_PORT = 0x42;
const PIA = 'pia1';
const M6809_CONFIG = {
  ...M6809_TRAINER,
  chips: [...M6809_TRAINER.chips, {kind: 'pia', name: PIA, at: 0xa010}]
};

function programBytes(part, fallback, capacity) {
  const program = part.params?.program ?? fallback;
  if (!Array.isArray(program) || !program.length || program.length > capacity ||
      Array.from(program).some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new RangeError(part.kind + ' program must contain 1..' + capacity + ' bytes');
  }
  return program;
}

function instructionPeriod(part) {
  const hz = part.params?.instructionHz ?? 20;
  if (!Number.isFinite(hz) || hz < 1 || hz > 1000) {
    throw new RangeError(part.kind + ' instructionHz must be a number from 1 to 1000');
  }
  return BigInt(Math.round(1e9 / hz));
}

function keepRecent(entries, capacity = TRACE_WINDOW) {
  if (entries.length > capacity) entries.splice(0, entries.length - capacity);
}

function drive(driveMap, pin, level) {
  const previous = driveMap[pin];
  if (level === null) {
    if (!previous) return false;
    delete driveMap[pin];
    return true;
  }
  const vTh = level ? SUPPLY : 0;
  if (previous?.vTh === vTh) return false;
  driveMap[pin] = {vTh, rTh: 35};
  return true;
}

function install(part, state, model) {
  const period = instructionPeriod(part);
  const machine = model.create(part);
  state.machine = machine;
  state.period = period;
  state._wakeNs = null;
  state.inputs = {};
  state.error = null;
  state.program = part.params?.program;
  state.instructionHz = part.params?.instructionHz;
}

function parked(machine) {
  return machine.waiting || (machine.halted && !machine.canAcceptInterrupt?.());
}

function registerTrainer(kind, model) {
  const inputs = ['RUN', ...model.inputs];
  function syncOutputs(state) {
    let changed = false;
    const levels = model.output(state.machine);
    for (const [index, pin] of model.outputs.entries()) {
      if (drive(state.drives, pin, levels[index])) changed = true;
    }
    return changed;
  }
  registerDevice(kind, {
    terminals: [...inputs, ...model.outputs, '5v', 'gnd'],
    automaticSupplyFallbackTerminals: new Set(['5v']),
    vcc: SUPPLY,
    init(part) {
      const state = {drives: {'5v': {vTh: SUPPLY, rTh: 0.1}, gnd: {vTh: 0, rTh: 0.1}}};
      install(part, state, model);
      syncOutputs(state);
      return state;
    },
    reset(part, state) {
      install(part, state, model);
      syncOutputs(state);
    },
    stamp(ctx) {
      for (const pin of inputs) ctx.conductance(pin, 'gnd', 1 / 33000);
    },
    update(part, state, read, timeNs) {
      if (part.params?.program !== state.program || part.params?.instructionHz !== state.instructionHz) {
        try {
          install(part, state, model);
        } catch (error) {
          state.program = part.params?.program;
          state.instructionHz = part.params?.instructionHz;
          state.error = error.message;
          state._wakeNs = null;
        }
      }
      if (state.error) return false;
      const ground = read('gnd');
      const levels = {};
      for (const pin of inputs) levels[pin] = read(pin) - ground >= SUPPLY / 2;

      if (levels.RUN !== Boolean(state.inputs.RUN)) {
        if (levels.RUN) {
          if (model.start) model.start(state.machine);
          else state.machine = model.create(part);
        } else {
          model.stop?.(state.machine);
          state._wakeNs = null;
        }
      }
      model.sample(state.machine, levels, state.inputs);
      state.inputs = levels;
      if (!levels.RUN || parked(state.machine)) return syncOutputs(state);

      state._wakeNs ??= timeNs + state.period;
      if (timeNs >= state._wakeNs) {
        state.machine.step();
        model.limitTrace?.(state.machine);
        state._wakeNs = parked(state.machine) ? null : timeNs + state.period;
      }
      return syncOutputs(state);
    },
    control(part, state, verb, value) {
      return !state.error && (model.control?.(state.machine, verb, value, state.inputs.RUN) ?? false);
    }
  });
}

export function registerClassicTrainerDevices() {
  registerTrainer('cdp1802-elf', {
    inputs: ['EF1', 'EF2', 'EF3', 'EF4'],
    outputs: ['Q'],
    create(part) {
      const machine = new Cdp1802Machine();
      machine.mem.set(programBytes(part, [0x00], machine.memoryBytes));
      return machine;
    },
    start: machine => machine.start(0),
    stop(machine) {
      machine.setLoadMode();
      machine.clearPanel();
    },
    sample(machine, levels) {
      for (let flag = 1; flag <= 4; flag++) machine.setEF(flag, levels['EF' + flag]);
    },
    output: machine => [machine.q],
    limitTrace(machine) {
      keepRecent(machine.qEvents);
      keepRecent(machine.outEvents);
    },
    control(machine, verb, byte) {
      if (!Number.isInteger(byte) || byte < 0 || byte > 255) return false;
      if (verb === 'depositByte') return machine.deposit(byte);
      if (verb === 'dmaByte') return machine.dmaIn(byte);
      return false;
    }
  });
  registerTrainer('i8085-trainer', {
    inputs: ['IN0', 'RST75', 'TRAP'],
    outputs: ['OUT0', 'OUT1'],
    create(part) {
      const machine = new I8085Machine();
      machine.mem.set(programBytes(part, [0x76], machine.mem.length));
      return machine;
    },
    sample(machine, levels, previous) {
      machine.ioInputs[I8085_PORT] = Number(levels.IN0);
      if (levels.RUN && levels.RST75 && !previous.RST75) machine.raiseInterrupt('rst75');
      if (levels.RUN && levels.TRAP && !previous.TRAP) machine.raiseInterrupt('trap');
    },
    output(machine) {
      const output = machine.ioOutputs[I8085_PORT];
      return [output & 1, output & 2];
    },
    limitTrace(machine) {
      keepRecent(machine.busTrace);
      keepRecent(machine.memWrites);
      keepRecent(machine.ioWrites);
      keepRecent(machine.interruptLog);
    }
  });
  registerTrainer('m6809-trainer', {
    inputs: ['PA0'],
    outputs: ['PB0'],
    create(part) {
      const capacity = 0x1000;
      const rom = new Uint8Array(capacity);
      rom.set(programBytes(part, [0x20, 0xfe], capacity - 2));
      rom.set([0xf0, 0x00], capacity - 2);
      return new M6809Trainer({config: M6809_CONFIG, rom});
    },
    sample(machine, levels) {
      machine.chips[PIA].setInput('a', 0, levels.PA0);
    },
    output(machine) {
      const pia = machine.chips[PIA];
      return [pia.ddrb & 1 ? pia.orb & 1 : null];
    },
    limitTrace(machine) {
      keepRecent(machine.serialOut, 1024);
      keepRecent(machine.interruptLog);
    },
    control(machine, verb, byte, running) {
      return verb === 'serialIn' && running && !machine.acia.rdrf &&
        Number.isInteger(byte) && byte >= 0 && byte <= 255 && machine.sendSerial(byte);
    }
  });
}
