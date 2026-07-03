/**
 * face-detector.js — Fast face & eye detection from webcam.
 *
 * Optimized for real-time performance:
 *   - Very low resolution processing (80x60)
 *   - No morphological operations (too expensive)
 *   - Simple connected component for face region
 *   - Frame skipping (reuse previous result)
 *   - Better eye region estimation using face geometry
 */

// ─── Configuration ───
const CFG = {
  // Very small processing resolution for speed
  PROC_WIDTH: 80,
  PROC_HEIGHT: 60,

  // Skin color thresholds (YCbCr) — STRICT range (face only)
  SKIN_Y_MIN: 100,
  SKIN_Y_MAX: 240,
  SKIN_CB_MIN: 100,
  SKIN_CB_MAX: 120,
  SKIN_CR_MIN: 145,
  SKIN_CR_MAX: 170,

  // Face validation — reject if too much skin (arms/body in frame)
  MIN_SKIN_RATIO: 0.05,
  MAX_SKIN_RATIO: 0.40,      // max 40% skin (reject full-body shots)

  // Eye region (relative to face bounding box)
  // These ratios are tuned for a typical webcam face at ~60cm distance
  EYE_Y_TOP: 0.22,           // eyes start 22% from top of face
  EYE_Y_BOTTOM: 0.42,        // eyes end 42% from top of face
  LEFT_EYE_X_LEFT: 0.08,     // left eye starts 8% from left of face
  LEFT_EYE_X_RIGHT: 0.42,    // left eye ends 42% from left
  RIGHT_EYE_X_LEFT: 0.58,    // right eye starts 58% from left
  RIGHT_EYE_X_RIGHT: 0.92,   // right eye ends 92% from left

  // Pupil detection
  PUPIL_SEARCH_FRAC: 0.65,   // search center 65% of eye ROI
  PUPIL_MIN_CONTRAST: 8,     // minimum brightness difference

  // Smoothing
  SMOOTH_ALPHA: 0.6,         // faster response

  // Frame skipping
  SKIP_FRAMES: 2,            // only run detection every N frames
};

// ─── State ───
let _procCanvas = null, _procCtx = null;
let _prevGray = null;
let _smoothFace = null;
let _smoothLeftEye = null;
let _smoothRightEye = null;
let _smoothPupil = null;
let _lastResult = null;
let _frameSkipCount = 0;
let _lastFace = null;
let _framesWithoutFace = 0;

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

export function init() {
  _procCanvas = document.createElement('canvas');
  _procCanvas.width = CFG.PROC_WIDTH;
  _procCanvas.height = CFG.PROC_HEIGHT;
  _procCtx = _procCanvas.getContext('2d', { willReadFrequently: true });
  _prevGray = null;
  _smoothFace = null;
  _smoothLeftEye = null;
  _smoothRightEye = null;
  _smoothPupil = null;
  _lastResult = null;
  _frameSkipCount = 0;
  _lastFace = null;
  _framesWithoutFace = 0;
}

/**
 * Detect face and eyes from video frame.
 * Skips frames for performance — returns cached result between detections.
 * @returns {{ face, leftEye, rightEye, pupil, confidence } | null}
 */
export function detect(video, displayWidth, displayHeight) {
  if (!video || video.readyState < 2) return null;

  // Frame skipping — return cached result
  _frameSkipCount++;
  if (_frameSkipCount < CFG.SKIP_FRAMES && _lastResult) {
    return _lastResult;
  }
  _frameSkipCount = 0;

  // Draw to tiny processing canvas
  _procCtx.drawImage(video, 0, 0, CFG.PROC_WIDTH, CFG.PROC_HEIGHT);
  const imgData = _procCtx.getImageData(0, 0, CFG.PROC_WIDTH, CFG.PROC_HEIGHT);
  const pixels = imgData.data;

  // Fast skin detection + face bounding box in one pass
  const face = _detectFaceFast(pixels);

  if (!face) {
    // Use last known face position for a few frames
    if (_lastFace && _framesWithoutFace < 15) {
      _framesWithoutFace++;
      return _lastResult;
    }
    _lastResult = null;
    return null;
  }

  _framesWithoutFace = 0;
  _lastFace = { ...face };

  // Estimate eye regions using face geometry
  const leftEye = _estimateEyeRegion(face, 'left');
  const rightEye = _estimateEyeRegion(face, 'right');

  // Find pupil centers (fast — only search eye ROI)
  const leftPupil = _findPupil(pixels, leftEye);
  const rightPupil = _findPupil(pixels, rightEye);
  const pupil = {
    x: (leftPupil.x + rightPupil.x) / 2,
    y: (leftPupil.y + rightPupil.y) / 2,
    leftX: leftPupil.x,
    leftY: leftPupil.y,
    rightX: rightPupil.x,
    rightY: rightPupil.y,
  };

  // Scale to display coordinates
  const scaleX = displayWidth / CFG.PROC_WIDTH;
  const scaleY = displayHeight / CFG.PROC_HEIGHT;

  const result = {
    face: _scaleBox(face, scaleX, scaleY),
    leftEye: _scaleBox(leftEye, scaleX, scaleY),
    rightEye: _scaleBox(rightEye, scaleX, scaleY),
    pupil: {
      x: pupil.x * scaleX,
      y: pupil.y * scaleY,
      leftX: pupil.leftX * scaleX,
      leftY: pupil.leftY * scaleY,
      rightX: pupil.rightX * scaleX,
      rightY: pupil.rightY * scaleY,
    },
    confidence: _computeConfidence(face),
    timestamp: performance.now(),
  };

  // Temporal smoothing
  _smoothResult(result);
  _lastResult = result;

  return result;
}

