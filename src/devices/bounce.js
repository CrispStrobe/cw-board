// SPDX-License-Identifier: MPL-2.0
/**
 * Deterministic mechanical switch contact bounce model (`SW-BOUNCE`).
 *
 * Provides:
 * - `ContactBounceModel`: generates a deterministic sub-millisecond chatter
 *   pulse train over `bounceMs` on press/release transitions, settling cleanly
 *   to the final contact state at `tStart + bounceMs`. Defaults to `bounceMs = 0`
 *   (instantaneous ideal switching) for backward compatibility.
 * - `createBouncingSwitch`: fixture helper that wires a `ContactBounceModel`
 *   to a `BoardImpl` `button` or `switch` part via `board.setControl` and
 *   `board.advanceTo`.
 *
 * @module
 */

/** Deterministic 32-bit PRNG (Mulberry32) for reproducible chatter intervals. */
function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class ContactBounceModel {
  /**
   * @param {{
   *   bounceMs?: number,
   *   initialState?: boolean | number,
   *   bounceEdges?: number,
   *   seed?: number,
   * }} [opts]
   */
  constructor(opts = {}) {
    this.bounceMs = Math.max(0, Number(opts.bounceMs ?? 0) || 0);
    // Odd count >= 3 ensures alternating chatter that starts on target and settles on target.
    const rawEdges = Math.max(3, Math.floor(Number(opts.bounceEdges ?? 5) || 5));
    this.bounceEdges = (rawEdges % 2 === 0) ? rawEdges + 1 : rawEdges;
    this.seed = (Number(opts.seed ?? 1) >>> 0) || 1;

    this._baseState = Boolean(opts.initialState);
    this._targetState = this._baseState;
    this._transitionCount = 0;
    /** @type {Array<{ tMs: number, state: boolean }>} */
    this._edges = [];
    this._settleMs = 0;
  }

  /**
   * Initiate a contact transition to `pressed` at time `tMs` (milliseconds).
   * Returns the scheduled list of `{ tMs, state }` edges for this transition.
   *
   * @param {boolean | number} pressed
   * @param {number} tMs
   * @returns {Array<{ tMs: number, state: boolean }>}
   */
  setTarget(pressed, tMs = 0) {
    const target = Boolean(pressed);
    const t0 = Number(tMs) || 0;
    const current = this.stateAt(t0);

    if (target === this._targetState && this._edges.length > 0 && t0 <= this._settleMs) {
      return this.transitions();
    }
    if (target === current && target === this._targetState) {
      return [];
    }

    this._baseState = current;
    this._targetState = target;
    this._transitionCount++;

    if (this.bounceMs <= 0) {
      this._edges = [{ tMs: t0, state: target }];
      this._settleMs = t0;
      return this.transitions();
    }

    // Generate deterministic, strictly increasing sub-millisecond bounce edges
    // across [t0, t0 + bounceMs].
    const rng = mulberry32((this.seed ^ Math.imul(this._transitionCount, 0x9E3779B1)) >>> 0);
    const intervals = this.bounceEdges - 1;
    const weights = [];
    let weightSum = 0;
    for (let i = 0; i < intervals; i++) {
      // Slightly wider initial bounces, tightening as contact settles
      const decay = 1.0 - 0.35 * (i / intervals);
      const w = (0.35 + 0.65 * rng()) * decay;
      weights.push(w);
      weightSum += w;
    }

    const edges = [];
    let acc = 0;
    let edgeState = target;
    edges.push({ tMs: t0, state: edgeState });
    for (let i = 0; i < intervals; i++) {
      acc += weights[i];
      edgeState = !edgeState;
      const isLast = i === intervals - 1;
      const edgeTime = isLast ? (t0 + this.bounceMs) : (t0 + (acc / weightSum) * this.bounceMs);
      edges.push({ tMs: edgeTime, state: isLast ? target : edgeState });
    }

    this._edges = edges;
    this._settleMs = t0 + this.bounceMs;
    return this.transitions();
  }

  /** Convenience wrapper for `setTarget(true, tMs)`. */
  press(tMs = 0) {
    return this.setTarget(true, tMs);
  }

  /** Convenience wrapper for `setTarget(false, tMs)`. */
  release(tMs = 0) {
    return this.setTarget(false, tMs);
  }

  /**
   * Evaluate the electrical contact state at `tMs` milliseconds.
   * @param {number} tMs
   * @returns {boolean}
   */
  stateAt(tMs) {
    const t = Number(tMs) || 0;
    if (this._edges.length === 0) return this._baseState;
    if (t < this._edges[0].tMs) return this._baseState;
    let state = this._baseState;
    for (let i = 0; i < this._edges.length; i++) {
      if (t >= this._edges[i].tMs) {
        state = this._edges[i].state;
      } else {
        break;
      }
    }
    return state;
  }

  /** Returns true when all bounce chatter has settled at or before `tMs`. */
  isSettled(tMs) {
    return (Number(tMs) || 0) >= this._settleMs;
  }

  /** Return a shallow copy of the current transition's scheduled edges. */
  transitions() {
    return this._edges.map((e) => ({ tMs: e.tMs, state: e.state }));
  }

  /** Return the next scheduled edge strictly after `tMs`, or `null` if settled. */
  nextTransitionAfter(tMs) {
    const t = Number(tMs) || 0;
    for (let i = 0; i < this._edges.length; i++) {
      if (this._edges[i].tMs > t) {
        return { tMs: this._edges[i].tMs, state: this._edges[i].state };
      }
    }
    return null;
  }

  /** Reset model state and clear scheduled transitions. */
  reset(initialState = false) {
    this._baseState = Boolean(initialState);
    this._targetState = this._baseState;
    this._edges = [];
    this._settleMs = 0;
    this._transitionCount = 0;
  }
}

