/**
 * canvas-bridge.js — Dual-Canvas Bridge: MediaPipe Overlay ↔ WebGL Physics
 *
 * ──────────────────────────────────────────────────────────────────────
 *  ARCHITECTURE — How Two Renderers Coexist in One requestAnimationFrame
 * ──────────────────────────────────────────────────────────────────────
 *
 *  The browser's requestAnimationFrame (rAF) callback is the SINGLE
 *  heartbeat that drives ALL rendering.  Each frame, the loop runs
 *  three independent subsystems back-to-back, synchronously:
 *
 *    rAF tick
 *    ├─ 1. MEDIAPIPE DETECTION  (throttled — every N frames)
 *    │     FaceLandmarker.detectForVideo(video, timestamp)
 *    │     → landmarks[478], blendshapes, transformation matrix
 *    │     Cost: ~4-8 ms on GPU delegate, ~12-20 ms on CPU
 *    │     Runs in a Web Worker internally (Wasm SIMD),
 *    │     but the JS call is synchronous — it blocks until done.
 *    │
 *    ├─ 2. PHYSICS + 3D SCENE  (every frame)
 *    │     Cannon.js world.step(dt)
 *    │     Three.js renderer.render(scene, camera)
 *    │     → writes pixels to the WebGL canvas (#scene-container)
 *    │     Cost: ~1-3 ms
 *    │
 *    └─ 3. 2D OVERLAY CANVAS   (every frame)
 *          Canvas 2D context draws:
 *            • face mesh wireframe, iris circles
 *            • pupil centroid + crosshairs
 *            • eye velocity vector arrow
 *            • SPV color bar at bottom
 *            • positioning guide oval
 *          Cost: ~0.5-1 ms
 *
 *  WHY THIS WORKS WITHOUT CONFLICTS:
 *  ─────────────────────────────────
 *  • The overlay canvas has `pointer-events: none` — it never
 *    intercepts mouse/touch events meant for the 3D scene.
 *
 *  • The overlay canvas is CSS-sized to exactly cover the <video>.
 *    Its internal resolution is synced to the parent's clientWidth
 *    × clientHeight × devicePixelRatio, so drawings are crisp.
 *
 *  • Three.js creates its OWN <canvas> inside #scene-container
 *    with its OWN WebGL context.  It never touches the overlay's
 *    2D context.  The two canvases live in different DOM subtrees
 *    and use different rendering APIs (WebGL vs Canvas2D).
 *
 *  • MediaPipe's FaceLandmarker runs "in the background" in the
 *    sense that its internal inference uses Web Workers + Wasm
 *    SIMD threads.  But the JS-side `detectForVideo()` call is
 *    synchronous from the caller's perspective — it posts the
 *    frame to the worker, waits for the result, and returns it.
 *    By throttling this call (every 2nd frame), we ensure the
 *    physics + 3D render still runs at full 60 FPS even when
 *    MediaPipe takes 8-12 ms on its inference frames.
 *
 *  • Canvas compositing order (CSS z-index, bottom → top):
 *      z=0  <video>            — raw webcam feed
 *      z=1  overlay canvas     — transparent 2D drawings
 *      z=2  status pills       — UI chrome (position: absolute)
 *
 *  FRAME TIMING BUDGET (60 FPS = 16.6 ms/frame):
 *  ───────────────────────────────────────────────
 *    Detection frame (every 2nd):
 *      MediaPipe:  ~6 ms  │  Physics: ~2 ms  │  Overlay: ~1 ms  │  DOM: ~1 ms
 *      Total: ~10 ms ✓ (under 16.6 ms budget)
 *
 *    Non-detection frame:
 *      Physics: ~2 ms  │  Overlay: ~1 ms  │  DOM: ~1 ms
 *      Total: ~4 ms ✓ (plenty of headroom)
 *
 * ──────────────────────────────────────────────────────────────────────
 */

// ─── Module State ───
let _overlayCanvas = null;
let _overlayCtx = null;
let _videoEl = null;
let _containerEl = null;
let _dpr = 1;
let _width = 0;
let _height = 0;
let _initialized = false;

// Frame budget tracking
let _frameTimings = { detection: 0, physics: 0, overlay: 0, total: 0 };
let _frameCount = 0;

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/**
 * Initialize the canvas bridge.
 *
 * Sets up the transparent overlay canvas that sits on top of the
 * <video> element inside the webcam wrapper.  The canvas is sized
 * to match the parent container's client dimensions × devicePixelRatio.
 *
 * DOM structure after init:
 *
 *   <div class="webcam-wrapper">     ← position: relative
 *     <video>                         ← z-index: 0 (default)
 *     <canvas class="webcam-overlay"> ← z-index: 1, pointer-events: none
 *     <div class="webcam-status">     ← z-index: 2, position: absolute
 *   </div>
 *
 * @param {object} opts
 * @param {string} opts.overlayCanvasId — id of the overlay <canvas>
 * @param {string} opts.videoId — id of the <video> element
 * @param {string} opts.containerId — id of the webcam wrapper div
 * @returns {boolean}
 */
