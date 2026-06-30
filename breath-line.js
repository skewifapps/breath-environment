/**
 * breath-line.js
 * Renders the live breath line (dot + tail) and ghost line + shimmer on a canvas.
 * Subscribes to BreathTimer events — does not drive timing.
 *
 * Coordinate system: dot sits at canvas centre-x, mid-height (mid-ground level).
 * Rises on inhale, falls on exhale. Holds decelerate via easeOutQuart.
 */

// ─── Easing ──────────────────────────────────────────────────────────────────

function easeInOutSine(t) {
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

function easeOutQuart(t) {
  return 1 - Math.pow(1 - t, 4);
}

// ─── Constants ───────────────────────────────────────────────────────────────

const TAIL_MAX_PX       = 180;  // fixed pixel cap for tail length
const DOT_RADIUS        = 5;
const LINE_WEIGHT       = 2.5;
const AMPLITUDE         = 90;   // max vertical travel from centre (px, before dpr scaling)
const GHOST_BASE_ALPHA  = 0.22;
const GHOST_SHIMMER_HZ  = 0.35; // shimmer cycles per second
const TAIL_SEGMENTS     = 80;   // number of tail sample points

// ─── BreathLine ──────────────────────────────────────────────────────────────

class BreathLine {
  constructor(canvas, options = {}) {
    this._canvas  = canvas;
    this._ctx     = canvas.getContext("2d");
    this._dpr     = window.devicePixelRatio || 1;
    this._rafId   = null;
    this._running = false;

    // Current breath state
    this._phase    = "inhale";
    this._progress = 0;   // 0–1 through current phase
    this._dotY     = 0;   // current dot position relative to centre (px, logical)

    // History of dot Y positions for tail rendering (logical px, newest first)
    this._tail = [];

    // Ghost line
    this._ghostEnabled = true;
    this._shimmerT     = 0;   // time accumulator for shimmer (seconds)
    this._lastFrame    = null;

    // Colour theme (can be updated per journey)
    this._lineColour  = options.lineColour  || "#a8d8b9";
    this._ghostColour = options.ghostColour || "#7ab8d4";

    // Low-stimulation / reduced-motion flags
    this._lowStim        = options.lowStim        || false;
    this._reducedMotion  = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    this._resize();
    window.addEventListener("resize", () => this._resize());
  }

  // ─── Public API ────────────────────────────────────────────────────────────

  /** Called by BreathTimer on every "tick" event. */
  onTick(phase, progress) {
    this._phase    = phase;
    this._progress = progress;
  }

  /** Called by BreathTimer on "phase_start". */
  onPhaseStart(phase) {
    this._phase    = phase;
    this._progress = 0;
  }

  start() {
    if (this._running) return;
    this._running  = true;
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

  setGhostEnabled(enabled) {
    this._ghostEnabled = enabled;
  }

  setColours(lineColour, ghostColour) {
    this._lineColour  = lineColour;
    this._ghostColour = ghostColour;
  }

  setLowStim(enabled) {
    this._lowStim = enabled;
  }

  // ─── Core render loop ──────────────────────────────────────────────────────

  _frame(timestamp) {
    if (!this._running) return;

    const dt = this._lastFrame ? (timestamp - this._lastFrame) / 1000 : 0;
    this._lastFrame = timestamp;
    this._shimmerT += dt;

    // Compute dot Y from current phase + progress
    this._dotY = this._computeDotY(this._phase, this._progress);

    // Push to tail history
    this._tail.unshift(this._dotY);
    if (this._tail.length > TAIL_SEGMENTS) this._tail.length = TAIL_SEGMENTS;

    this._draw();
    this._rafId = requestAnimationFrame(this._frame.bind(this));
  }

  _computeDotY(phase, progress) {
    // Returns Y offset from centre: negative = up (inhale), positive = down (exhale)
    switch (phase) {
      case "inhale": {
        const t = easeInOutSine(progress);
        return -AMPLITUDE * t;           // rises to -AMPLITUDE
      }
      case "exhale": {
        const t = easeInOutSine(progress);
        return -AMPLITUDE * (1 - t);     // falls from -AMPLITUDE back to 0
      }
      case "hold_in": {
        // At top, decelerating to near-stop
        const t = easeOutQuart(progress);
        // Tiny residual drift: max 3px settle
        return -AMPLITUDE + (3 * t);
      }
      case "hold_out": {
        // At bottom (centre), decelerating to near-stop
        const t = easeOutQuart(progress);
        return 3 * (1 - t);              // settles to 0
      }
      default:
        return 0;
    }
  }

  // ─── Drawing ───────────────────────────────────────────────────────────────

  _draw() {
    const { _ctx: ctx, _canvas: canvas, _dpr: dpr } = this;
    const w  = canvas.width;
    const h  = canvas.height;
    const cx = w / 2;
    const cy = h / 2;

    ctx.clearRect(0, 0, w, h);

    // Scale all logical coordinates by dpr
    const dotX = cx;
    const dotY = cy + this._dotY * dpr;

    if (!this._lowStim) {
      this._drawGhost(ctx, cx, cy, dpr);
    }

    this._drawTail(ctx, dotX, dotY, dpr);
    this._drawDot(ctx, dotX, dotY, dpr);
  }

  _drawDot(ctx, x, y, dpr) {
    ctx.beginPath();
    ctx.arc(x, y, DOT_RADIUS * dpr, 0, Math.PI * 2);
    ctx.fillStyle = this._lineColour;
    ctx.fill();
  }

  _drawTail(ctx, dotX, dotY, dpr) {
    if (this._tail.length < 2) return;

    // Tail extends leftward from dot. Each sample is one frame back in time.
    // We space them evenly across TAIL_MAX_PX.
    const count   = this._tail.length;
    const spacing = (TAIL_MAX_PX * dpr) / TAIL_SEGMENTS;

    ctx.lineWidth = LINE_WEIGHT * dpr;

    for (let i = 0; i < count - 1; i++) {
      const x0 = dotX - i       * spacing;
      const x1 = dotX - (i + 1) * spacing;
      const y0 = (this._canvas.height / 2) + this._tail[i]     * dpr;
      const y1 = (this._canvas.height / 2) + this._tail[i + 1] * dpr;

      const alpha = (1 - i / count) * 0.85;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = this._hexToRgba(this._lineColour, alpha);
      ctx.stroke();
    }
  }

  _drawGhost(ctx, cx, cy, dpr) {
    if (!this._ghostEnabled || this._reducedMotion) return;

    // Shimmer: slow sine on opacity, independent of breath
    const shimmerAlpha = GHOST_BASE_ALPHA +
      0.08 * Math.sin(2 * Math.PI * GHOST_SHIMMER_HZ * this._shimmerT);

    // Ghost = predicted next full cycle, drawn as a sine wave extending rightward
    // It represents where the dot will be over the next full cycle duration
    const ghostPoints = 120;
    const ghostWidthPx = 220 * dpr;

    ctx.beginPath();
    for (let i = 0; i <= ghostPoints; i++) {
      const t  = i / ghostPoints;
      const gx = cx + t * ghostWidthPx;
      // Simple sine approximation for one full cycle ahead
      const gy = cy + (-AMPLITUDE * Math.sin(2 * Math.PI * t)) * dpr;

      if (i === 0) ctx.moveTo(gx, gy);
      else         ctx.lineTo(gx, gy);
    }

    ctx.strokeStyle = this._hexToRgba(this._ghostColour, shimmerAlpha);
    ctx.lineWidth   = (LINE_WEIGHT * 0.7) * dpr;
    ctx.stroke();
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    this._dpr = dpr;
    this._canvas.width  = this._canvas.offsetWidth  * dpr;
    this._canvas.height = this._canvas.offsetHeight * dpr;
  }

  _hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
  }
}

export { BreathLine };
