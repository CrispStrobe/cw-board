// SPDX-License-Identifier: MPL-2.0
/**
 * Hardware-in-the-Loop Remote Control Protocol (`HIL-RCONTROL`).
 *
 * Clean-room, zero-dependency JSON-RPC 2.0 and newline-delimited JSON (NDJSON)
 * remote-control handler for `cw-board`. Designed so TCP sockets, WebSockets,
 * stdio pipes, or MCP bridges can plug directly into `handleRequest(msg)` or
 * `handleLine(ndjsonLine)` without any transport coupling.
 *
 * Supported JSON-RPC 2.0 methods:
 *   - `board.info`      — architecture, simulation time, VCC, power, pin list
 *   - `pin.list`        — enumerate pins with mode, digital level, and voltage
 *   - `pin.read`        — read digital logic level and analog voltage on a pin
 *   - `pin.write`       — drive digital (mode/level) or analog (voltage) stimulus
 *   - `sim.step`        — advance simulation by N cycles, µs, ms, or ns
 *   - `vcd.snapshot`    — export recent pin transitions as IEEE-1364 VCD text
 *   - `preflight.check` — run static + netlist circuit preflight diagnostics
 *
 * Runtime-agnostic (no `node:` imports) so it works in both browser and Node.
 *
 * @module
 */

import { VcdWriter } from './vcd.js';
import { runCircuitPreflight, summarizePreflight } from './preflight.js';

export const JSONRPC_VERSION = '2.0';

export const RPC_ERROR = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

const VALID_PIN_MODES = new Set([
  'quasi',
  'pushpull',
  'input',
  'opendrain',
  'input-pullup',
  'input-pulldown',
]);

function makeError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: JSONRPC_VERSION, id: id === undefined ? null : id, error: err };
}

function makeResult(id, result) {
  return { jsonrpc: JSONRPC_VERSION, id, result };
}

class RpcParamError extends Error {
  constructor(message) {
    super(message);
    this.code = RPC_ERROR.INVALID_PARAMS;
  }
}

function currentTimeNsBigInt(board) {
  if (typeof board.timeNs === 'bigint') return board.timeNs;
  if (typeof board.timeNs === 'number' && Number.isFinite(board.timeNs)) {
    return BigInt(Math.max(0, Math.round(board.timeNs)));
  }
  return 0n;
}

/**
 * Create a JSON-RPC 2.0 / NDJSON remote-control handler for a `cw-board` instance.
 *
 * @param {object} board - A `BoardImpl` instance (or compatible board adapter).
 * @param {object} [options]
 * @param {string} [options.architecture='cw-board'] - Reported target architecture name.
 * @param {number} [options.clockHz=16000000] - Clock frequency used to convert `cycles` to ns.
 * @param {string} [options.vcdTimescale='1ns'] - Default VCD `$timescale`.
 * @param {string} [options.vcdScope='board'] - Default VCD `$scope` name.
 * @param {number} [options.vcdMaxEvents=100000] - Maximum retained transition events.
 * @param {(deltaNs: bigint, board: object) => (void | Promise<void>)} [options.onStep] - Optional hook invoked on `sim.step`.
 * @param {object} [options.circuit] - Optional circuit override for `preflight.check`.
 */
