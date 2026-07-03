/**
 * vestibular-physics.js — Cannon.js-based vestibular physics engine.
 *
 * Models the vestibular system as a physics simulation:
 *   - Otolith: mass-spring-damper system responding to gravity/tilt
 *   - 3 semicircular canals: fluid dynamics modeled as damped pendulums
 *   - Cupula deflection: driven by angular velocity of head rotation
 *
 * Uses Cannon.js for rigid body physics + constraint-based springs.
 * Ready for WebAssembly export via Emscripten/Wasm toolchain.
 *
 * Architecture:
 *   Cannon.js World → Physics Bodies → Spring Constraints
 *   Each frame: stepPhysics(headRoll, headPitch, dt)
 *   Output: otolith displacement, canal deflections, cupula states
 */

import * as CANNON from 'https://cdn.jsdelivr.net/npm/cannon-es@0.20.0/dist/cannon-es.js';

// ─── Physics Constants ───
const PHYSICS = {
  // World
  GRAVITY: -9.81,

  // Otolith (mass-spring-damper)
  OTO_MASS: 0.1,          // kg
  OTO_SPRING: 50,         // N/m (stiffness)
  OTO_DAMPING: 8,         // Ns/m (damping coefficient)
  OTO_REST_LENGTH: 0,     // equilibrium displacement
  OTO_MAX_DISPLACEMENT: 2,

  // Semicircular canals (damped pendulums)
  CANAL_MASS: 0.05,       // kg
  CANAL_SPRING: 30,       // N/m
  CANAL_DAMPING: 4,       // Ns/m
  CANAL_MAX_DEFLECTION: 3,

  // Cupula (deflection indicator)
  CUPULA_DECAY: 0.85,     // exponential decay per second
  CUPULA_GAIN: 8.0,       // sensitivity to angular velocity
  CUPULA_MAX: 20,

  // Integration
  TIMESTEP: 1 / 60,
  SUBSTEPS: 2,
};

// ─── State ───
let _world = null;
let _time = 0;

// Bodies
let _otoBody = null;       // otolith mass
let _canalBodies = [null, null, null];  // [lateral, anterior, posterior]

// Springs
let _otoSpring = null;
let _canalSprings = [null, null, null];

// Ground anchor (fixed body for spring attachment)
let _anchorBody = null;

// Cupula states (not physics bodies — these are computed analytically)
let _cupula = [
  { deflection: 0, velocity: 0 },  // lateral
  { deflection: 0, velocity: 0 },  // anterior
  { deflection: 0, velocity: 0 },  // posterior
];

// Previous head orientation for velocity computation
let _prevHeadRoll = 0;
let _prevHeadPitch = 0;

// ─── Canal geometry (for visualization coupling) ───
const CANAL_CONFIG = [
  { name: 'lateral',  color: 0x5b9bd5, rollCoupling: 1.0,  pitchCoupling: 0.0 },
  { name: 'anterior', color: 0xc97f9e, rollCoupling: 0.3,  pitchCoupling: 0.8 },
  { name: 'posterior',color: 0x6abf9e, rollCoupling: -0.3, pitchCoupling: 0.8 },
];

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/**
 * Initialize the Cannon.js physics world.
 * @returns {Promise<boolean>}
 */
export async function initPhysics() {
  _time = 0;

  // Create world
  _world = new CANNON.World({
    gravity: new CANNON.Vec3(0, PHYSICS.GRAVITY, 0),
  });
  _world.broadphase = new CANNON.NaiveBroadphase();
  _world.solver.iterations = 10;

  // ── Anchor body (fixed, for spring attachment) ──
  _anchorBody = new CANNON.Body({ mass: 0 });
  _anchorBody.position.set(0, 0, 0);
  _world.addBody(_anchorBody);

  // ── Otolith body ──
  _otoBody = new CANNON.Body({
    mass: PHYSICS.OTO_MASS,
    position: new CANNON.Vec3(0, 0, 0),
    linearDamping: 0.3,
  });
  _world.addBody(_otoBody);

  // Otolith spring (vertical — responds to gravity/tilt)
  _otoSpring = new CANNON.Spring(_anchorBody, _otoBody, {
    restLength: PHYSICS.OTO_REST_LENGTH,
    stiffness: PHYSICS.OTO_SPRING,
    damping: PHYSICS.OTO_DAMPING,
    localAnchorA: new CANNON.Vec3(0, 0, 0),
    localAnchorB: new CANNON.Vec3(0, 0, 0),
  });

  // ── Canal bodies (3 pendulums) ──
  for (let i = 0; i < 3; i++) {
    _canalBodies[i] = new CANNON.Body({
      mass: PHYSICS.CANAL_MASS,
      position: new CANNON.Vec3(0, 0, 0),
      linearDamping: 0.2,
    });
    _world.addBody(_canalBodies[i]);

    _canalSprings[i] = new CANNON.Spring(_anchorBody, _canalBodies[i], {
      restLength: 0,
      stiffness: PHYSICS.CANAL_SPRING,
      damping: PHYSICS.CANAL_DAMPING,
      localAnchorA: new CANNON.Vec3(0, 0, 0),
      localAnchorB: new CANNON.Vec3(0, 0, 0),
    });
  }

  // Reset cupula
  for (let i = 0; i < 3; i++) {
    _cupula[i] = { deflection: 0, velocity: 0 };
  }

  _prevHeadRoll = 0;
  _prevHeadPitch = 0;

  console.log('[Physics] Cannon.js vestibular engine initialized ✓');
  return true;
}

/**
 * Reset physics state.
 */
