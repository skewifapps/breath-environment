/**
 * audio-controller.js
 * Web Audio API: constant base drone with imperceptible pitch drift,
 * ambient layer cross-fading at breath cycle boundaries, graceful fallback.
 * Web Locks API enforces single audio context across tabs.
 *
 * Subscribes to BreathTimer "cycle_complete" events — never drives timing.
 */

const LOCK_NAME        = "breath-environment-audio";
const DRONE_FADE_TIME  = 0.05;   // s — short fade to avoid clicks
const LAYER_FADE_TIME  = 2.0;    // s — cross-fade duration between ambient layers
const PITCH_GLIDE_TIME = 120;    // s — total time for pitch to drift start→end

class AudioController {
  constructor() {
    this._ctx          = null;
    this._drone        = null;   // OscillatorNode
    this._droneGain    = null;   // GainNode
    this._layers       = [];     // array of { buffer, source, gain, name }
    this._masterGain   = null;
    this._lock         = null;   // Web Locks release fn
    this._ready        = false;
    this._fallback     = false;  // true if Web Audio unavailable
    this._journey      = null;   // current journey audio config
    this._startTime    = null;   // AudioContext time when drone started
    this._pitchStart   = 110;
    this._pitchEnd     = 116;
    this._muted        = false;
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  /**
   * Acquire Web Lock and initialise audio context.
   * Must be called from a user gesture (or resumed after one).
   * Returns true if audio is available, false if fallback mode.
   */
  async init() {
    // Web Locks — prevent competing audio contexts in other tabs
    if (typeof navigator.locks !== "undefined") {
      try {
        const status = await navigator.locks.query();
        const held = status.held.some(l => l.name === LOCK_NAME);
        if (held) {
          console.warn("[Audio] Lock held by another tab — running silent fallback");
          this._fallback = true;
          return false;
        }

        // Fire-and-forget lock request: callback holds the lock for the session lifetime.
        // We do NOT await the outer promise so init() returns immediately.
        navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
          if (!lock) return; // lock not available
          this._lockHeld = true;
          // Hold lock until _releaseLock() is called (from stop())
          await new Promise(resolve => { this._releaseLock = resolve; });
          this._lockHeld = false;
        }).catch(err => console.warn("[Audio] Lock request error:", err.message));

      } catch (err) {
        console.warn("[Audio] Web Locks unavailable:", err.message);
      }
    }