/**
 * Wire a `ContactBounceModel` to a `BoardImpl` `button` or `switch` part.
 *
 * Reads `part.params.bounceMs` from the board's netlist by default (0 ms if
 * unset), and drives `board.setControl(partId, 0|1)` across every bounce edge
 * as simulation time advances.
 *
 * @param {object} board - BoardImpl instance
 * @param {string} partId - ID of a `button` or `switch` part on the board
 * @param {{ bounceMs?: number, initialState?: boolean | number, bounceEdges?: number, seed?: number }} [opts]
 */
export function createBouncingSwitch(board, partId, opts = {}) {
  let partBounceMs = 0;
  if (board && Array.isArray(board.parts)) {
    const part = board.parts.find((p) => p.id === partId);
    if (part?.params?.bounceMs !== undefined) {
      partBounceMs = Number(part.params.bounceMs) || 0;
    }
  }
  const bounceMs = opts.bounceMs !== undefined ? opts.bounceMs : partBounceMs;
  const model = new ContactBounceModel({
    bounceMs,
    initialState: opts.initialState ?? false,
    bounceEdges: opts.bounceEdges,
    seed: opts.seed,
  });

  let appliedIdx = 0;
  let edgesNs = [];

  const applyControl = (state) => {
    if (board && typeof board.setControl === 'function') {
      board.setControl(partId, state ? 1 : 0);
    }
  };

  applyControl(model.stateAt(0));

  return {
    model,

    /** Schedule a press/release at `tNs` (BigInt nanoseconds). */
    set(pressed, tNs) {
      const tMs = Number(tNs) / 1e6;
      const edges = model.setTarget(pressed, tMs);
      edgesNs = edges.map((e) => ({
        tNs: BigInt(Math.round(e.tMs * 1e6)),
        state: e.state,
      }));
      appliedIdx = 0;
      if (edgesNs.length > 0 && edgesNs[0].tNs <= tNs) {
        applyControl(edgesNs[0].state);
        appliedIdx = 1;
      }
      return edgesNs.slice();
    },

    press(tNs) {
      return this.set(true, tNs);
    },

    release(tNs) {
      return this.set(false, tNs);
    },

    /**
     * Advance `board` to `tNs`, applying every intermediate bounce edge in
     * chronological order. Optional `onEdge({ tNs, state })` callback fires
     * after each edge is applied and solved.
     */
    stepTo(tNs, onEdge) {
      while (appliedIdx < edgesNs.length && edgesNs[appliedIdx].tNs <= tNs) {
        const edge = edgesNs[appliedIdx++];
        if (board && typeof board.advanceTo === 'function') {
          board.advanceTo(edge.tNs);
        }
        applyControl(edge.state);
        if (onEdge) onEdge(edge);
      }
      if (board && typeof board.advanceTo === 'function') {
        board.advanceTo(tNs);
      }
    },

    stateAt(tNs) {
      return model.stateAt(Number(tNs) / 1e6);
    },

    transitionsNs() {
      return edgesNs.slice();
    },
  };
}
