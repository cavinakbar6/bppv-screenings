/**
 * mediapipe-detector.js — MediaPipe Face Mesh + Iris integration.
 *
 * Uses @mediapipe/tasks-vision FaceLandmarker for:
 *   - 478 3D face landmarks (sub-pixel accuracy)
 *   - Iris tracking (left + right pupil center)
 *   - Face blendshapes (blink detection, eye openness)
 *   - Head pose estimation (rotation matrix)
 *
 * Replaces custom YCbCr skin segmentation + optical flow with
 * production-grade ML inference running entirely client-side via Wasm.
 */

// ─── MediaPipe imports (CDN) ───
import {
  FaceLandmarker,
  FilesetResolver,
  DrawingUtils,
} from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs';

// ─── Configuration ───
const CFG = {
  // Model
  MODEL_URL: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm',
  DELEGATE: 'GPU',       // 'GPU' (WebGL) or 'CPU' (Wasm SIMD)

  // Iris landmark indices in the 478-point face mesh
  // Left iris center: landmark 468 (or average of 468-472)
  // Right iris center: landmark 473 (or average of 473-477)
  LEFT_IRIS_CENTER: 468,
  RIGHT_IRIS_CENTER: 473,
  LEFT_IRIS_INDICES: [468, 469, 470, 471, 472],
  RIGHT_IRIS_INDICES: [473, 474, 475, 476, 477],

  // Key face landmarks for head pose
  NOSE_TIP: 1,
  CHIN: 152,
  LEFT_EYE_OUTER: 33,
  RIGHT_EYE_OUTER: 263,
  LEFT_MOUTH: 61,
  RIGHT_MOUTH: 291,

  // Eye contour landmarks for blink detection
  LEFT_EYE_TOP: [159, 158, 157, 173],
  LEFT_EYE_BOTTOM: [145, 144, 163, 7],
  RIGHT_EYE_TOP: [386, 385, 384, 398],
  RIGHT_EYE_BOTTOM: [374, 373, 390, 249],

  // Smoothing
  SMOOTH_ALPHA: 0.55,
  SMOOTH_ALPHA_POSE: 0.4,
};

// ─── State ───
let _faceLandmarker = null;
let _ready = false;
let _lastResult = null;
let _smoothPupil = { leftX: 0, leftY: 0, rightX: 0, rightY: 0, x: 0, y: 0 };
let _smoothPose = { roll: 0, pitch: 0, yaw: 0 };
let _prevPupil = null;
let _velocity = { velX: 0, velY: 0 };
let _frameCount = 0;

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/**
 * Initialize MediaPipe FaceLandmarker.
 * Must be called before detect().
 * @param {object} options — { delegate: 'GPU'|'CPU' }
 * @returns {Promise<boolean>}
 */
export async function init(options = {}) {
  if (_ready) return true;

  try {
    console.log('[MediaPipe] Initializing FaceLandmarker…');

    const filesetResolver = await FilesetResolver.forVisionTasks(CFG.MODEL_URL);

    _faceLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
      baseOptions: {
        modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task',
        delegate: options.delegate || CFG.DELEGATE,
      },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    _ready = true;
    console.log('[MediaPipe] FaceLandmarker ready ✓');
    return true;
  } catch (e) {
    console.error('[MediaPipe] Init failed:', e);
    _ready = false;
    return false;
  }
}

/**
 * Detect face landmarks + iris from video frame.
 * @param {HTMLVideoElement} video
 * @param {number} displayWidth
 * @param {number} displayHeight
 * @returns {object|null} detection result
 */