// ═══════════════════════════════════════════════════
// Fast face detection (single pass)
// ═══════════════════════════════════════════════════

function _detectFaceFast(pixels) {
  const w = CFG.PROC_WIDTH;
  const h = CFG.PROC_HEIGHT;
  const totalPixels = w * h;
  const cx_frame = w / 2;
  const cy_frame = h / 2;

  // Single pass: skin detection + center-weighted centroid
  let skinCount = 0;
  let weightedSumX = 0, weightedSumY = 0, totalWeight = 0;
  let minX = w, maxX = 0, minY = h, maxY = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];

      // Fast YCbCr conversion
      const y_val = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.169 * r - 0.331 * g + 0.500 * b;
      const cr = 128 + 0.500 * r - 0.419 * g - 0.081 * b;

      if (y_val >= CFG.SKIN_Y_MIN && y_val <= CFG.SKIN_Y_MAX &&
          cb >= CFG.SKIN_CB_MIN && cb <= CFG.SKIN_CB_MAX &&
          cr >= CFG.SKIN_CR_MIN && cr <= CFG.SKIN_CR_MAX) {
        skinCount++;

        // Weight: prefer pixels closer to frame center (face should be centered)
        const dx = (x - cx_frame) / cx_frame;
        const dy = (y - cy_frame) / cy_frame;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const weight = Math.max(0.1, 1 - dist * 0.7); // center=1, edges=0.3

        weightedSumX += x * weight;
        weightedSumY += y * weight;
        totalWeight += weight;

        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Validate
  const skinRatio = skinCount / totalPixels;
  if (skinRatio < CFG.MIN_SKIN_RATIO || skinRatio > CFG.MAX_SKIN_RATIO) return null;

  const faceW = maxX - minX;
  const faceH = maxY - minY;
  if (faceW < 10 || faceH < 10) return null;

  // Use center-weighted centroid for face position
  if (totalWeight > 0) {
    const cx = weightedSumX / totalWeight;
    const cy = weightedSumY / totalWeight;

    // Use bounding box size (already computed), centered on centroid
    return {
      x: Math.max(0, Math.round(cx - faceW / 2)),
      y: Math.max(0, Math.round(cy - faceH / 2)),
      w: Math.min(w, Math.round(faceW)),
      h: Math.min(h, Math.round(faceH)),
    };
  }

  return { x: minX, y: minY, w: faceW, h: faceH };
}

// ═══════════════════════════════════════════════════
// Eye region estimation (tuned for webcam face)
// ═══════════════════════════════════════════════════

function _estimateEyeRegion(face, side) {
  const yTop = face.y + face.h * CFG.EYE_Y_TOP;
  const yBottom = face.y + face.h * CFG.EYE_Y_BOTTOM;
  const eyeH = yBottom - yTop;

  let xLeft, xRight;
  if (side === 'left') {
    xLeft = face.x + face.w * CFG.LEFT_EYE_X_LEFT;
    xRight = face.x + face.w * CFG.LEFT_EYE_X_RIGHT;
  } else {
    xLeft = face.x + face.w * CFG.RIGHT_EYE_X_LEFT;
    xRight = face.x + face.w * CFG.RIGHT_EYE_X_RIGHT;
  }

  const x = Math.max(0, Math.round(xLeft));
  const y = Math.max(0, Math.round(yTop));
  const w = Math.min(CFG.PROC_WIDTH - x, Math.round(xRight - xLeft));
  const h = Math.min(CFG.PROC_HEIGHT - y, Math.round(eyeH));

  return { x, y, w: Math.max(1, w), h: Math.max(1, h) };
}

// ═══════════════════════════════════════════════════
// Pupil detection (fast — only searches eye ROI)
// ═══════════════════════════════════════════════════

