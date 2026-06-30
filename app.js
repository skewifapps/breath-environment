/**
 * app.js — entry point
 * Wires state machine, journey loader, breath timer, breath line,
 * visual controller, audio controller, and Mood Map UI together.
 */

import { JourneyLoader }     from "./journey-loader.js";
import { StateMachine, STATES } from "./state-machine.js";
import { BreathLine }        from "./breath-line.js";
import { VisualController }  from "./visual-controller.js";
import { AudioController }   from "./audio-controller.js";

// ─── Breath Timer (inline — no external dependency needed) ───────────────────

class BreathTimer {
  constructor() {
    this._rafId      = null;
    this._phase      = null;
    this._phaseIndex = 0;
    this._elapsed    = 0;
    this._lastTime   = null;
    this._pattern    = null;
    this._sequence   = [];
    this._cycleCount = 0;
    this._listeners  = new Set();
    this._softLanding = false;
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(type, payload = {}) {
    this._listeners.forEach(fn => { try { fn(type, payload); } catch (_) {} });
  }

  start(pattern, softLanding = false) {
    this.stop();
    this._pattern     = pattern;
    this._softLanding = softLanding;
    this._cycleCount  = 0;
    this._phaseIndex  = 0;
    this._elapsed     = 0;
    this._lastTime    = null;
    this._sequence    = ["inhale", "hold_in", "exhale", "hold_out"]
      .filter(p => pattern[p] > 0)
      .map(p => ({ name: p, duration: pattern[p] * 1000 }));
    this._phase = this._sequence[0].name;
    this._emit("phase_start", this._phasePayload());
    this._rafId = requestAnimationFrame(this._tick.bind(this));
  }

  requestSoftLanding() { this._softLanding = true; }

  stop() {
    if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
    this._emit("stop", { cycleCount: this._cycleCount });
  }

  _tick(ts) {
    if (this._lastTime === null) this._lastTime = ts;
    const delta = ts - this._lastTime;
    this._lastTime = ts;
    this._elapsed += delta;

    const cur = this._sequence[this._phaseIndex];
    const progress = Math.min(this._elapsed / cur.duration, 1);
    this._emit("tick", { phase: this._phase, progress, elapsed: this._elapsed,
                          duration: cur.duration, cycle: this._cycleCount });

    if (this._elapsed >= cur.duration) {
      this._elapsed -= cur.duration;
      this._phaseIndex++;
      if (this._phaseIndex >= this._sequence.length) {
        this._cycleCount++;
        this._emit("cycle_complete", { cycle: this._cycleCount });
        if (this._softLanding) { this.stop(); return; }
        this._phaseIndex = 0;
      }
      this._phase = this._sequence[this._phaseIndex].name;
      this._emit("phase_start", this._phasePayload());
    }
    this._rafId = requestAnimationFrame(this._tick.bind(this));
  }

  _phasePayload() {
    return { phase: this._phase,
             duration: this._sequence[this._phaseIndex].duration,
             cycle: this._cycleCount };
  }
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

function el(id) { return document.getElementById(id); }

function showScreen(id) {
  ["mood-map-screen", "session-screen", "end-screen"].forEach(s => {
    const screen = el(s);
    if (s === id) screen.removeAttribute("hidden");
    else screen.setAttribute("hidden", "");
  });
}

function showEl(id)  { el(id)?.removeAttribute("hidden"); }
function hideEl(id)  { el(id)?.setAttribute("hidden", ""); }

const INTENSITY_MAP = ["mild", "moderate", "acute"];

// ─── BreathApp ────────────────────────────────────────────────────────────────

class BreathApp {
  constructor() {
    this.loader  = new JourneyLoader();
    this.machine = new StateMachine();
    this.timer   = new BreathTimer();
    this.audio   = new AudioController();

    this._journeyQueue      = [];
    this._currentJourneyIdx = 0;
    this._intensity         = "moderate";
    this._currentStateId    = null;
    this._desiredStateId    = null;
    this._lastChain         = null;   // for Quick Return
    this._arrivingTimeout   = null;
    this._reflectionTimeout = null;

    // Canvas refs — set in init()
    this._breathLine = null;
    this._visual     = null;
  }

  async init() {
    await this.loader.load("./data/journey.json");

    // Canvas setup
    const landscapeCanvas = el("landscape-canvas");
    const breathCanvas    = el("breath-canvas");

    this._visual = new VisualController(landscapeCanvas);
    this._breathLine = new BreathLine(breathCanvas, {
      lineColour:  "#a8d8b9",
      ghostColour: "#7ab8d4",
    });

    // Audio — init on first user gesture
    document.addEventListener("pointerdown", () => this.audio.init(), { once: true });

    this._buildMoodMap();
    this._wireUI();
    this._wireTimer();
    this._wireMachine();

    this._updateQuickReturn();
    console.log("[App] Ready.");
  }

  // ─── Mood Map ─────────────────────────────────────────────────────────────

  _buildMoodMap() {
    const moodMap = this.loader.getMoodMap();
    const currentGrid = el("current-grid");
    const desiredGrid = el("desired-grid");

    moodMap.states.forEach(state => {
      // Current grid — all states selectable
      currentGrid.appendChild(this._makeNode(state, "current"));
      // Desired grid — all states selectable
      desiredGrid.appendChild(this._makeNode(state, "desired"));
    });
  }

  _makeNode(state, role) {
    const btn = document.createElement("button");
    btn.className = `state-node ${state.valence}`;
    btn.dataset.stateId = state.id;
    btn.dataset.role    = role;
    btn.setAttribute("aria-label", state.label);
    btn.innerHTML = `<div class="state-dot"></div><span class="state-label">${state.label}</span>`;
    btn.addEventListener("click", () => this._onStateNodeClick(state.id, role));
    return btn;
  }

  _onStateNodeClick(stateId, role) {
    if (role === "current") {
      this._currentStateId = stateId;
      this._desiredStateId  = null;

      // Highlight current selection
      el("current-grid").querySelectorAll(".state-node").forEach(n => {
        n.classList.toggle("current", n.dataset.stateId === stateId);
      });

      // Show desired grid
      el("desired-label").style.opacity = "1";
      const dg = el("desired-grid");
      dg.style.opacity = "1";
      dg.style.pointerEvents = "auto";
      el("selection-prompt").textContent = "Now choose where you want to be";

      el("begin-btn").classList.remove("visible");
      el("intensity-row").classList.remove("visible");

    } else if (role === "desired" && this._currentStateId) {
      this._desiredStateId = stateId;

      el("desired-grid").querySelectorAll(".state-node").forEach(n => {
        n.classList.toggle("target", n.dataset.stateId === stateId);
      });

      // Check chain exists
      const chain = this.loader.getChain(this._currentStateId, stateId);
      if (chain) {
        el("selection-prompt").textContent =
          `${chain.journey_sequence.length} journey${chain.journey_sequence.length > 1 ? 's' : ''} — ${this._chainSummary(chain)}`;
        el("intensity-row").classList.add("visible");
        el("begin-btn").classList.add("visible");
      } else {
        el("selection-prompt").textContent = "No direct path — try a nearby state";
        el("begin-btn").classList.remove("visible");
      }
    }
  }

  _chainSummary(chain) {
    return chain.journey_sequence
      .map(id => this.loader.getJourney(id).name)
      .join(" → ");
  }

  // ─── UI wiring ────────────────────────────────────────────────────────────

  _wireUI() {
    el("begin-btn").addEventListener("click", () => this._onBegin());
    el("exit-btn").addEventListener("click", () => this._onExit());
    el("quick-return").addEventListener("click", () => this._onQuickReturn());
    el("vitality-confirm").addEventListener("click", () => {
      hideEl("vitality-warning");
      this._startChainForReal();
    });
    el("vitality-cancel").addEventListener("click", () => {
      hideEl("vitality-warning");
    });
  }

  _onBegin() {
    if (!this._currentStateId || !this._desiredStateId) return;
    const chain = this.loader.getChain(this._currentStateId, this._desiredStateId);
    if (!chain) return;

    this._lastChain = {
      journeyIds: chain.journey_sequence,
      intensity:  this._intensity,
      from: this._currentStateId,
      to:   this._desiredStateId,
    };
    this._updateQuickReturn();

    const intensityIdx = parseInt(el("intensity-slider").value, 10);
    this._intensity = INTENSITY_MAP[intensityIdx];

    // Check if Vitality warning needed
    const needsWarning = chain.journey_sequence.some(id =>
      this.loader.getJourney(id).requires_warning
    );
    if (needsWarning) {
      showEl("vitality-warning");
    } else {
      this._startChainForReal();
    }
  }

  _startChainForReal() {
    const chain = this.loader.getChain(this._currentStateId, this._desiredStateId);
    this.startChain(chain.journey_sequence, this._intensity);
  }

  _onExit() {
    if (this.machine.is(STATES.PLAYING)) {
      this.machine.transition(STATES.SOFT_LANDING);
    }
  }

  _onQuickReturn() {
    if (!this._lastChain) return;
    this._currentStateId = this._lastChain.from;
    this._desiredStateId = this._lastChain.to;
    this._intensity      = this._lastChain.intensity;
    this._startChainForReal();
  }

  _updateQuickReturn() {
    if (this._lastChain) {
      const from = this.loader.getMoodMap().states.find(s => s.id === this._lastChain.from)?.label || '';
      const to   = this.loader.getMoodMap().states.find(s => s.id === this._lastChain.to)?.label || '';
      el("quick-return").textContent = `↩ ${from} → ${to}`;
      showEl("quick-return");
    } else {
      hideEl("quick-return");
    }
  }

  // ─── Timer wiring ─────────────────────────────────────────────────────────

  _wireTimer() {
    this.timer.subscribe((type, payload) => {
      if (type === "phase_start") {
        this._breathLine.onPhaseStart(payload.phase);
        const phaseEl = el("phase-indicator");
        if (phaseEl) phaseEl.textContent = payload.phase.replace("_", " ");
      }
      if (type === "tick") {
        this._breathLine.onTick(payload.phase, payload.progress);
        this._driveHaptics(payload.phase, payload.progress);
      }
      if (type === "cycle_complete") {
        const counter = el("cycle-counter");
        if (counter) counter.textContent = `${payload.cycle}`;
        this.audio.onCycleComplete();
      }
      if (type === "stop" && this.machine.is(STATES.SOFT_LANDING)) {
        this.machine.transition(STATES.ANCHORING);
      }
    });
  }

  /**
   * Continuous haptic feedback — intensity tracks dot vertical position.
   * Rises with inhale, falls with exhale, near-zero on holds.
   * Uses Vibration API where available; silently skips otherwise.
   */
  _driveHaptics(phase, progress) {
    if (!navigator.vibrate) return;

    // Map phase+progress to a 0–1 intensity value
    let intensity = 0;
    switch (phase) {
      case "inhale":   intensity = progress;       break;  // rises 0→1
      case "hold_in":  intensity = 0.95;           break;  // near-peak, still
      case "exhale":   intensity = 1 - progress;   break;  // falls 1→0
      case "hold_out": intensity = 0.02;           break;  // near-zero, still
    }

    // Pulse only when intensity is meaningful (avoids constant tiny vibrations)
    if (intensity > 0.1) {
      // Duration 1–8ms proportional to intensity — barely perceptible pulses
      navigator.vibrate(Math.round(intensity * 8));
    }
  }

  // ─── State machine wiring ─────────────────────────────────────────────────

  _wireMachine() {
    this.machine.subscribe((state, prev) => {
      console.log(`[App] State: ${prev} → ${state}`);

      switch (state) {
        case STATES.ARRIVING: {
          this._onArriving();
          break;
        }
        case STATES.PLAYING: {
          this._onPlaying();
          break;
        }
        case STATES.TRANSITIONING: {
          this._onTransitioning();
          break;
        }
        case STATES.SOFT_LANDING: {
          if (prev === STATES.PLAYING) {
            this.timer.requestSoftLanding();
          } else {
            this.machine.transition(STATES.ANCHORING);
          }
          break;
        }
        case STATES.ANCHORING: {
          this._onAnchoring();
          break;
        }
        case STATES.REFLECTION: {
          this._onReflection();
          break;
        }
        case STATES.COMPLETE: {
          this._onComplete();
          break;
        }
        case STATES.IDLE: {
          this._onIdle();
          break;
        }
      }
    });
  }

  _onArriving() {
    // 3-second ambient silence before breath begins
    showScreen("session-screen");
    hideEl("exit-btn");
    hideEl("cycle-counter");
    hideEl("phase-indicator");

    // Arriving overlay: briefly opaque then fades out when Playing starts
    const overlay = el("arriving-overlay");
    overlay.classList.add("visible");
    setTimeout(() => overlay.classList.remove("visible"), 2800);

    const journey = this.loader.getJourney(this.machine.context.journeyId);
    this._visual.setLandscape(journey.visual.landscape, journey.visual.time_of_day_start);
    this._visual.start();
    this._breathLine.start();

    this._arrivingTimeout = setTimeout(() => {
      if (this.machine.is(STATES.ARRIVING)) {
        this.machine.transition(STATES.PLAYING);
      }
    }, 3000);
  }

  _onPlaying() {
    showEl("exit-btn");
    showEl("cycle-counter");
    showEl("phase-indicator");

    const journeyId = this.machine.context.journeyId;
    const pattern   = this.loader.getScaledPattern(journeyId, this._intensity);
    const journey   = this.loader.getJourney(journeyId);

    this.timer.start(pattern);
    this.audio.startJourney(journey.audio).catch(() => {});
  }

  _onTransitioning() {
    this.timer.stop();
    clearTimeout(this._arrivingTimeout);
    this._currentJourneyIdx++;

    if (this._currentJourneyIdx < this._journeyQueue.length) {
      const nextId = this._journeyQueue[this._currentJourneyIdx];
      this.machine.transition(STATES.ARRIVING, { journeyId: nextId });
    } else {
      this.machine.transition(STATES.SOFT_LANDING);
    }
  }

  _onAnchoring() {
    // End-state: fade → Complete signal → Reflection
    this.audio.stop(5);
    this._visual.stop();
    this._breathLine.stop();
    hideEl("exit-btn");
    hideEl("cycle-counter");
    hideEl("phase-indicator");

    // Show "Fade" phase (5s) then Complete signal (5s) then Reflection (5s)
    setTimeout(() => {
      this.machine.transition(STATES.REFLECTION);
    }, 5000);
  }

  _onReflection() {
    showScreen("end-screen");
    el("end-signal").textContent = "Complete";

    const shiftEl = el("shift-indicator");
    const fromLabel = this.loader.getMoodMap().states.find(s => s.id === this._currentStateId)?.label || '';
    const toLabel   = this.loader.getMoodMap().states.find(s => s.id === this._desiredStateId)?.label || '';
    el("shift-from").textContent = fromLabel;
    el("shift-to").textContent   = toLabel;

    // Show shift indicator after short delay
    setTimeout(() => shiftEl.classList.add("visible"), 2000);

    this._reflectionTimeout = setTimeout(() => {
      if (this.machine.is(STATES.REFLECTION)) {
        this.machine.transition(STATES.COMPLETE);
      }
    }, 5000);
  }

  _onComplete() {
    setTimeout(() => {
      this.machine.transition(STATES.IDLE);
    }, 2000);
  }

  _onIdle() {
    showScreen("mood-map-screen");
    el("shift-indicator").classList.remove("visible");
    hideEl("quick-return");
    this._updateQuickReturn();

    // Reset grid selections
    document.querySelectorAll(".state-node").forEach(n => {
      n.classList.remove("current", "target");
    });
    el("selection-prompt").textContent = "Select your current state";
    el("desired-label").style.opacity = "0";
    el("desired-grid").style.opacity = "0";
    el("desired-grid").style.pointerEvents = "none";
    el("intensity-row").classList.remove("visible");
    el("begin-btn").classList.remove("visible");
  }

  // ─── Start a chain ────────────────────────────────────────────────────────

  startChain(journeyIds, intensity = "moderate") {
    this._journeyQueue      = [...journeyIds];
    this._currentJourneyIdx = 0;
    this._intensity         = intensity;
    this.machine.transition(STATES.ARRIVING, { journeyId: journeyIds[0] });
  }
}

// ─── Interruption handling ────────────────────────────────────────────────────

class InterruptionHandler {
  constructor(app) {
    this._app       = app;
    this._paused    = false;
    this._resumeOverlay = null;
  }

  init() {
    // Visibility change (tab switch, lock screen)
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this._onInterrupt();
    });

    // Page show (back/forward cache restore)
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) this._onResume();
    });

    // iOS audio context suspend on incoming call
    if (this._app.audio._ctx) {
      this._app.audio._ctx.addEventListener?.("statechange", () => {
        if (this._app.audio._ctx?.state === "suspended" &&
            this._app.machine.is(STATES.PLAYING)) {
          this._onInterrupt();
        }
      });
    }

    this._buildResumeOverlay();
  }

  _onInterrupt() {
    if (this._paused) return;
    if (!this._app.machine.is(STATES.PLAYING, STATES.ARRIVING)) return;

    this._paused = true;
    this._app.audio.suspend().catch(() => {});

    // Persist session position
    try {
      sessionStorage.setItem("breath-session", JSON.stringify({
        state:        this._app.machine.state,
        journeyQueue: this._app._journeyQueue,
        journeyIdx:   this._app._currentJourneyIdx,
        intensity:    this._app._intensity,
        cycleCount:   this._app.timer._cycleCount,
        from:         this._app._currentStateId,
        to:           this._app._desiredStateId,
      }));
    } catch (_) {}

    console.log("[Interruption] Soft pause");
  }

  _onResume() {
    if (!this._paused) return;
    this._showResumePrompt();
  }

  _buildResumeOverlay() {
    const el = document.createElement("div");
    el.id = "resume-overlay";
    el.setAttribute("hidden", "");
    el.setAttribute("role", "alertdialog");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `
      <p class="warning-text">Continue where you left off?</p>
      <div class="warning-actions">
        <button class="warning-btn confirm" id="resume-yes">Continue</button>
        <button class="warning-btn cancel"  id="resume-no">End session</button>
      </div>`;
    Object.assign(el.style, {
      position: "fixed", inset: "0", zIndex: "30",
      background: "rgba(8,12,10,0.95)",
      display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center", gap: "1.5rem"
    });
    document.body.appendChild(el);
    this._resumeOverlay = el;

    el.querySelector("#resume-yes").addEventListener("click", () => {
      el.setAttribute("hidden", "");
      this._doResume();
    });
    el.querySelector("#resume-no").addEventListener("click", () => {
      el.setAttribute("hidden", "");
      this._paused = false;
      sessionStorage.removeItem("breath-session");
      this._app.machine.reset();
    });
  }

  _showResumePrompt() {
    if (this._resumeOverlay) this._resumeOverlay.removeAttribute("hidden");
  }

  async _doResume() {
    this._paused = false;
    // iOS: explicitly re-initialise audio context after interruption
    await this._app.audio.resume();
    console.log("[Interruption] Resumed");
  }
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────

const app = new BreathApp();
app.init().then(() => {
  const interruption = new InterruptionHandler(app);
  interruption.init();
}).catch(err => console.error("[App] Init failed:", err));

// Register service worker
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js")
    .then(reg => console.log("[SW] Registered:", reg.scope))
    .catch(err => console.warn("[SW] Registration failed:", err.message));
}

export { BreathApp, BreathTimer, InterruptionHandler };
