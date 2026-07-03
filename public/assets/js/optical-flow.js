/**
 * optical-flow.js — Simple, robust eye motion detection.
 *
 * Strategy: Instead of trying to precisely locate the eyes,
 * we track motion in the UPPER-CENTER of the face bounding box
 * (where the eyes naturally are when looking at a webcam).
 *
 * Uses weighted centroid of dark pixels (pupil tracking).
 */

// ─── State ───
let _prevDarkCentroid = null;
let _smoothVelX = 0;
let _smoothVelY = 0;
let _initialized = false;

const SMOOTH = 0.35;
const MAX_VEL = 12;

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

export function init(width, height) {
  _prevDarkCentroid = null;
  _smoothVelX = 0;
  _smoothVelY = 0;
  _initialized = true;
}

/**
 * Compute eye velocity from webcam frame + face region.
 *
 * @param {ImageData} frameData — full frame image data
 * @param {{ x, y, w, h }} faceROI — face bounding box in frame coordinates
 * @param {number} frameWidth
 * @param {number} frameHeight
 * @returns {{ velX, velY, rawVelX, rawVelY, confidence, motionEnergy }}
 */
export function compute(frameData, faceROI, frameWidth, frameHeight) {
  if (!_initialized) return zero();

  const data = frameData.data;

  // Eye region: upper 40% of face, center 70% horizontally
  const ex = Math.round(faceROI.x + faceROI.w * 0.15);
  const ey = Math.round(faceROI.y + faceROI.h * 0.15);
  const ew = Math.round(faceROI.w * 0.70);
  const eh = Math.round(faceROI.h * 0.35);

  // Clamp to frame
  const sx = Math.max(0, ex);
  const sy = Math.max(0, ey);
  const ex2 = Math.min(frameWidth, ex + ew);
  const ey2 = Math.min(frameHeight, ey + eh);

  if (ex2 - sx < 3 || ey2 - sy < 3) return zero();

  // Find weighted centroid of dark pixels (pupil candidates)
  let sumX = 0, sumY = 0, totalWeight = 0;
  let totalBright = 0;
  let count = 0;

  for (let y = sy; y < ey2; y += 2) {
    for (let x = sx; x < ex2; x += 2) {
      const idx = (y * frameWidth + x) * 4;
      const gray = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      totalBright += gray;
      count++;

      // Dark pixels get higher weight (likely pupil)
      const weight = Math.max(0, 180 - gray);
      if (weight > 10) {
        sumX += x * weight;
        sumY += y * weight;
        totalWeight += weight;
      }
    }
  }

  if (totalWeight < 1 || count < 1) return zero();

  const cx = sumX / totalWeight;
  const cy = sumY / totalWeight;
  const avgBright = totalBright / count;

  // Velocity = centroid shift
  let velX = 0, velY = 0;
  if (_prevDarkCentroid) {
    velX = cx - _prevDarkCentroid.x;
    velY = cy - _prevDarkCentroid.y;
  }
  _prevDarkCentroid = { x: cx, y: cy };

  // Clamp and smooth
  velX = Math.max(-MAX_VEL, Math.min(MAX_VEL, velX));
  velY = Math.max(-MAX_VEL, Math.min(MAX_VEL, velY));
  _smoothVelX = _smoothVelX * (1 - SMOOTH) + velX * SMOOTH;
  _smoothVelY = _smoothVelY * (1 - SMOOTH) + velY * SMOOTH;

  // Guard against NaN/Infinity
  if (!isFinite(_smoothVelX)) _smoothVelX = 0;
  if (!isFinite(_smoothVelY)) _smoothVelY = 0;

  // Confidence based on contrast (eye area should be darker than surroundings)
  const contrast = Math.min(1, (avgBright < 120 ? (180 - avgBright) / 60 : 0.3));

  return {
    velX: _smoothVelX,
    velY: _smoothVelY,
    rawVelX: velX,
    rawVelY: velY,
    confidence: Math.max(0.2, contrast),
    motionEnergy: Math.abs(velX) + Math.abs(velY),
  };
}

export function reset() {
  _prevDarkCentroid = null;
  _smoothVelX = 0;
  _smoothVelY = 0;
}

function zero() {
  return { velX: 0, velY: 0, rawVelX: 0, rawVelY: 0, confidence: 0, motionEnergy: 0 };
}
