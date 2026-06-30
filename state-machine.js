/**
 * state-machine.js
 * Explicit state machine for the Breath Environment.
 * States own their permitted transitions. Audio and visual controllers
 * subscribe to state changes — they do not drive them.
 */

const STATES = {
  IDLE:          "Idle",
  ARRIVING:      "Arriving",
  PLAYING:       "Playing",
  TRANSITIONING: "Transitioning",
  SOFT_LANDING:  "SoftLanding",
  ANCHORING:     "Anchoring",
  REFLECTION:    "Reflection",
  COMPLETE:      "Complete",
};

// Which transitions are permitted from each state
const TRANSITIONS = {
  [STATES.IDLE]:          [STATES.ARRIVING],
  [STATES.ARRIVING]:      [STATES.PLAYING, STATES.IDLE],
  [STATES.PLAYING]:       [STATES.TRANSITIONING, STATES.SOFT_LANDING],
  [STATES.TRANSITIONING]: [STATES.ARRIVING, STATES.SOFT_LANDING],
  [STATES.SOFT_LANDING]:  [STATES.ANCHORING],
  [STATES.ANCHORING]:     [STATES.REFLECTION],
  [STATES.REFLECTION]:    [STATES.COMPLETE, STATES.IDLE],
  [STATES.COMPLETE]:      [STATES.IDLE],
};

class StateMachine {
  constructor() {
    this._state = STATES.IDLE;
    this._listeners = new Set();
    this._context = {};
  }

  get state() {
    return this._state;
  }

  get context() {
    return { ...this._context };
  }

  /**
   * Subscribe to state changes.
   * Listener receives (newState, prevState, context).
   * Returns an unsubscribe function.
   */
  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  /**
   * Attempt a transition to nextState.
   * Merges optional contextPatch into the machine context on success.
   * Throws if the transition is not permitted.
   */
  transition(nextState, contextPatch = {}) {
    const permitted = TRANSITIONS[this._state];
    if (!permitted || !permitted.includes(nextState)) {
      throw new Error(
        `StateMachine: illegal transition "${this._state}" → "${nextState}". ` +
        `Permitted: [${(permitted || []).join(", ")}]`
      );
    }

    const prev = this._state;
    this._state = nextState;
    Object.assign(this._context, contextPatch);

    console.log(`[StateMachine] ${prev} → ${nextState}`, contextPatch);

    this._listeners.forEach(fn => {
      try {
        fn(nextState, prev, this.context);
      } catch (err) {
        console.error("[StateMachine] Listener threw:", err);
      }
    });
  }

  /** Convenience: is the machine in one of the given states? */
  is(...states) {
    return states.includes(this._state);
  }

  /** Reset fully to Idle, clearing context. */
  reset() {
    const prev = this._state;
    this._state = STATES.IDLE;
    this._context = {};
    console.log(`[StateMachine] reset (was ${prev})`);
    this._listeners.forEach(fn => {
      try { fn(STATES.IDLE, prev, {}); } catch (_) {}
    });
  }
}

export { StateMachine, STATES };
