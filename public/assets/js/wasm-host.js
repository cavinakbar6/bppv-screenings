/**
 * wasm-host.js — Pure-JS vestibular physics engine.
 *
 * Models the vestibular system as:
 *   - Otolith: damped spring responding to sustained head tilt
 *   - 3 semicircular canals: cupula deflection driven by head VELOCITY
 *     (physiologically accurate — cupula responds to angular acceleration)
 *
 * The Dix-Hallpike maneuver creates velocity during head transitions,
 * which deflects the cupula and produces nystagmus.
 */

// ─── State ───
let _time = 0;
let _otoX = 0, _otoV = 0;
let _prevHeadAx = 0, _prevHeadAy = 0;

// Canals: [lateral, anterior, posterior]
const _canals = [
  { x: 0, v: 0, cup: 0 },
  { x: 0, v: 0, cup: 0 },
  { x: 0, v: 0, cup: 0 },
];

// Constants
const OTO_SPRING = 12;
const OTO_DAMP = 4;
const CUP_DECAY = 0.85;   // cupula decay per second (lower = faster decay)
const CUP_GAIN = 8.0;     // cupula sensitivity to velocity
const CANAL_DAMP = 3.0;   // canal oscillation damping
const CANAL_FREQ = 6.0;   // canal natural frequency

// ─── Public API ───

export function initPhysics() {
  _time = 0;
  _otoX = 0; _otoV = 0;
  _prevHeadAx = 0; _prevHeadAy = 0;
  for (let i = 0; i < 3; i++) {
    _canals[i].x = 0; _canals[i].v = 0; _canals[i].cup = 0;
  }
  return true;
}

export function resetPhysics() { initPhysics(); }

/**
 * Advance simulation.
 * @param {number} headAx - head roll (lateral tilt), range ~[-3, 3]
 * @param {number} headAy - head pitch (forward/back), range ~[-3, 3]
 * @param {number} dt - time step in seconds
 */
export function stepPhysics(headAx, headAy, dt) {
  dt = Math.min(dt, 0.05);
  if (dt <= 0) return;
  _time += dt;

  // ── Head velocity (rate of change of head orientation) ──
  const velRoll = (headAx - _prevHeadAx) / Math.max(dt, 0.001);
  const velPitch = (headAy - _prevHeadAy) / Math.max(dt, 0.001);
  _prevHeadAx = headAx;
  _prevHeadAy = headAy;

  // ── Otolith (damped spring) ──
  const otoForce = headAx * 3.0 - OTO_SPRING * _otoX - OTO_DAMP * _otoV;
  _otoV += otoForce * dt;
  _otoX += _otoV * dt;

  // ── Canals ──
  // Cupula deflection = response to head velocity with exponential decay
  // Lateral canal: responds to roll velocity
  _updateCanal(0, velRoll, dt);

  // Anterior: pitch velocity + some roll coupling
  _updateCanal(1, velPitch * 0.8 + velRoll * 0.3, dt);

  // Posterior: pitch velocity - some roll coupling
  _updateCanal(2, velPitch * 0.8 - velRoll * 0.3, dt);
}

export function getTime() { return _time; }
export function getOtolithX() { return _otoX; }
export function getOtolithV() { return _otoV; }

export function getCanal(i) {
  if (i < 0 || i > 2) return { x: 0, v: 0, cup: 0 };
  return { x: _canals[i].x, v: _canals[i].v, cup: _canals[i].cup };
}

export function getCanalSPV(i) {
  if (i < 0 || i > 2) return 0;
  return _canals[i].cup * 1.5; // scale for display
}

// ─── Internal ───

function _updateCanal(i, velocity, dt) {
  const c = _canals[i];

  // Canal dynamics: damped oscillation
  const omega2 = CANAL_FREQ * CANAL_FREQ;
  const damp = 2 * CANAL_DAMP;
  const accel = velocity * 2.0 - damp * c.v - omega2 * c.x;
  c.v += accel * dt;
  c.x += c.v * dt;

  // Cupula deflection: driven by velocity, decays exponentially
  // This is the key — cupula responds to the RATE of head movement
  c.cup = c.cup * Math.pow(CUP_DECAY, dt) + velocity * CUP_GAIN * dt;

  // Soft clamp
  c.x = Math.max(-10, Math.min(10, c.x));
  c.v = Math.max(-30, Math.min(30, c.v));
  c.cup = Math.max(-20, Math.min(20, c.cup));
}
