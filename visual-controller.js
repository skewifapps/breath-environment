/**
 * visual-controller.js
 * Renders 3-layer parallax landscape scrolling right-to-left at constant speed.
 * Independent of breath rhythm. Subscribes to state machine for mood transitions.
 *
 * Layer speeds (px/s at logical resolution):
 *   far  (sky/mountains) — slowest
 *   mid  (hills/treeline) — medium  ← breath line sits at this depth
 *   near (rocks/grass)   — fastest
 */

// ─── Layer definitions ────────────────────────────────────────────────────────

const LAYER_SPEEDS = {
  far:  12,   // px/s
  mid:  28,
  near: 52,
};

// Palette per landscape × time-of-day pairing.
// Each entry: { sky: [], far: [], mid: [], near: [] } — gradient stop colours.
const PALETTES = {
  mountain: {
    storm: {
      sky:  ["#1a1a2e", "#2d2d44"],
      far:  ["#3a3a5c", "#2a2a44"],
      mid:  ["#2a3a2a", "#1a2a1a"],
      near: ["#0d150d", "#0a100a"],
    },
    clear: {
      sky:  ["#87ceeb", "#b0e0ff"],
      far:  ["#5a7a9a", "#7a9aba"],
      mid:  ["#3a6a3a", "#2a5a2a"],
      near: ["#1a2e1a", "#0d1a0d"],
    },
  },
  coast: {
    storm: {
      sky:  ["#1e2030", "#2e3040"],
      far:  ["#2a3040", "#384050"],
      mid:  ["#1a2030", "#283040"],
      near: ["#0d1018", "#0a0d14"],
    },
    overcast: {
      sky:  ["#5a6a7a", "#7a8a9a"],
      far:  ["#4a6a8a", "#6a8aaa"],
      mid:  ["#3a5a6a", "#2a4a5a"],
      near: ["#1a2a30", "#0d1820"],
    },
  },
  forest: {
    dusk: {
      sky:  ["#2a1a2e", "#4a2a3e"],
      far:  ["#1e3020", "#2a4028"],
      mid:  ["#142018", "#0e1810"],
      near: ["#080e08", "#060c06"],
    },
    night: {
      sky:  ["#060810", "#0c0e18"],
      far:  ["#0a1210", "#080e0c"],
      mid:  ["#060a06", "#040804"],
      near: ["#020402", "#010301"],
    },
  },
  desert: {
    dawn: {
      sky:  ["#1a0e1e", "#3a2030"],
      far:  ["#6a4020", "#8a6030"],
      mid:  ["#4a3018", "#3a2010"],
      near: ["#200e08", "#180a04"],
    },
    morning: {
      sky:  ["#ffd080", "#ffe8b0"],
      far:  ["#c08040", "#d09050"],
      mid:  ["#806030", "#604820"],
      near: ["#302010", "#201408"],
    },
  },
};

// Shape generators — return arrays of {x, y} points for each layer
// These draw stylised horizon silhouettes that tile horizontally.

function mountainShape(width, height, seed) {
  const pts = [];
  const count = 6;
  for (let i = 0; i <= count; i++) {
    const x = (i / count) * width;
    const peakVariance = 0.25 + 0.2 * Math.sin(seed + i * 1.7);
    const y = height * (0.4 + peakVariance * Math.cos(i * 2.3 + seed));
    pts.push({ x, y });
  }
  return pts;
}

function hillShape(width, height, seed) {
  const pts = [];
  const count = 8;
  for (let i = 0; i <= count; i++) {
    const x = (i / count) * width;
    const y = height * (0.55 + 0.12 * Math.sin(i * 1.4 + seed));
    pts.push({ x, y });
  }
  return pts;
}

function groundShape(width, height, seed) {
  const pts = [];
  const count = 10;
  for (let i = 0; i <= count; i++) {
    const x = (i / count) * width;
    const y = height * (0.72 + 0.05 * Math.sin(i * 2.1 + seed));
    pts.push({ x, y });
  }
  return pts;
}

// ─── VisualController ─────────────────────────────────────────────────────────

class VisualController {
  constructor(canvas, options = {}) {
    this._canvas  = canvas;
    this._ctx     = canvas.getContext("2d");
    this._dpr     = window.devicePixelRatio || 1;
    this._rafId   = null;
    this._running = false;
    this._lastFrame = null;

    // Scroll offsets per layer (logical px, wraps at canvas logical width)
    this._offsets = { far: 0, mid: 0, near: 0 };

    // Current palette (blends between start and end across journey)
    this._landscape   = options.landscape   || "mountain";
    this._timeOfDay   = options.timeOfDay   || "storm";
    this._targetTOD   = options.timeOfDay   || "storm";
    this._blendT      = 1.0;   // 0 = from palette, 1 = to palette
    this._blendSpeed  = 1 / 120; // full transition over ~2 minutes

    // Night mode dims the palette
    this._nightMode   = this._isNightTime();

    // Low-stimulation — hide all layers
    this._lowStim       = options.lowStim       || false;
    this._reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Slow factor under reduced motion
    this._speedFactor = this._reducedMotion ? 0.05 : 1.0;

    this._resize();
    window.addEventListener("resize", () => this._resize());
  }