function _findPupil(pixels, eye) {
  const w = CFG.PROC_WIDTH;

  // Search center region of eye ROI
  const marginX = Math.round(eye.w * (1 - CFG.PUPIL_SEARCH_FRAC) / 2);
  const marginY = Math.round(eye.h * (1 - CFG.PUPIL_SEARCH_FRAC) / 2);
  const sx = Math.max(0, eye.x + marginX);
  const sy = Math.max(0, eye.y + marginY);
  const ex = Math.min(CFG.PROC_WIDTH, eye.x + eye.w - marginX);
  const ey = Math.min(CFG.PROC_HEIGHT, eye.y + eye.h - marginY);

  if (sx >= ex || sy >= ey) {
    return { x: eye.x + eye.w / 2, y: eye.y + eye.h / 2 };
  }

  let darkest = 255;
  let darkX = (sx + ex) / 2;
  let darkY = (sy + ey) / 2;
  let totalBright = 0;
  let count = 0;

  // Scan every pixel in eye ROI (small area, fast)
  for (let y = sy; y < ey; y++) {
    for (let x = sx; x < ex; x++) {
      const idx = (y * w + x) * 4;
      const brightness = (pixels[idx] + pixels[idx + 1] + pixels[idx + 2]) / 3;
      totalBright += brightness;
      count++;
      if (brightness < darkest) {
        darkest = brightness;
        darkX = x;
        darkY = y;
      }
    }
  }

  const avgBright = count > 0 ? totalBright / count : 128;
  const contrast = avgBright - darkest;

  if (contrast < CFG.PUPIL_MIN_CONTRAST) {
    return { x: eye.x + eye.w / 2, y: eye.y + eye.h / 2 };
  }

  // Weighted centroid refinement (small search area)
  let sumX = 0, sumY = 0, sumW = 0;
  const sr = 2;
  for (let dy = -sr; dy <= sr; dy++) {
    for (let dx = -sr; dx <= sr; dx++) {
      const px = darkX + dx;
      const py = darkY + dy;
      if (px < 0 || px >= CFG.PROC_WIDTH || py < 0 || py >= CFG.PROC_HEIGHT) continue;
      const idx = (py * w + px) * 4;
      const brightness = (pixels[idx] + pixels[idx + 1] + pixels[idx + 2]) / 3;
      const weight = Math.max(0, avgBright - brightness);
      sumX += px * weight;
      sumY += py * weight;
      sumW += weight;
    }
  }

  if (sumW > 0) return { x: sumX / sumW, y: sumY / sumW };
  return { x: darkX, y: darkY };
}

// ═══════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════

function _computeConfidence(face) {
  if (!face) return 0;
  const area = face.w * face.h;
  const expected = CFG.PROC_WIDTH * CFG.PROC_HEIGHT * 0.12;
  return Math.max(0.3, Math.min(1, area / expected));
}

function _smoothResult(result) {
  const a = CFG.SMOOTH_ALPHA;
  if (!_smoothFace) {
    _smoothFace = { ...result.face };
    _smoothLeftEye = { ...result.leftEye };
    _smoothRightEye = { ...result.rightEye };
    _smoothPupil = { ...result.pupil };
  } else {
    _smoothFace.x += (result.face.x - _smoothFace.x) * a;
    _smoothFace.y += (result.face.y - _smoothFace.y) * a;
    _smoothFace.w += (result.face.w - _smoothFace.w) * a;
    _smoothFace.h += (result.face.h - _smoothFace.h) * a;
    _smoothLeftEye.x += (result.leftEye.x - _smoothLeftEye.x) * a;
    _smoothLeftEye.y += (result.leftEye.y - _smoothLeftEye.y) * a;
    _smoothLeftEye.w += (result.leftEye.w - _smoothLeftEye.w) * a;
    _smoothLeftEye.h += (result.leftEye.h - _smoothLeftEye.h) * a;
    _smoothRightEye.x += (result.rightEye.x - _smoothRightEye.x) * a;
    _smoothRightEye.y += (result.rightEye.y - _smoothRightEye.y) * a;
    _smoothRightEye.w += (result.rightEye.w - _smoothRightEye.w) * a;
    _smoothRightEye.h += (result.rightEye.h - _smoothRightEye.h) * a;
    _smoothPupil.x += (result.pupil.x - _smoothPupil.x) * a;
    _smoothPupil.y += (result.pupil.y - _smoothPupil.y) * a;
    _smoothPupil.leftX += (result.pupil.leftX - _smoothPupil.leftX) * a;
    _smoothPupil.leftY += (result.pupil.leftY - _smoothPupil.leftY) * a;
    _smoothPupil.rightX += (result.pupil.rightX - _smoothPupil.rightX) * a;
    _smoothPupil.rightY += (result.pupil.rightY - _smoothPupil.rightY) * a;
  }
  result.face = { ..._smoothFace };
  result.leftEye = { ..._smoothLeftEye };
  result.rightEye = { ..._smoothRightEye };
  result.pupil = { ..._smoothPupil };
}

function _scaleBox(box, sx, sy) {
  return { x: box.x * sx, y: box.y * sy, w: box.w * sx, h: box.h * sy };
}