export function detect(video, displayWidth, displayHeight) {
  if (!_ready || !_faceLandmarker || !video || video.readyState < 2) return null;

  _frameCount++;
  const timestamp = performance.now();

  let results;
  try {
    results = _faceLandmarker.detectForVideo(video, timestamp);
  } catch (e) {
    console.warn('[MediaPipe] Detection error:', e);
    return null;
  }

  if (!results || !results.faceLandmarks || results.faceLandmarks.length === 0) {
    _lastResult = null;
    return null;
  }

  const landmarks = results.faceLandmarks[0]; // first face
  const blendshapes = results.faceBlendshapes?.[0]?.categories || [];
  const transformMatrix = results.facialTransformationMatrixes?.[0];

  // ── Extract iris centers ──
  const leftIris = _getIrisCenter(landmarks, CFG.LEFT_IRIS_INDICES);
  const rightIris = _getIrisCenter(landmarks, CFG.RIGHT_IRIS_INDICES);

  // Scale to display coordinates
  const pupil = {
    leftX: leftIris.x * displayWidth,
    leftY: leftIris.y * displayHeight,
    rightX: rightIris.x * displayWidth,
    rightY: rightIris.y * displayHeight,
    x: ((leftIris.x + rightIris.x) / 2) * displayWidth,
    y: ((leftIris.y + rightIris.y) / 2) * displayHeight,
    leftIrisRadius: leftIris.radius * displayWidth,
    rightIrisRadius: rightIris.radius * displayWidth,
  };

  // ── Eye openness from blendshapes ──
  const leftEyeBlink = _getBlendshape(blendshapes, 'eyeBlinkLeft');
  const rightEyeBlink = _getBlendshape(blendshapes, 'eyeBlinkRight');
  const eyeOpenness = {
    left: 1 - leftEyeBlink,
    right: 1 - rightEyeBlink,
  };

  // ── Head pose from transformation matrix ──
  const pose = _extractHeadPose(transformMatrix);

  // ── Face bounding box from landmarks ──
  const face = _computeFaceBBox(landmarks, displayWidth, displayHeight);

  // ── Eye bounding boxes ──
  const leftEye = _computeEyeBBox(landmarks, 'left', displayWidth, displayHeight);
  const rightEye = _computeEyeBBox(landmarks, 'right', displayWidth, displayHeight);

  // ── Temporal smoothing ──
  _smoothPupil.leftX += (pupil.leftX - _smoothPupil.leftX) * CFG.SMOOTH_ALPHA;
  _smoothPupil.leftY += (pupil.leftY - _smoothPupil.leftY) * CFG.SMOOTH_ALPHA;
  _smoothPupil.rightX += (pupil.rightX - _smoothPupil.rightX) * CFG.SMOOTH_ALPHA;
  _smoothPupil.rightY += (pupil.rightY - _smoothPupil.rightY) * CFG.SMOOTH_ALPHA;
  _smoothPupil.x += (pupil.x - _smoothPupil.x) * CFG.SMOOTH_ALPHA;
  _smoothPupil.y += (pupil.y - _smoothPupil.y) * CFG.SMOOTH_ALPHA;

  if (pose) {
    _smoothPose.roll += (pose.roll - _smoothPose.roll) * CFG.SMOOTH_ALPHA_POSE;
    _smoothPose.pitch += (pose.pitch - _smoothPose.pitch) * CFG.SMOOTH_ALPHA_POSE;
    _smoothPose.yaw += (pose.yaw - _smoothPose.yaw) * CFG.SMOOTH_ALPHA_POSE;
  }

  // ── Compute eye velocity (degrees/second) ──
  if (_prevPupil) {
    const dt = Math.max((timestamp - _prevPupil.timestamp) / 1000, 0.001);
    _velocity.velX = (_smoothPupil.x - _prevPupil.x) / dt;
    _velocity.velY = (_smoothPupil.y - _prevPupil.y) / dt;
  }
  _prevPupil = { x: _smoothPupil.x, y: _smoothPupil.y, timestamp };

  // ── Compute confidence ──
  const confidence = _computeConfidence(landmarks, eyeOpenness);

  const result = {
    face,
    leftEye,
    rightEye,
    pupil: { ..._smoothPupil },
    eyeOpenness,
    pose: { ..._smoothPose },
    velocity: { ..._velocity },
    landmarks,         // raw 478 landmarks (for overlay drawing)
    blendshapes,
    confidence,
    timestamp,
  };

  _lastResult = result;
  return result;
}

/**
 * Get last detection result (for frame-skipping).
 */
export function getLastResult() {
  return _lastResult;
}

/**
 * Check if MediaPipe is ready.
 */
export function isReady() {
  return _ready;
}

/**
 * Draw face mesh overlay on canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} detection — from detect()
 * @param {number} w — canvas width
 * @param {number} h — canvas height
 */
export function drawOverlay(ctx, detection, w, h) {
  if (!detection || !detection.landmarks) return;

  const lm = detection.landmarks;

  // Draw iris circles
  ctx.strokeStyle = 'rgba(15,118,110,0.7)';
  ctx.lineWidth = 1.5;
  const drawIris = (indices, color) => {
    const pts = indices.map(i => ({ x: lm[i].x * w, y: lm[i].y * h }));
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, detection.pupil.leftIrisRadius || 4, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.stroke();
  };

  drawIris(CFG.LEFT_IRIS_INDICES, 'rgba(37,99,235,0.8)');
  drawIris(CFG.RIGHT_IRIS_INDICES, 'rgba(37,99,235,0.8)');

  // Draw eye contours
  ctx.strokeStyle = 'rgba(5,150,105,0.5)';
  ctx.lineWidth = 1;
  _drawLandmarkContour(ctx, lm, [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246], w, h);
  _drawLandmarkContour(ctx, lm, [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466], w, h);

  // Draw pupil centroids
  ctx.fillStyle = 'rgba(220,38,38,0.9)';
  ctx.beginPath();
  ctx.arc(detection.pupil.leftX, detection.pupil.leftY, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(detection.pupil.rightX, detection.pupil.rightY, 4, 0, Math.PI * 2);
  ctx.fill();

  // Draw crosshairs
  ctx.strokeStyle = 'rgba(220,38,38,0.5)';
  ctx.lineWidth = 1;
  for (const px of [detection.pupil.leftX, detection.pupil.rightX]) {
    const py = px === detection.pupil.leftX ? detection.pupil.leftY : detection.pupil.rightY;
    ctx.beginPath();
    ctx.moveTo(px - 8, py);
    ctx.lineTo(px + 8, py);
    ctx.moveTo(px, py - 8);
    ctx.lineTo(px, py + 8);
    ctx.stroke();
  }

  // Draw velocity vector
  if (Math.abs(detection.velocity.velX) > 5 || Math.abs(detection.velocity.velY) > 5) {
    ctx.strokeStyle = 'rgba(5,150,105,0.9)';
    ctx.lineWidth = 2;
    const cx = detection.pupil.x;
    const cy = detection.pupil.y;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + detection.velocity.velX * 0.1, cy + detection.velocity.velY * 0.1);
    ctx.stroke();
  }

  // Face oval
  ctx.strokeStyle = 'rgba(15,118,110,0.3)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10];
  _drawLandmarkContour(ctx, lm, FACE_OVAL, w, h);
  ctx.setLineDash([]);
}