export function initBridge(opts = {}) {
  const canvasId = opts.overlayCanvasId || 'webcam-overlay-canvas';
  const videoId = opts.videoId || 'webcam-video';
  const containerId = opts.containerId || 'webcam-wrapper';

  _overlayCanvas = document.getElementById(canvasId);
  _videoEl = document.getElementById(videoId);
  _containerEl = document.getElementById(containerId);

  if (!_overlayCanvas) {
    console.error('[CanvasBridge] Overlay canvas not found:', canvasId);
    return false;
  }
  if (!_videoEl) {
    console.error('[CanvasBridge] Video element not found:', videoId);
    return false;
  }

  // Get 2D context — willReadFrequently: false (we only draw, never read back)
  _overlayCtx = _overlayCanvas.getContext('2d');

  // Initial size sync
  syncSize();

  // Re-sync on window resize
  window.addEventListener('resize', syncSize);

  _initialized = true;
  console.log('[CanvasBridge] Initialized — overlay canvas:', _width, '×', _height, '@ DPR', _dpr);
  return true;
}

/**
 * Synchronize the overlay canvas internal resolution with its
 * CSS-rendered size.  This is critical for crisp drawing on
 * HiDPI displays — the canvas pixel grid must match the physical
 * pixel grid, not the CSS pixel grid.
 *
 * Called automatically on init and window resize.
 * Also called at the top of each draw frame as a safety net
 * (some browsers report 0 dimensions during CSS transitions).
 */
export function syncSize() {
  if (!_overlayCanvas || !_containerEl) return;

  const rect = _containerEl.getBoundingClientRect();
  if (rect.width < 5 || rect.height < 5) return; // not visible yet

  _dpr = Math.min(window.devicePixelRatio || 1, 2); // cap at 2× to save memory
  const newW = Math.round(rect.width * _dpr);
  const newH = Math.round(rect.height * _dpr);

  // Only resize if dimensions actually changed (resizing clears the canvas)
  if (_overlayCanvas.width !== newW || _overlayCanvas.height !== newH) {
    _overlayCanvas.width = newW;
    _overlayCanvas.height = newH;
    // Scale the context so all subsequent draw calls use CSS-pixel coordinates
    _overlayCtx.setTransform(_dpr, 0, 0, _dpr, 0, 0);
  }

  _width = rect.width;
  _height = rect.height;
}

/**
 * Begin a new overlay frame.  Clears the canvas to fully transparent
 * so the <video> underneath shows through.
 *
 * Call this at the start of each overlay draw pass.
 */
export function beginFrame() {
  if (!_overlayCtx) return;

  // Safety: re-sync size in case container resized since last frame
  syncSize();

  // Clear to transparent — the video beneath shows through
  _overlayCtx.save();
  _overlayCtx.setTransform(1, 0, 0, 1, 0, 0); // reset to pixel coords
  _overlayCtx.clearRect(0, 0, _overlayCanvas.width, _overlayCanvas.height);
  _overlayCtx.restore();
}

/**
 * End the current overlay frame.
 * Currently a no-op but reserved for future compositing passes.
 */
export function endFrame() {
  // Reserved for future: e.g. snapshot, frame export
}

/**
 * Get the overlay canvas 2D context for custom drawing.
 * @returns {CanvasRenderingContext2D|null}
 */
export function getContext() {
  return _overlayCtx;
}

/**
 * Get the current overlay dimensions in CSS pixels.
 * @returns {{ width: number, height: number, dpr: number }}
 */
export function getDimensions() {
  return { width: _width, height: _height, dpr: _dpr };
}

/**
 * Track a frame timing sample for performance monitoring.
 * @param {string} phase — 'detection' | 'physics' | 'overlay' | 'total'
 * @param {number} ms — elapsed milliseconds
 */
export function trackTiming(phase, ms) {
  if (phase in _frameTimings) {
    // Exponential moving average
    _frameTimings[phase] = _frameTimings[phase] * 0.9 + ms * 0.1;
  }
  if (phase === 'total') _frameCount++;
}

/**
 * Get performance statistics.
 * @returns {object}
 */
export function getStats() {
  return {
    frameCount: _frameCount,
    timings: { ..._frameTimings },
    canvasSize: { width: _width, height: _height, dpr: _dpr },
    budgetOk: _frameTimings.total < 16.6,
  };
}

/**
 * Check if the bridge is initialized.
 * @returns {boolean}
 */
export function isReady() {
  return _initialized;
}

/**
 * Destroy the bridge and release resources.
 */
export function destroy() {
  if (_overlayCtx) {
    _overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    _overlayCtx.clearRect(0, 0, _overlayCanvas?.width || 0, _overlayCanvas?.height || 0);
  }
  window.removeEventListener('resize', syncSize);
  _overlayCanvas = null;
  _overlayCtx = null;
  _videoEl = null;
  _containerEl = null;
  _initialized = false;
}
