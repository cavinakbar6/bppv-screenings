/**
 * eye-tracker.js — Bridge between MediaPipe detections and DSP pipeline.
 *
 * Takes raw MediaPipe face mesh data and extracts:
 *   - Pupil coordinates (x, y) per frame
 *   - Eye velocity (horizontal + vertical)
 *   - Blink detection and eye openness
 *   - Head pose (roll, pitch, yaw)
 *
 * Feeds into the Signal Processing pipeline for nystagmus analysis.
 *
 * Replaces the old optical-flow.js approach with sub-pixel MediaPipe
 * iris landmark tracking.
 */

// ─── Configuration ───
const CFG = {
  // Velocity computation
  VELOCITY_SMOOTH_ALPHA: 0.5,    // EMA smoothing on velocity
  MAX_VELOCITY: 100,              // °/s clamp

  // Blink handling
  BLINK_THRESHOLD: 0.3,           // eye openness below this = blink
  BLINK_HOLD_FRAMES: 3,           // hold last pupil position during blink

  // Coordinate normalization
  // MediaPipe outputs normalized [0,1] coordinates
  // We convert to approximate degrees using field-of-view assumption
  FOV_HORIZONTAL: 60,             // degrees (typical webcam)
  FOV_VERTICAL: 45,               // degrees
};

// ─── State ───
let _prevPupil = null;
let _prevTimestamp = 0;
let _smoothVelX = 0;
let _smoothVelY = 0;
let _blinkHoldCount = 0;
let _lastGoodPupil = null;
let _initialized = false;

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/**
 * Initialize eye tracker.
 */
export function init() {
  _prevPupil = null;
  _prevTimestamp = 0;
  _smoothVelX = 0;
  _smoothVelY = 0;
  _blinkHoldCount = 0;
  _lastGoodPupil = null;
  _initialized = true;
}

/**
 * Process a MediaPipe detection result and extract eye metrics.
 * @param {object} detection — from mediapipe-detector.detect()
 * @returns {object} eye metrics
 */
export function processDetection(detection) {
  if (!_initialized || !detection) return _zero();

  const { pupil, eyeOpenness, pose, velocity, confidence, timestamp } = detection;

  // ── Blink handling ──
  const isBlinking = eyeOpenness.left < CFG.BLINK_THRESHOLD
                  || eyeOpenness.right < CFG.BLINK_THRESHOLD;

  if (isBlinking) {
    _blinkHoldCount++;
    // During blink, use last known good position
    if (_lastGoodPupil && _blinkHoldCount < CFG.BLINK_HOLD_FRAMES) {
      return {
        pupilX: _lastGoodPupil.x,
        pupilY: _lastGoodPupil.y,
        velX: 0,
        velY: 0,
        rawVelX: 0,
        rawVelY: 0,
        eyeOpenness,
        pose,
        isBlinking: true,
        confidence: confidence * 0.3,
        timestamp,
      };
    }
    // Extended blink — return zero velocity
    return {
      pupilX: pupil.x,
      pupilY: pupil.y,
      velX: 0,
      velY: 0,
      rawVelX: 0,
      rawVelY: 0,
      eyeOpenness,
      pose,
      isBlinking: true,
      confidence: confidence * 0.1,
      timestamp,
    };
  }

  _blinkHoldCount = 0;
  _lastGoodPupil = { x: pupil.x, y: pupil.y };

  // ── Compute velocity from MediaPipe velocity data ──
  // MediaPipe provides sub-pixel pupil coordinates
  // velocity.velX/velY are in pixels/second from the detector
  // Convert to approximate degrees/second
  const rawVelX = velocity.velX * (CFG.FOV_HORIZONTAL / (detection.face?.w || 320));
  const rawVelY = velocity.velY * (CFG.FOV_VERTICAL / (detection.face?.h || 240));

  // Clamp
  const clampedVelX = Math.max(-CFG.MAX_VELOCITY, Math.min(CFG.MAX_VELOCITY, rawVelX));
  const clampedVelY = Math.max(-CFG.MAX_VELOCITY, Math.min(CFG.MAX_VELOCITY, rawVelY));

  // EMA smoothing
  _smoothVelX = _smoothVelX * (1 - CFG.VELOCITY_SMOOTH_ALPHA) + clampedVelX * CFG.VELOCITY_SMOOTH_ALPHA;
  _smoothVelY = _smoothVelY * (1 - CFG.VELOCITY_SMOOTH_ALPHA) + clampedVelY * CFG.VELOCITY_SMOOTH_ALPHA;

  // Guard NaN
  if (!isFinite(_smoothVelX)) _smoothVelX = 0;
  if (!isFinite(_smoothVelY)) _smoothVelY = 0;

  _prevPupil = { x: pupil.x, y: pupil.y };
  _prevTimestamp = timestamp;

  return {
    pupilX: pupil.x,
    pupilY: pupil.y,
    velX: _smoothVelX,
    velY: _smoothVelY,
    rawVelX: clampedVelX,
    rawVelY: clampedVelY,
    eyeOpenness,
    pose,
    isBlinking: false,
    confidence,
    timestamp,
  };
}

/**
 * Reset tracker state.
 */
export function reset() {
  _prevPupil = null;
  _prevTimestamp = 0;
  _smoothVelX = 0;
  _smoothVelY = 0;
  _blinkHoldCount = 0;
  _lastGoodPupil = null;
}

// ═══════════════════════════════════════════════════
// Internal
// ═══════════════════════════════════════════════════

function _zero() {
  return {
    pupilX: 0, pupilY: 0,
    velX: 0, velY: 0,
    rawVelX: 0, rawVelY: 0,
    eyeOpenness: { left: 1, right: 1 },
    pose: { roll: 0, pitch: 0, yaw: 0 },
    isBlinking: false,
    confidence: 0,
    timestamp: 0,
  };
}