export function resetPhysics() {
  if (!_world) return;
  _time = 0;

  // Reset otolith
  _otoBody.position.set(0, 0, 0);
  _otoBody.velocity.set(0, 0, 0);
  _otoBody.force.set(0, 0, 0);

  // Reset canals
  for (let i = 0; i < 3; i++) {
    _canalBodies[i].position.set(0, 0, 0);
    _canalBodies[i].velocity.set(0, 0, 0);
    _canalBodies[i].force.set(0, 0, 0);
    _cupula[i] = { deflection: 0, velocity: 0 };
  }

  _prevHeadRoll = 0;
  _prevHeadPitch = 0;
}

/**
 * Advance physics simulation one timestep.
 * @param {number} headRoll — head roll (lateral tilt), range ~[-3, 3]
 * @param {number} headPitch — head pitch (forward/back), range ~[-3, 3]
 * @param {number} dt — time step in seconds
 */
export function stepPhysics(headRoll, headPitch, dt) {
  if (!_world) return;

  dt = Math.min(dt, 0.05);
  if (dt <= 0) return;
  _time += dt;

  // ── Compute head angular velocity ──
  const velRoll = (headRoll - _prevHeadRoll) / Math.max(dt, 0.001);
  const velPitch = (headPitch - _prevHeadPitch) / Math.max(dt, 0.001);
  _prevHeadRoll = headRoll;
  _prevHeadPitch = headPitch;

  // ── Apply gravity tilt to otolith ──
  // Head tilt changes the effective gravity direction on the otolith
  const tiltForceX = Math.sin(headRoll * 0.3) * PHYSICS.GRAVITY * PHYSICS.OTO_MASS;
  const tiltForceY = Math.cos(headPitch * 0.3) * PHYSICS.GRAVITY * PHYSICS.OTO_MASS;
  _otoBody.force.set(tiltForceX, tiltForceY, 0);

  // ── Apply forces to canal bodies ──
  for (let i = 0; i < 3; i++) {
    const cfg = CANAL_CONFIG[i];
    const canalForce = velRoll * cfg.rollCoupling + velPitch * cfg.pitchCoupling;
    _canalBodies[i].force.set(canalForce * 5, 0, 0);
  }

  // ── Step the Cannon.js world ──
  _world.step(PHYSICS.TIMESTEP, dt, PHYSICS.SUBSTEPS);

  // ── Apply spring forces (Cannon.js Spring doesn't auto-apply) ──
  _otoSpring.applyForce();
  for (let i = 0; i < 3; i++) {
    _canalSprings[i].applyForce();
  }

  // ── Update cupula deflection (analytical — not a physics body) ──
  // Cupula responds to angular velocity with exponential decay
  for (let i = 0; i < 3; i++) {
    const cfg = CANAL_CONFIG[i];
    const velocity = velRoll * cfg.rollCoupling + velPitch * cfg.pitchCoupling;

    _cupula[i].deflection = _cupula[i].deflection * Math.pow(PHYSICS.CUPULA_DECAY, dt)
                          + velocity * PHYSICS.CUPULA_GAIN * dt;
    _cupula[i].deflection = Math.max(-PHYSICS.CUPULA_MAX,
                             Math.min(PHYSICS.CUPULA_MAX, _cupula[i].deflection));
    _cupula[i].velocity = velocity;
  }
}

// ─── Getters ───

export function getTime() { return _time; }

export function getOtolithX() {
  if (!_otoBody) return 0;
  return _otoBody.position.x;
}

export function getOtolithY() {
  if (!_otoBody) return 0;
  return _otoBody.position.y;
}

export function getOtolithV() {
  if (!_otoBody) return 0;
  return _otoBody.velocity.length();
}

export function getCanal(i) {
  if (i < 0 || i > 2 || !_canalBodies[i]) return { x: 0, v: 0, cup: 0 };
  return {
    x: _canalBodies[i].position.x,
    v: _canalBodies[i].velocity.length(),
    cup: _cupula[i].deflection,
  };
}

export function getCanalSPV(i) {
  if (i < 0 || i > 2) return 0;
  return _cupula[i].deflection * 1.5;
}

export function getCanalConfig(i) {
  if (i < 0 || i > 2) return null;
  return CANAL_CONFIG[i];
}

/**
 * Get full physics state snapshot (for scene update).
 */
export function getPhysicsState() {
  return {
    time: _time,
    otolithX: getOtolithX(),
    otolithY: getOtolithY(),
    otolithV: getOtolithV(),
    canals: [getCanal(0), getCanal(1), getCanal(2)],
    canalSPV: [getCanalSPV(0), getCanalSPV(1), getCanalSPV(2)],
    canalConfig: CANAL_CONFIG,
  };
}

// ═══════════════════════════════════════════════════
// Wasm-ready export interface
// ═══════════════════════════════════════════════════

/**
 * Export physics state as a flat Float32Array for Wasm interop.
 * Layout: [time, otoX, otoY, otoV, cup0, cup1, cup2, canalX0, canalX1, canalX2]
 */
export function getStateBuffer() {
  const buf = new Float32Array(10);
  buf[0] = _time;
  buf[1] = getOtolithX();
  buf[2] = getOtolithY();
  buf[3] = getOtolithV();
  buf[4] = _cupula[0].deflection;
  buf[5] = _cupula[1].deflection;
  buf[6] = _cupula[2].deflection;
  buf[7] = _canalBodies[0]?.position.x || 0;
  buf[8] = _canalBodies[1]?.position.x || 0;
  buf[9] = _canalBodies[2]?.position.x || 0;
  return buf;
}