  // ─── Public API ────────────────────────────────────────────────────────────

  setLandscape(landscape, timeOfDay) {
    this._landscape = landscape;
    this._timeOfDay = timeOfDay;
    this._targetTOD = timeOfDay;
    this._blendT    = 1.0;
  }

  /** Smoothly transition to a new time-of-day palette (e.g. storm → clear). */
  transitionTo(targetTimeOfDay) {
    this._prevTOD  = this._timeOfDay;
    this._targetTOD = targetTimeOfDay;
    this._blendT    = 0;
  }

  setLowStim(enabled) {
    this._lowStim = enabled;
  }

  start() {
    if (this._running) return;
    this._running   = true;
    this._lastFrame = null;
    this._rafId = requestAnimationFrame(this._frame.bind(this));
  }

  stop() {
    this._running = false;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  // ─── Core loop ─────────────────────────────────────────────────────────────

  _frame(timestamp) {
    if (!this._running) return;

    const dt = this._lastFrame ? (timestamp - this._lastFrame) / 1000 : 0;
    this._lastFrame = timestamp;

    if (!this._lowStim) {
      // Advance scroll offsets
      const logicalW = this._canvas.width / this._dpr;
      for (const layer of ["far", "mid", "near"]) {
        this._offsets[layer] += LAYER_SPEEDS[layer] * this._speedFactor * dt;
        if (this._offsets[layer] > logicalW) this._offsets[layer] -= logicalW;
      }

      // Advance blend
      if (this._blendT < 1) {
        this._blendT = Math.min(1, this._blendT + this._blendSpeed * dt * 60);
      }
    }

    this._draw();
    this._rafId = requestAnimationFrame(this._frame.bind(this));
  }

  // ─── Drawing ───────────────────────────────────────────────────────────────

  _draw() {
    const { _ctx: ctx, _canvas: cv, _dpr: dpr } = this;
    const w = cv.width;
    const h = cv.height;

    ctx.clearRect(0, 0, w, h);

    if (this._lowStim) return;

    const palette = this._currentPalette();
    const lw = w / dpr; // logical width
    const lh = h / dpr;

    this._drawSky(ctx, w, h, palette);
    this._drawLayer(ctx, "far",  lw, lh, dpr, palette.far,  mountainShape, 0.3);
    this._drawLayer(ctx, "mid",  lw, lh, dpr, palette.mid,  hillShape,     0.5);
    this._drawLayer(ctx, "near", lw, lh, dpr, palette.near, groundShape,   0.7);
  }

  _drawSky(ctx, w, h, palette) {
    const grad = ctx.createLinearGradient(0, 0, 0, h * 0.6);
    grad.addColorStop(0, palette.sky[0]);
    grad.addColorStop(1, palette.sky[1]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  _drawLayer(ctx, layerName, lw, lh, dpr, colours, shapeFn, heightFrac) {
    const offset = this._offsets[layerName] * dpr;
    const layerH = lh * heightFrac * dpr;
    const seed   = layerName === "far" ? 1.2 : layerName === "mid" ? 2.5 : 3.8;

    // Draw two copies of the shape to enable seamless looping
    for (let copy = -1; copy <= 1; copy++) {
      const dx = copy * lw * dpr - offset;
      const pts = shapeFn(lw * dpr, lh * dpr, seed);

      ctx.beginPath();
      ctx.moveTo(dx + pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(dx + pts[i].x, pts[i].y);
      }
      ctx.lineTo(dx + lw * dpr, lh * dpr);
      ctx.lineTo(dx, lh * dpr);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, layerH * 0.5, 0, lh * dpr);
      grad.addColorStop(0, colours[0]);
      grad.addColorStop(1, colours[1]);
      ctx.fillStyle = grad;

      if (this._nightMode) {
        ctx.globalAlpha = 0.6;
      }
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  _currentPalette() {
    const landscapePalettes = PALETTES[this._landscape] || PALETTES.mountain;
    return landscapePalettes[this._timeOfDay] || Object.values(landscapePalettes)[0];
  }

  _isNightTime() {
    const h = new Date().getHours();
    return h >= 21 || h < 6;
  }

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    this._dpr = dpr;
    this._canvas.width  = this._canvas.offsetWidth  * dpr;
    this._canvas.height = this._canvas.offsetHeight * dpr;
  }
}

export { VisualController, PALETTES, LAYER_SPEEDS };