export function createRemoteControl(board, options = {}) {
  if (!board || typeof board !== 'object') {
    throw new TypeError('createRemoteControl requires a board object');
  }

  const architecture = String(options.architecture || board.architecture || 'cw-board');
  const clockHz = Number.isFinite(options.clockHz) && options.clockHz > 0
    ? Number(options.clockHz)
    : Number.isFinite(board.clockHz) && board.clockHz > 0
      ? Number(board.clockHz)
      : 16_000_000;
  const defaultVcdTimescale = options.vcdTimescale || '1ns';
  const defaultVcdScope = options.vcdScope || 'board';
  const vcdMaxEvents = Number.isFinite(options.vcdMaxEvents) && options.vcdMaxEvents > 0
    ? Math.floor(options.vcdMaxEvents)
    : 100_000;
  const onStep = typeof options.onStep === 'function' ? options.onStep : null;

  /** Pins explicitly written or referenced via rcontrol */
  const trackedPins = new Set();
  /** Analog stimulus overrides for boards without native analog pin drivers */
  const analogOverrides = new Map();
  /** @type {Array<{ timeNs: number, pin: string, signalName: string, type: 'wire' | 'real', value: number | string }>} */
  let vcdHistory = [];
  /** @type {Map<string, string>} signalName -> serialized last value */
  const vcdLastValue = new Map();

  function discoverPins() {
    const seen = new Set();
    const list = [];
    const add = (pin) => {
      if (!pin || typeof pin !== 'string') return;
      if (seen.has(pin)) return;
      seen.add(pin);
      list.push(pin);
    };

    if (Array.isArray(board.parts)) {
      for (const part of board.parts) {
        if (part && part.kind === 'mcu' && Array.isArray(part.terminals)) {
          for (const t of part.terminals) add(t);
        }
      }
    }
    if (board.pinStates instanceof Map) {
      for (const [key, st] of board.pinStates.entries()) {
        add(st && typeof st.as === 'string' ? st.as : key);
      }
    }
    for (const p of trackedPins) add(p);
    return list;
  }

  function getPinMode(pin) {
    if (analogOverrides.has(pin)) return 'analog';
    if (board.pinStates instanceof Map) {
      const st = board.pinStates.get(pin) ?? board.pinStates.get(pin.toLowerCase());
      if (st && st.mode) return st.mode;
    }
    return 'input';
  }

  function findConnectedVsource(pin) {
    if (!Array.isArray(board.parts) || !Array.isArray(board.nets)) return null;
    // Direct match by part id
    const direct = board.parts.find(p => p && p.kind === 'vsource' && p.id === pin);
    if (direct) return direct.id;

    // Find a net containing an MCU terminal matching `pin`, and see if a vsource.pos is on that net
    const lower = pin.toLowerCase();
    for (const net of board.nets) {
      if (!net || !Array.isArray(net.terminals)) continue;
      const hasPin = net.terminals.some(t => {
        const p = board.parts.find(x => x && x.id === t.part);
        return p && p.kind === 'mcu' && String(t.terminal).toLowerCase() === lower;
      });
      if (!hasPin) continue;
      for (const t of net.terminals) {
        const p = board.parts.find(x => x && x.id === t.part);
        if (p && p.kind === 'vsource' && String(t.terminal).toLowerCase() === 'pos') {
          return p.id;
        }
      }
    }
    return null;
  }

  function readPinState(pin) {
    const vcc = Number.isFinite(board.vcc) ? board.vcc : 5.0;
    const mode = getPinMode(pin);
    let voltage;
    let digital;

    if (analogOverrides.has(pin)) {
      voltage = analogOverrides.get(pin);
      digital = voltage > Math.min(1.5, vcc * 0.5) ? 1 : 0;
    } else {
      voltage = typeof board.readAnalog === 'function' ? Number(board.readAnalog(pin)) : 0;
      if (!Number.isFinite(voltage)) voltage = 0;
      digital = typeof board.readPin === 'function'
        ? (board.readPin(pin) ? 1 : 0)
        : (voltage > Math.min(1.5, vcc * 0.5) ? 1 : 0);
    }

    return {
      pin,
      mode,
      digital,
      voltage,
      timeNs: Number(currentTimeNsBigInt(board)),
    };
  }

  function recordVcdEvent(pin, signalName, type, value, timeNs) {
    const key = `${type}:${signalName}`;
    const serialized = String(value);
    if (vcdLastValue.get(key) === serialized) return;
    vcdLastValue.set(key, serialized);
    vcdHistory.push({ timeNs, pin, signalName, type, value });
    if (vcdHistory.length > vcdMaxEvents) {
      vcdHistory = vcdHistory.slice(vcdHistory.length - vcdMaxEvents);
    }
  }

  function samplePinsAtCurrentTime(pinsToSample) {
    const tNs = Number(currentTimeNsBigInt(board));
    const list = pinsToSample || discoverPins();
    for (const pin of list) {
      const st = readPinState(pin);
      recordVcdEvent(pin, pin, 'wire', st.digital, tNs);
      if (analogOverrides.has(pin)) {
        recordVcdEvent(pin, `${pin}_v`, 'real', st.voltage, tNs);
      }
    }
  }

  // ─── RPC Method Implementations ─────────────────────────────────────────

  const methods = {
    'board.info'() {
      const timeNs = Number(currentTimeNsBigInt(board));
      return {
        architecture,
        timeNs,
        timeUs: timeNs / 1000,
        clockHz,
        vcc: Number.isFinite(board.vcc) ? board.vcc : 5.0,
        powered: board.powered !== undefined ? Boolean(board.powered) : true,
        pins: discoverPins(),
        partCount: Array.isArray(board.parts) ? board.parts.length : 0,
        netCount: Array.isArray(board.nets) ? board.nets.length : 0,
      };
    },

    'pin.list'() {
      const pins = discoverPins().map(pin => {
        const st = readPinState(pin);
        return {
          pin: st.pin,
          mode: st.mode,
          digital: st.digital,
          voltage: st.voltage,
        };
      });
      return { pins };
    },

    'pin.read'(params) {
      if (!params || typeof params !== 'object' || typeof params.pin !== 'string' || !params.pin.trim()) {
        throw new RpcParamError('pin.read requires a non-empty string "pin" parameter');
      }
      return readPinState(params.pin);
    },

    'pin.write'(params) {
      if (!params || typeof params !== 'object' || typeof params.pin !== 'string' || !params.pin.trim()) {
        throw new RpcParamError('pin.write requires a non-empty string "pin" parameter');
      }
      const pin = params.pin;
      const isAnalog = params.voltage !== undefined
        || params.analog !== undefined
        || params.mode === 'analog';

      trackedPins.add(pin);
      const tNs = Number(currentTimeNsBigInt(board));

      if (isAnalog) {
        const rawV = params.voltage !== undefined
          ? params.voltage
          : params.analog !== undefined
            ? params.analog
            : params.value;
        const volts = Number(rawV);
        if (!Number.isFinite(volts)) {
          throw new RpcParamError('pin.write analog stimulus requires a finite numeric "voltage"');
        }

        if (typeof board.setAnalogPin === 'function') {
          analogOverrides.delete(pin);
          board.setAnalogPin(pin, volts);
        } else {
          const vsourceId = findConnectedVsource(pin);
          if (vsourceId && typeof board.setPartParam === 'function') {
            analogOverrides.delete(pin);
            board.setPartParam(vsourceId, 'volts', volts);
          } else {
            analogOverrides.set(pin, volts);
          }
        }

        const st = readPinState(pin);
        recordVcdEvent(pin, pin, 'wire', st.digital, tNs);
        recordVcdEvent(pin, `${pin}_v`, 'real', st.voltage, tNs);
        return st;
      }

      // Digital write
      const rawVal = params.value !== undefined ? params.value : params.level;
      if (rawVal === undefined) {
        throw new RpcParamError('pin.write requires "value" (digital) or "voltage" (analog)');
      }

      analogOverrides.delete(pin);

      let mode = params.mode;
      let driveHigh = false;
      if (rawVal === null || rawVal === 'z' || rawVal === 'Z') {
        mode = mode || 'input';
        driveHigh = false;
      } else {
        mode = mode || 'pushpull';
        driveHigh = Boolean(rawVal);
      }

      if (!VALID_PIN_MODES.has(mode)) {
        throw new RpcParamError(`Invalid pin mode "${mode}". Expected one of: ${[...VALID_PIN_MODES].join(', ')}`);
      }

      if (typeof board.setPin === 'function') {
        board.setPin(pin, mode, driveHigh);
      }

      const st = readPinState(pin);
      const vcdVal = mode === 'input' && (rawVal === null || rawVal === 'z' || rawVal === 'Z')
        ? 'z'
        : st.digital;
      recordVcdEvent(pin, pin, 'wire', vcdVal, tNs);
      return st;
    },

    async 'sim.step'(params) {
      if (!params || typeof params !== 'object') {
        throw new RpcParamError('sim.step requires an object with "cycles", "us", "ms", or "ns"');
      }

      let totalNs = 0;
      let hasDuration = false;
      let requestedCycles = 0;

      if (params.cycles !== undefined) {
        const c = Number(params.cycles);
        if (!Number.isFinite(c) || c < 0) {
          throw new RpcParamError('sim.step "cycles" must be a non-negative finite number');
        }
        totalNs += (c * 1e9) / clockHz;
        requestedCycles = c;
        hasDuration = true;
      }
      const usVal = params.us !== undefined ? params.us : params.microseconds;
      if (usVal !== undefined) {
        const u = Number(usVal);
        if (!Number.isFinite(u) || u < 0) {
          throw new RpcParamError('sim.step "us" must be a non-negative finite number');
        }
        totalNs += u * 1000;
        hasDuration = true;
      }
      if (params.ms !== undefined) {
        const m = Number(params.ms);
        if (!Number.isFinite(m) || m < 0) {
          throw new RpcParamError('sim.step "ms" must be a non-negative finite number');
        }
        totalNs += m * 1e6;
        hasDuration = true;
      }
      const nsVal = params.ns !== undefined ? params.ns : params.nanoseconds;
      if (nsVal !== undefined) {
        const n = Number(nsVal);
        if (!Number.isFinite(n) || n < 0) {
          throw new RpcParamError('sim.step "ns" must be a non-negative finite number');
        }
        totalNs += n;
        hasDuration = true;
      }

      if (!hasDuration) {
        throw new RpcParamError('sim.step requires at least one duration field: "cycles", "us", "ms", or "ns"');
      }

      const deltaNsNum = Math.round(totalNs);
      const deltaNs = BigInt(deltaNsNum);
      const prevNs = currentTimeNsBigInt(board);
      const targetNs = prevNs + deltaNs;

      if (typeof board.advanceTo === 'function') {
        board.advanceTo(targetNs);
      } else {
        board.timeNs = targetNs;
      }
      if (onStep) {
        await onStep(deltaNs, board);
      }

      if (params.samplePins !== false) {
        samplePinsAtCurrentTime();
      }

      const finalNs = Number(currentTimeNsBigInt(board));
      const actualDeltaNs = finalNs - Number(prevNs);
      const cycles = requestedCycles || Math.round((actualDeltaNs * clockHz) / 1e9);

      return {
        deltaNs: actualDeltaNs,
        timeNs: finalNs,
        timeUs: finalNs / 1000,
        cycles,
      };
    },

    'vcd.snapshot'(params = {}) {
      if (params !== null && typeof params !== 'object') {
        throw new RpcParamError('vcd.snapshot params must be an object');
      }
      const opts = params || {};
      const timescale = typeof opts.timescale === 'string' && opts.timescale.trim()
        ? opts.timescale.trim()
        : defaultVcdTimescale;
      const scope = typeof opts.scope === 'string' && opts.scope.trim()
        ? opts.scope.trim()
        : defaultVcdScope;
      const includeAnalog = opts.includeAnalog !== false;
      const pinFilter = Array.isArray(opts.pins) ? new Set(opts.pins.map(String)) : null;

      // Ensure at least one initial sample exists if history is empty
      if (vcdHistory.length === 0) {
        samplePinsAtCurrentTime(pinFilter ? [...pinFilter] : undefined);
      }

      const filtered = vcdHistory.filter(ev => {
        if (pinFilter && !pinFilter.has(ev.pin)) return false;
        if (!includeAnalog && ev.type === 'real') return false;
        return true;
      });

      const writer = new VcdWriter({ timescale, topScope: scope });
      const registered = new Set();
      for (const ev of filtered) {
        if (!registered.has(ev.signalName)) {
          writer.addSignal(ev.signalName, { type: ev.type, width: ev.type === 'real' ? 64 : 1 });
          registered.add(ev.signalName);
        }
      }

      // Events are appended in monotonic simulation time; sort stably just in case
      const ordered = [...filtered].sort((a, b) => a.timeNs - b.timeNs);
      let eventCount = 0;
      for (const ev of ordered) {
        if (writer.record(ev.signalName, ev.timeNs, ev.value)) {
          eventCount++;
        }
      }

      const vcd = writer.toString();

      if (opts.clear === true) {
        vcdHistory = [];
        vcdLastValue.clear();
      }

      return {
        vcd,
        timescale,
        signalCount: registered.size,
        eventCount,
        timeNs: Number(currentTimeNsBigInt(board)),
      };
    },

    'preflight.check'(params = {}) {
      if (params !== null && typeof params !== 'object') {
        throw new RpcParamError('preflight.check params must be an object');
      }
      const target = (params && params.circuit) || options.circuit || board;
      const diagnostics = runCircuitPreflight(target);
      return summarizePreflight(diagnostics);
    },
  };

  async function handleSingleRequest(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return makeError(null, RPC_ERROR.INVALID_REQUEST, 'Invalid Request: expected JSON-RPC 2.0 object');
    }
    const id = Object.prototype.hasOwnProperty.call(msg, 'id') ? msg.id : undefined;
    const isNotification = id === undefined;

    if (msg.jsonrpc !== undefined && msg.jsonrpc !== JSONRPC_VERSION) {
      return isNotification ? null : makeError(id, RPC_ERROR.INVALID_REQUEST, 'Invalid Request: jsonrpc must be "2.0"');
    }
    if (typeof msg.method !== 'string' || !msg.method) {
      return isNotification ? null : makeError(id, RPC_ERROR.INVALID_REQUEST, 'Invalid Request: missing method string');
    }

    const fn = methods[msg.method];
    if (!fn) {
      return isNotification ? null : makeError(id, RPC_ERROR.METHOD_NOT_FOUND, `Method not found: ${msg.method}`);
    }

    try {
      const result = await fn(msg.params);
      return isNotification ? null : makeResult(id, result);
    } catch (err) {
      if (isNotification) return null;
      const code = err && typeof err.code === 'number' ? err.code : RPC_ERROR.INTERNAL_ERROR;
      return makeError(id, code, err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Handle a single JSON-RPC 2.0 request object or a batch array of requests.
   * Returns `null` for notifications (requests without an `id` member).
   *
   * @param {object | object[]} msg
   * @returns {Promise<object | object[] | null>}
   */
  async function handleRequest(msg) {
    if (Array.isArray(msg)) {
      if (msg.length === 0) {
        return makeError(null, RPC_ERROR.INVALID_REQUEST, 'Invalid Request: empty batch');
      }
      const responses = [];
      for (const item of msg) {
        const res = await handleSingleRequest(item);
        if (res !== null) responses.push(res);
      }
      return responses.length > 0 ? responses : null;
    }
    return handleSingleRequest(msg);
  }

  /**
   * Handle a single newline-delimited JSON (NDJSON) line.
   * Blank lines return `null`; invalid JSON returns a serialized JSON-RPC Parse Error.
   *
   * @param {string} ndjsonLine
   * @returns {Promise<string | null>}
   */
  async function handleLine(ndjsonLine) {
    const trimmed = String(ndjsonLine ?? '').trim();
    if (!trimmed) return null;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return JSON.stringify(
        makeError(null, RPC_ERROR.PARSE_ERROR, `Parse error: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
    const response = await handleRequest(parsed);
    return response === null ? null : JSON.stringify(response);
  }

  return {
    handleRequest,
    handleLine,
    sampleNow: () => samplePinsAtCurrentTime(),
    getMethods: () => Object.keys(methods),
  };
}