    try {
      this._ctx = new (window.AudioContext || window.webkitAudioContext)();
      this._masterGain = this._ctx.createGain();
      this._masterGain.gain.value = 0.7;
      this._masterGain.connect(this._ctx.destination);
      this._ready = true;
      console.log("[Audio] Context ready, state:", this._ctx.state);
      return true;
    } catch (err) {
      console.warn("[Audio] Web Audio API unavailable — fallback mode:", err.message);
      this._fallback = true;
      return false;
    }
  }

  /**
   * Resume after interruption (iOS requires explicit resume after user gesture).
   */
  async resume() {
    if (this._fallback || !this._ctx) return;
    if (this._ctx.state === "suspended") {
      await this._ctx.resume();
      console.log("[Audio] Context resumed");
    }
  }

  /**
   * Suspend (soft pause on interruption).
   */
  async suspend() {
    if (this._fallback || !this._ctx) return;
    if (this._ctx.state === "running") {
      await this._ctx.suspend();
    }
  }

  /**
   * Load and start a journey's audio.
   * journeyAudio: { drone_pitch_start_hz, drone_pitch_end_hz, ambient_layers: [] }
   */
  async startJourney(journeyAudio) {
    if (this._fallback) return;
    await this.resume();

    this._journey    = journeyAudio;
    this._pitchStart = journeyAudio.drone_pitch_start_hz;
    this._pitchEnd   = journeyAudio.drone_pitch_end_hz;

    this._startDrone();
  }

  /**
   * Called by BreathTimer on "cycle_complete" — cross-fade ambient layers.
   * Cross-fades only happen at cycle boundaries, never mid-breath.
   */
  onCycleComplete() {
    if (this._fallback || !this._ready) return;
    this._rotateLayers();
  }

  /**
   * Fade everything out and stop.
   * fadeDuration: seconds
   */
  stop(fadeDuration = 5) {
    if (this._fallback || !this._ctx) return;

    const now = this._ctx.currentTime;
    if (this._masterGain) {
      this._masterGain.gain.setValueAtTime(this._masterGain.gain.value, now);
      this._masterGain.gain.linearRampToValueAtTime(0, now + fadeDuration);
    }

    setTimeout(() => {
      this._stopAllSources();
      if (this._releaseLock) this._releaseLock();
    }, fadeDuration * 1000 + 200);
  }

  setMuted(muted) {
    this._muted = muted;
    if (!this._masterGain) return;
    const now = this._ctx.currentTime;
    this._masterGain.gain.setValueAtTime(this._masterGain.gain.value, now);
    this._masterGain.gain.linearRampToValueAtTime(muted ? 0 : 0.7, now + 0.3);
  }

  get isFallback() { return this._fallback; }
  get isReady()    { return this._ready; }

  // ─── Drone ─────────────────────────────────────────────────────────────────

  _startDrone() {
    if (!this._ctx) return;
    this._stopDrone();

    const now = this._ctx.currentTime;

    // Main drone oscillator
    this._drone = this._ctx.createOscillator();
    this._drone.type = "sine";
    this._drone.frequency.setValueAtTime(this._pitchStart, now);
    // Imperceptibly slow pitch rise across the full journey
    this._drone.frequency.linearRampToValueAtTime(this._pitchEnd, now + PITCH_GLIDE_TIME);

    // Subtle second harmonic for warmth (at 1.5× = perfect fifth)
    this._droneHarmonic = this._ctx.createOscillator();
    this._droneHarmonic.type = "sine";
    this._droneHarmonic.frequency.setValueAtTime(this._pitchStart * 1.5, now);
    this._droneHarmonic.frequency.linearRampToValueAtTime(
      this._pitchEnd * 1.5, now + PITCH_GLIDE_TIME
    );

    this._droneGain = this._ctx.createGain();
    this._droneGain.gain.setValueAtTime(0, now);
    this._droneGain.gain.linearRampToValueAtTime(0.5, now + 2.0); // 2s fade in

    this._harmonicGain = this._ctx.createGain();
    this._harmonicGain.gain.value = 0.15; // harmonic at 15% of drone

    this._drone.connect(this._droneGain);
    this._droneHarmonic.connect(this._harmonicGain);
    this._harmonicGain.connect(this._droneGain);
    this._droneGain.connect(this._masterGain);

    this._drone.start(now);
    this._droneHarmonic.start(now);
    this._startTime = now;

    console.log(`[Audio] Drone started: ${this._pitchStart}Hz → ${this._pitchEnd}Hz over ${PITCH_GLIDE_TIME}s`);
  }

  _stopDrone() {
    if (!this._ctx) return;
    const now = this._ctx.currentTime;
    try {
      if (this._droneGain) {
        this._droneGain.gain.setValueAtTime(this._droneGain.gain.value, now);
        this._droneGain.gain.linearRampToValueAtTime(0, now + DRONE_FADE_TIME);
      }
      setTimeout(() => {
        try { this._drone?.stop(); } catch (_) {}
        try { this._droneHarmonic?.stop(); } catch (_) {}
      }, DRONE_FADE_TIME * 1000 + 50);
    } catch (_) {}
  }

  // ─── Ambient layers ────────────────────────────────────────────────────────

  /**
   * Rotate to the next ambient variation.
   * In the MVP, ambient layers are synthesised (no audio files needed):
   * noise filtered at different frequencies to suggest wind, water, etc.
   */
  _rotateLayers() {
    if (!this._ctx || !this._journey) return;

    const layerNames  = this._journey.ambient_layers || [];
    if (layerNames.length === 0) return;

    // Determine which layer to fade in next
    const nextIdx = ((this._layers.length) % layerNames.length);
    const name    = layerNames[nextIdx];

    const now = this._ctx.currentTime;

    // Fade out existing layers
    this._layers.forEach(({ gain }) => {
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + LAYER_FADE_TIME);
    });
    setTimeout(() => this._stopAllLayers(), LAYER_FADE_TIME * 1000 + 100);

    // Fade in new layer
    const newLayer = this._createSynthLayer(name);
    if (newLayer) {
      newLayer.gain.gain.setValueAtTime(0, now);
      newLayer.gain.gain.linearRampToValueAtTime(0.2, now + LAYER_FADE_TIME);
      this._layers = [newLayer];
      console.log(`[Audio] Layer fade-in: ${name}`);
    }
  }

  /**
   * Synthesise ambient texture from filtered noise.
   * No audio files required — keeps the MVP self-contained.
   */
  _createSynthLayer(name) {
    if (!this._ctx) return null;

    const buffer = this._createNoiseBuffer(2.0); // 2s looping noise
    const source = this._ctx.createBufferSource();
    source.buffer = buffer;
    source.loop   = true;

    // Filter settings per layer type
    const filterMap = {
      wind:    { type: "bandpass", frequency: 800,  Q: 0.5 },
      birds:   { type: "bandpass", frequency: 2400, Q: 2.0 },
      rain:    { type: "highpass", frequency: 1200, Q: 0.3 },
      waves:   { type: "lowpass",  frequency: 400,  Q: 0.8 },
      crickets:{ type: "bandpass", frequency: 3200, Q: 3.0 },
      stream:  { type: "bandpass", frequency: 1600, Q: 1.0 },
      space:   { type: "lowpass",  frequency: 200,  Q: 0.2 },
    };

    const settings = filterMap[name] || filterMap.wind;
    const filter   = this._ctx.createBiquadFilter();
    filter.type      = settings.type;
    filter.frequency.value = settings.frequency;
    filter.Q.value         = settings.Q;

    const gain = this._ctx.createGain();
    gain.gain.value = 0;

    source.connect(filter);
    filter.connect(gain);
    gain.connect(this._masterGain);
    source.start();

    return { source, gain, filter, name };
  }

  _createNoiseBuffer(durationSeconds) {
    const sampleRate  = this._ctx.sampleRate;
    const length      = Math.floor(sampleRate * durationSeconds);
    const buffer      = this._ctx.createBuffer(1, length, sampleRate);
    const data        = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  _stopAllLayers() {
    this._layers.forEach(({ source }) => {
      try { source.stop(); } catch (_) {}
    });
    this._layers = [];
  }

  _stopAllSources() {
    this._stopDrone();
    this._stopAllLayers();
  }
}

export { AudioController };