/**
 * Cleanup resources.
 */
export function destroy() {
  if (_faceLandmarker) {
    _faceLandmarker.close();
    _faceLandmarker = null;
  }
  _ready = false;
  _lastResult = null;
}

// ═══════════════════════════════════════════════════
// Internal helpers
// ═══════════════════════════════════════════════════

/**
 * Get iris center from landmark indices.
 * @param {Array} landmarks — 478 face landmarks
 * @param {Array} indices — iris landmark indices
 * @returns {{ x, y, radius }}
 */
function _getIrisCenter(landmarks, indices) {
  let sumX = 0, sumY = 0, sumZ = 0;
  const n = indices.length;
  for (const idx of indices) {
    const lm = landmarks[idx];
    sumX += lm.x;
    sumY += lm.y;
    sumZ += lm.z;
  }
  // Estimate iris radius from landmark spread
  const cx = sumX / n;
  const cy = sumY / n;
  let maxDist = 0;
  for (const idx of indices) {
    const lm = landmarks[idx];
    const d = Math.sqrt((lm.x - cx) ** 2 + (lm.y - cy) ** 2);
    if (d > maxDist) maxDist = d;
  }
  return { x: cx, y: cy, z: sumZ / n, radius: maxDist };
}

/**
 * Extract head pose from facial transformation matrix.
 * Returns Euler angles (roll, pitch, yaw) in degrees.
 */
function _extractHeadPose(matrix) {
  if (!matrix) return null;

  // The matrix is a Float32Array[16] (4x4 column-major)
  // Extract rotation part (3x3) and convert to Euler angles
  const m = matrix;

  // Column-major: m[col*4 + row]
  const r00 = m[0], r01 = m[4], r02 = m[8];
  const r10 = m[1], r11 = m[5], r12 = m[9];
  const r20 = m[2], r21 = m[6], r22 = m[10];

  // Euler angles (ZYX convention)
  const pitch = Math.asin(-Math.max(-1, Math.min(1, r20)));
  const yaw = Math.atan2(r10, r00);
  const roll = Math.atan2(r21, r22);

  return {
    roll: roll * (180 / Math.PI),
    pitch: pitch * (180 / Math.PI),
    yaw: yaw * (180 / Math.PI),
  };
}

/**
 * Get blendshape value by name.
 */
function _getBlendshape(blendshapes, name) {
  const bs = blendshapes.find(b => b.categoryName === name);
  return bs ? bs.score : 0;
}

/**
 * Compute face bounding box from landmarks.
 */
function _computeFaceBBox(landmarks, w, h) {
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const lm of landmarks) {
    if (lm.x < minX) minX = lm.x;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.y > maxY) maxY = lm.y;
  }
  return {
    x: minX * w,
    y: minY * h,
    w: (maxX - minX) * w,
    h: (maxY - minY) * h,
  };
}

/**
 * Compute eye bounding box from landmarks.
 */
function _computeEyeBBox(landmarks, side, w, h) {
  const indices = side === 'left'
    ? [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246]
    : [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];

  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const idx of indices) {
    const lm = landmarks[idx];
    if (lm.x < minX) minX = lm.x;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.y > maxY) maxY = lm.y;
  }
  return {
    x: minX * w,
    y: minY * h,
    w: (maxX - minX) * w,
    h: (maxY - minY) * h,
  };
}

/**
 * Compute detection confidence.
 */
function _computeConfidence(landmarks, eyeOpenness) {
  // Use eye openness as primary confidence signal
  const eyeConf = (eyeOpenness.left + eyeOpenness.right) / 2;

  // Use landmark spread (face should be reasonably sized)
  const face = _computeFaceBBox(landmarks, 1, 1);
  const faceArea = face.w * face.h;
  const sizeConf = faceArea > 0.01 && faceArea < 0.8 ? 1 : 0.5;

  return Math.max(0.1, Math.min(1, eyeConf * sizeConf));
}

/**
 * Draw a contour from landmark indices.
 */
function _drawLandmarkContour(ctx, landmarks, indices, w, h) {
  if (indices.length < 2) return;
  ctx.beginPath();
  const first = landmarks[indices[0]];
  ctx.moveTo(first.x * w, first.y * h);
  for (let i = 1; i < indices.length; i++) {
    const lm = landmarks[indices[i]];
    ctx.lineTo(lm.x * w, lm.y * h);
  }
  ctx.closePath();
  ctx.stroke();
}
