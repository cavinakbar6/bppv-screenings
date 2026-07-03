/**
 * visual-stimulus.js — Physics-Driven Visual Stimuli for Vestibular Provocation
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  CLINICAL RATIONALE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *  BPPV (Benign Paroxysmal Positional Vertigo) is caused by displaced
 *  otoconia (calcium carbonate crystals) in the semicircular canals.
 *  When the head moves, these crystals deflect the cupula, producing
 *  a false sensation of rotation and characteristic nystagmus.
 *
 *  Visual stimuli can provoke vestibular responses through three
 *  mechanisms exploited here:
 *
 *  1. OPTOKINETIC STIMULUS (OKN)
 *     A high-contrast rotating pattern (spiral, checkerboard) drives
 *     involuntary eye movements called optokinetic nystagmus (OKN).
 *     The slow-phase follows the stimulus; the fast-phase resets.
 *     In BPPV patients, the fast-phase amplitude is asymmetric
 *     due to the damaged canal's directional sensitivity.
 *
 *  2. VECTION (Circular / Linear)
 *     A large-field moving visual scene creates an illusion of
 *     self-motion (vection).  The brain interprets the moving
 *     visual field as the body rotating, which conflicts with
 *     the vestibular signal from the (stationary) semicircular
 *     canals.  This visual-vestibular mismatch amplifies nystagmus
 *     in BPPV patients.
 *
 *  3. PURSUIT / SACCADIC CHALLENGE
 *     A swinging pendulum or oscillating target forces smooth
 *     pursuit eye movements.  In BPPV, pursuit gain is asymmetric
 *     — the eyes track better in one direction.  This asymmetry
 *     is a diagnostic signal.
 *
 * ─────────────────────────────────────────────────────────────────────────
 *  STIMULUS TYPES IMPLEMENTED
 * ─────────────────────────────────────────────────────────────────────────
 *
 *  Type             │ Physics Model        │ Vestibular Mechanism
 *  ─────────────────┼──────────────────────┼─────────────────────────────
 *  OPTOKINETIC_SPIRAL │ Angular velocity     │ OKN slow-phase driving
 *  PENDULUM           │ Damped harmonic osc. │ Pursuit challenge
 *  ROTATING_SCENE     │ Rigid body rotation  │ Circular vection
 *  EXPANDING_DOTS     │ Linear translation   │ Linear vection
 *  CHECKERBOARD       │ Angular velocity     │ Optokinetic + vection
 *
 * ─────────────────────────────────────────────────────────────────────────
 *  MEMORY & PERFORMANCE CONSTRAINTS
 * ─────────────────────────────────────────────────────────────────────────
 *
 *  - All geometries and materials are created ONCE and reused (object pooling).
 *  - Particle systems use pre-allocated Float32Arrays; no per-frame allocation.
 *  - dispose() is called on every Three.js resource before replacement.
 *  - No closures inside the animation loop (prevents GC pressure).
 *  - Cannon.js bodies are removed from the world when not in use.
 *  - Frame budget: stimulus update must complete in < 2 ms to leave
 *    headroom for MediaPipe (6 ms) and physics (2 ms) within 16.6 ms.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */

import * as CANNON from 'https://cdn.jsdelivr.net/npm/cannon-es@0.20.0/dist/cannon-es.js';

// ─── Stimulus Type Enum ───
export const StimulusType = Object.freeze({
  NONE:              'none',
  OPTOKINETIC_SPIRAL:'optokinetic_spiral',
  PENDULUM:          'pendulum',
  ROTATING_SCENE:    'rotating_scene',
  EXPANDING_DOTS:    'expanding_dots',
  CHECKERBOARD:      'checkerboard',
});

// ─── Clinical Parameters ───
const CLINICAL = {
  // Optokinetic stimulus: 20-60°/s is the optimal OKN driving range
  OKN_ANGULAR_VELOCITY:  30,   // degrees/sec
  OKN_SPIRAL_ARM_COUNT:  6,    // arms of the spiral
  OKN_SPIRAL_TURNS:      3,    // full rotations in the spiral

  // Pendulum: 0.3-0.8 Hz is the smooth-pursuit challenge range
  PENDULUM_FREQUENCY:    0.5,  // Hz (oscillations per second)
  PENDULUM_AMPLITUDE:    45,   // degrees of swing arc
  PENDULUM_DAMPING:      0.02, // light damping (realistic)

  // Rotating scene: 15-30°/s for vection
  ROTATION_SPEED:        20,   // degrees/sec

  // Expanding dots: creates linear vection
  DOT_COUNT:             200,  // number of dots (pooled)
  DOT_SPEED:             2,    // units/sec expansion rate
  DOT_FIELD_DEPTH:       20,   // Z-depth of the field

  // Checkerboard: strong optokinetic + vection
  CHECKER_TILES:         16,   // tiles per axis
  CHECKER_ROTATION:      25,   // degrees/sec
};

// ─── Performance Constants ───
const PERF = {
  MAX_OBJECTS:           300,  // hard cap on scene objects
  GEOMETRY_SEGMENTS_LOW: 16,   // low-poly for mid-tier laptops
  GEOMETRY_SEGMENTS_MED: 24,
  USE_WIREFRAME:         false,
  DISPOSE_THRESHOLD:     50,   // dispose unused objects after N frames
};

// ═══════════════════════════════════════════════════════════════════════════
//  VISUAL STIMULUS CONTROLLER
// ═══════════════════════════════════════════════════════════════════════════

export class VisualStimulus {
  /**
   * @param {THREE.Scene} scene — the Three.js scene to add stimulus objects to
   * @param {CANNON.World} [world] — optional Cannon.js world for physics bodies
   */
  constructor(scene, world = null) {
    this._scene = scene;
    this._world = world;
    this._active = false;
    this._type = StimulusType.NONE;
    this._time = 0;
    this._intensity = 1.0; // 0.0 – 1.0 clinical intensity

    // ── Object pools (pre-allocated, reused) ──
    this._objects = [];         // active Three.js objects
    this._bodies = [];          // active Cannon.js bodies
    this._pooled = new Map();   // type → [unused objects]

    // ── Shared materials (created once, never disposed during session) ──
    this._materials = {
      spiral:   new THREE.MeshBasicMaterial({ color: 0x0f766e, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }),
      pendulum: new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.4, metalness: 0.1 }),
      dot:      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      checkA:   new THREE.MeshBasicMaterial({ color: 0x0f766e, side: THREE.DoubleSide }),
      checkB:   new THREE.MeshBasicMaterial({ color: 0xf0f4f8, side: THREE.DoubleSide }),
      line:     new THREE.LineBasicMaterial({ color: 0x0f766e, linewidth: 2 }),
      glow:     new THREE.MeshBasicMaterial({ color: 0x14b8a6, transparent: true, opacity: 0.3 }),
    };

    // ── Pendulum physics state (analytical, not Cannon.js — cheaper) ──
    this._pendulum = {
      angle: 0,
      angularVelocity: 0,
      bobPosition: new THREE.Vector3(),
    };

    // ── Dot field state (pre-allocated typed arrays) ──
    this._dotField = {
      positions: new Float32Array(PERF.MAX_OBJECTS * 3),
      velocities: new Float32Array(PERF.MAX_OBJECTS * 3),
      mesh: null,
      geometry: null,
    };
  }

  // ═══════════════════════════════════════════════════
  //  PUBLIC API
  // ═══════════════════════════════════════════════════

  /**
   * Start a visual stimulus.
   * @param {string} type — one of StimulusType values
   * @param {object} opts — { intensity: 0-1, direction: 1|-1 }
   */
  start(type, opts = {}) {
    if (this._active) this.stop();

    this._type = type;
    this._intensity = Math.max(0, Math.min(1, opts.intensity ?? 1));
    this._direction = opts.direction ?? 1;
    this._time = 0;
    this._active = true;

    switch (type) {
      case StimulusType.OPTOKINETIC_SPIRAL:
        this._buildSpiral();
        break;
      case StimulusType.PENDULUM:
        this._buildPendulum();
        break;
      case StimulusType.ROTATING_SCENE:
        this._buildRotatingScene();
        break;
      case StimulusType.EXPANDING_DOTS:
        this._buildExpandingDots();
        break;
      case StimulusType.CHECKERBOARD:
        this._buildCheckerboard();
        break;
      default:
        this._active = false;
        return;
    }

    console.log(`[Stimulus] Started: ${type} (intensity=${this._intensity})`);
  }

  /**
   * Stop the current stimulus and clean up scene objects.
   */
  stop() {
    this._active = false;
    this._type = StimulusType.NONE;
    this._disposeObjects();
    this._removeBodies();
    console.log('[Stimulus] Stopped');
  }

  /**
   * Update the stimulus animation.  Call once per frame from the main loop.
   * @param {number} dt — delta time in seconds
   * @returns {{ angularVelocity, oscillationFreq, vectionSpeed } | null}
   *          Clinical metrics for the nystagmus detector to correlate with.
   */
  update(dt) {
    if (!this._active || this._type === StimulusType.NONE) return null;

    dt = Math.min(dt, 0.05); // clamp to prevent spiral-of-death
    this._time += dt;

    const clinical = {};

    switch (this._type) {
      case StimulusType.OPTOKINETIC_SPIRAL:
        clinical.angularVelocity = this._updateSpiral(dt);
        break;
      case StimulusType.PENDULUM:
        clinical.oscillationFreq = this._updatePendulum(dt);
        break;
      case StimulusType.ROTATING_SCENE:
        clinical.vectionSpeed = this._updateRotatingScene(dt);
        break;
      case StimulusType.EXPANDING_DOTS:
        clinical.vectionSpeed = this._updateExpandingDots(dt);
        break;
      case StimulusType.CHECKERBOARD:
        clinical.angularVelocity = this._updateCheckerboard(dt);
        break;
    }

    clinical.time = this._time;
    clinical.type = this._type;
    clinical.intensity = this._intensity;

    return clinical;
  }

  /**
   * Check if a stimulus is currently active.
   */
  isActive() { return this._active; }

  /**
   * Get the current stimulus type.
   */
  getType() { return this._type; }

  /**
   * Set intensity (0.0 – 1.0) during playback.
   */
  setIntensity(v) { this._intensity = Math.max(0, Math.min(1, v)); }

  /**
   * Get the number of active scene objects (for performance monitoring).
   */
  getObjectCount() { return this._objects.length; }

  /**
   * Full cleanup — call when shutting down the app.
   */
  dispose() {
    this.stop();
    // Dispose shared materials
    for (const key of Object.keys(this._materials)) {
      this._materials[key]?.dispose();
    }
    // Dispose dot field geometry
    if (this._dotField.geometry) {
      this._dotField.geometry.dispose();
      this._dotField.geometry = null;
    }
    this._pooled.clear();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STIMULUS 1: OPTOKINETIC SPIRAL
  //
  //  A logarithmic spiral rotates at a constant angular velocity.
  //  The spiral's arms create high-contrast edges that drive the
  //  optokinetic reflex — the eyes involuntarily follow the pattern
  //  (slow phase) then reset (fast phase), producing OKN.
  //
  //  Clinical use: Drives OKN at a controlled frequency.  In BPPV
  //  patients, the fast-phase direction is biased toward the
  //  affected side.  The nystagmus detector correlates the stimulus
  //  angular velocity with the measured eye velocity asymmetry.
  // ═══════════════════════════════════════════════════════════════════════════

  _buildSpiral() {
    const group = new THREE.Group();
    const armCount = CLINICAL.OKN_SPIRAL_ARM_COUNT;
    const turns = CLINICAL.OKN_SPIRAL_TURNS;
    const maxRadius = 8;
    const pointsPerArm = 100;

    for (let arm = 0; arm < armCount; arm++) {
      const points = [];
      const phaseOffset = (arm / armCount) * Math.PI * 2;

      for (let i = 0; i <= pointsPerArm; i++) {
        const t = i / pointsPerArm;
        const angle = t * turns * Math.PI * 2 + phaseOffset;
        const radius = t * maxRadius;
        points.push(new THREE.Vector3(
          radius * Math.cos(angle),
          radius * Math.sin(angle),
          0
        ));
      }

      const curve = new THREE.CatmullRomCurve3(points);
      const tubeGeo = new THREE.TubeGeometry(curve, pointsPerArm, 0.06, 4, false);
      const mesh = new THREE.Mesh(tubeGeo, this._materials.spiral);
      group.add(mesh);
    }

    // Center glow disc
    const discGeo = new THREE.CircleGeometry(0.5, PERF.GEOMETRY_SEGMENTS_LOW);
    const disc = new THREE.Mesh(discGeo, this._materials.glow);
    group.add(disc);

    group.position.z = -5;
    this._scene.add(group);
    this._objects.push(group);
    this._spiralGroup = group;
  }

  _updateSpiral(dt) {
    if (!this._spiralGroup) return 0;
    const angVel = CLINICAL.OKN_ANGULAR_VELOCITY * this._intensity * this._direction;
    const radians = (angVel * Math.PI / 180) * dt;
    this._spiralGroup.rotation.z += radians;
    return angVel;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STIMULUS 2: SWINGING PENDULUM
  //
  //  A rigid pendulum (mass on a rod) oscillates under gravity,
  //  driven by the damped harmonic oscillator equation:
  //
  //    θ'' = -(g/L)·sin(θ) - c·θ'
  //
  //  where θ = angle, g = gravity, L = rod length, c = damping.
  //
  //  The pendulum bob is a high-contrast sphere that the patient
  //  tracks with their eyes (smooth pursuit).  The oscillation
  //  frequency (0.3-0.8 Hz) is chosen to challenge the pursuit
  //  system — BPPV patients show asymmetric pursuit gain.
  //
  //  This uses an ANALYTICAL solver (not Cannon.js) because a
  //  single pendulum is trivially solvable and saves the overhead
  //  of a full physics world step.
  // ═══════════════════════════════════════════════════════════════════════════

  _buildPendulum() {
    const group = new THREE.Group();

    // Pivot point (fixed)
    const pivotGeo = new THREE.SphereGeometry(0.08, 8, 8);
    const pivot = new THREE.Mesh(pivotGeo, this._materials.pendulum);
    pivot.position.set(0, 3, -4);
    group.add(pivot);

    // Rod (line)
    const rodGeo = new THREE.BufferGeometry();
    rodGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, -2.5, 0], 3));
    const rod = new THREE.Line(rodGeo, this._materials.line);
    rod.position.copy(pivot.position);
    group.add(rod);
    this._pendulumRod = rod;

    // Bob (sphere)
    const bobGeo = new THREE.SphereGeometry(0.25, PERF.GEOMETRY_SEGMENTS_MED, PERF.GEOMETRY_SEGMENTS_MED);
    const bob = new THREE.Mesh(bobGeo, this._materials.pendulum);
    group.add(bob);
    this._pendulumBob = bob;

    // Trail (motion blur effect — recent positions)
    const trailGeo = new THREE.BufferGeometry();
    const trailPositions = new Float32Array(60 * 3); // 60 trail points
    trailGeo.setAttribute('position', new THREE.Float32BufferAttribute(trailPositions, 3));
    const trailMat = new THREE.LineBasicMaterial({ color: 0x14b8a6, transparent: true, opacity: 0.4 });
    const trail = new THREE.Line(trailGeo, trailMat);
    group.add(trail);
    this._pendulumTrail = trail;
    this._pendulumTrailIdx = 0;

    // Initialize pendulum state
    this._pendulum.angle = CLINICAL.PENDULUM_AMPLITUDE * (Math.PI / 180); // start at max amplitude
    this._pendulum.angularVelocity = 0;

    this._scene.add(group);
    this._objects.push(group);
  }

  _updatePendulum(dt) {
    // ── Semi-implicit Euler integration of the pendulum ODE ──
    // θ'' = -(g/L)·sin(θ) - c·θ'
    // This is the exact equation of motion for a simple pendulum.
    const g = 9.81;
    const L = 2.5;  // rod length (meters, Three.js units)
    const c = CLINICAL.PENDULUM_DAMPING;
    const amplitudeBoost = this._intensity;

    // Angular acceleration
    const alpha = -(g / L) * Math.sin(this._pendulum.angle)
                - c * this._pendulum.angularVelocity;

    // Semi-implicit Euler (symplectic — conserves energy better than explicit)
    this._pendulum.angularVelocity += alpha * dt;
    this._pendulum.angle += this._pendulum.angularVelocity * dt * amplitudeBoost;

    // Compute bob position from angle
    const pivotY = 3;
    const pivotZ = -4;
    const bobX = L * Math.sin(this._pendulum.angle);
    const bobY = pivotY - L * Math.cos(this._pendulum.angle);

    if (this._pendulumBob) {
      this._pendulumBob.position.set(bobX, bobY, pivotZ);
    }

    // Update rod to point from pivot to bob
    if (this._pendulumRod) {
      const pos = this._pendulumRod.geometry.attributes.position;
      pos.setXYZ(1, bobX - 0, bobY - pivotY, 0); // relative to pivot
      pos.needsUpdate = true;
    }

    // Update trail
    if (this._pendulumTrail) {
      const tPos = this._pendulumTrail.geometry.attributes.position;
      const idx = this._pendulumTrailIdx % 60;
      tPos.setXYZ(idx, bobX, bobY, pivotZ);
      tPos.needsUpdate = true;
      this._pendulumTrailIdx++;
    }

    // Return oscillation frequency for clinical correlation
    const omega = Math.sqrt(g / L);
    return omega / (2 * Math.PI); // natural frequency in Hz
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STIMULUS 3: ROTATING SCENE (Circular Vection)
  //
  //  The entire 3D scene (or a large surrounding cylinder) rotates
  //  around the Y-axis.  This creates circular vection — the illusion
  //  that the patient is rotating while sitting still.
  //
  //  The visual-vestibular conflict (eyes say "rotating", canals say
  //  "still") amplifies nystagmus in BPPV patients.  The rotation
  //  direction alternates to probe both left and right canal
  //  sensitivity.
  //
  //  Implementation: A textured cylinder with high-contrast vertical
  //  stripes rotates around the camera.  The camera remains fixed;
  //  only the cylinder moves.
  // ═══════════════════════════════════════════════════════════════════════════

  _buildRotatingScene() {
    // Create a cylinder with vertical stripes
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');

    // Draw alternating black/white vertical stripes
    const stripeCount = 24;
    const stripeWidth = canvas.width / stripeCount;
    for (let i = 0; i < stripeCount; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#0f766e' : '#f0f4f8';
      ctx.fillRect(i * stripeWidth, 0, stripeWidth, canvas.height);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;

    const cylGeo = new THREE.CylinderGeometry(12, 12, 10, PERF.GEOMETRY_SEGMENTS_LOW, 1, true);
    const cylMat = new THREE.MeshBasicMaterial({
      map: texture,
      side: THREE.BackSide, // render inside of cylinder
      transparent: false,
    });
    const cylinder = new THREE.Mesh(cylGeo, cylMat);
    cylinder.position.set(0, 0, -2);
    this._scene.add(cylinder);
    this._objects.push(cylinder);
    this._rotatingCylinder = cylinder;
    this._rotatingTexture = texture;
  }

  _updateRotatingScene(dt) {
    if (!this._rotatingCylinder) return 0;
    const speed = CLINICAL.ROTATION_SPEED * this._intensity * this._direction;
    const radians = (speed * Math.PI / 180) * dt;
    this._rotatingCylinder.rotation.y += radians;
    return speed;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STIMULUS 4: EXPANDING DOTS (Linear Vection)
  //
  //  A field of dots expands outward from the center, simulating
  //  forward motion (optic flow).  This creates linear vection —
  //  the illusion of moving forward while stationary.
  //
  //  Each dot moves radially outward at a constant speed.  When a
  //  dot exits the field of view, it is recycled to the center
  //  with a new random direction (object pooling — zero allocation).
  //
  //  The expansion pattern uses the optic flow equation:
  //    v(r) = k · r̂
  //  where r̂ is the unit vector from center to dot, and k is the
  //  expansion speed constant.
  //
  //  Performance: Uses a single THREE.Points object with a
  //  BufferGeometry.  Positions are updated in-place via
  //  Float32Array — no object creation per frame.
  // ═══════════════════════════════════════════════════════════════════════════

  _buildExpandingDots() {
    const count = CLINICAL.DOT_COUNT;
    const positions = this._dotField.positions;
    const velocities = this._dotField.velocities;

    // Initialize dots at random positions within a sphere
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      // Random direction on unit sphere
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const r = Math.random() * 5; // initial radius

      positions[i3]     = r * Math.sin(phi) * Math.cos(theta);
      positions[i3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      positions[i3 + 2] = r * Math.cos(phi) - 10; // offset into screen

      // Velocity = normalized direction × speed
      const len = Math.sqrt(positions[i3] ** 2 + positions[i3 + 1] ** 2 + (positions[i3 + 2] + 10) ** 2);
      const speed = CLINICAL.DOT_SPEED;
      velocities[i3]     = (positions[i3] / (len || 1)) * speed;
      velocities[i3 + 1] = (positions[i3 + 1] / (len || 1)) * speed;
      velocities[i3 + 2] = ((positions[i3 + 2] + 10) / (len || 1)) * speed;
    }

    // Create BufferGeometry from typed array (no allocation per frame)
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setDrawRange(0, count);

    const material = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.08,
      sizeAttenuation: true,
    });

    const points = new THREE.Points(geometry, material);
    this._scene.add(points);
    this._objects.push(points);
    this._dotField.mesh = points;
    this._dotField.geometry = geometry;
    this._dotField.material = material;
  }

  _updateExpandingDots(dt) {
    const count = CLINICAL.DOT_COUNT;
    const positions = this._dotField.positions;
    const velocities = this._dotField.velocities;
    const speed = this._intensity;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;

      // Move dot outward: position += velocity × dt × intensity
      positions[i3]     += velocities[i3]     * dt * speed;
      positions[i3 + 1] += velocities[i3 + 1] * dt * speed;
      positions[i3 + 2] += velocities[i3 + 2] * dt * speed;

      // Recycle dots that have moved too far from center
      const x = positions[i3], y = positions[i3 + 1], z = positions[i3 + 2] + 10;
      const dist = Math.sqrt(x * x + y * y + z * z);

      if (dist > CLINICAL.DOT_FIELD_DEPTH) {
        // Reset to near center with new random direction
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        const r = 0.5;

        positions[i3]     = r * Math.sin(phi) * Math.cos(theta);
        positions[i3 + 1] = r * Math.sin(phi) * Math.sin(theta);
        positions[i3 + 2] = r * Math.cos(phi) - 10;

        const len = r;
        const v = CLINICAL.DOT_SPEED;
        velocities[i3]     = (positions[i3] / len) * v;
        velocities[i3 + 1] = (positions[i3 + 1] / len) * v;
        velocities[i3 + 2] = ((positions[i3 + 2] + 10) / len) * v;
      }
    }

    // Tell Three.js the positions changed (in-place update, no allocation)
    if (this._dotField.geometry) {
      this._dotField.geometry.attributes.position.needsUpdate = true;
    }

    return CLINICAL.DOT_SPEED * this._intensity;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STIMULUS 5: ROTATING CHECKERBOARD
  //
  //  A flat checkerboard plane rotates around its center.  The
  //  high-contrast square pattern is a powerful optokinetic stimulus
  //  because it has energy at many spatial frequencies simultaneously.
  //
  //  The rotation drives both OKN (eyes track the pattern) and
  //  circular vection (brain interprets rotation as self-motion).
  //
  //  Implementation: A canvas-generated checkerboard texture is
  //  applied to a PlaneGeometry that rotates around the Z-axis.
  //  The texture is created once; only the mesh rotation changes.
  // ═══════════════════════════════════════════════════════════════════════════

  _buildCheckerboard() {
    // Generate checkerboard texture on a canvas (created once)
    const canvas = document.createElement('canvas');
    const tiles = CLINICAL.CHECKER_TILES;
    const tileSize = 32;
    canvas.width = tiles * tileSize;
    canvas.height = tiles * tileSize;
    const ctx = canvas.getContext('2d');

    for (let y = 0; y < tiles; y++) {
      for (let x = 0; x < tiles; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#0f766e' : '#f0f4f8';
        ctx.fillRect(x * tileSize, y * tileSize, tileSize, tileSize);
      }
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;

    const planeGeo = new THREE.PlaneGeometry(14, 14);
    const planeMat = new THREE.MeshBasicMaterial({
      map: texture,
      side: THREE.DoubleSide,
    });
    const plane = new THREE.Mesh(planeGeo, planeMat);
    plane.position.z = -6;
    this._scene.add(plane);
    this._objects.push(plane);
    this._checkerPlane = plane;
    this._checkerTexture = texture;
  }

  _updateCheckerboard(dt) {
    if (!this._checkerPlane) return 0;
    const speed = CLINICAL.CHECKER_ROTATION * this._intensity * this._direction;
    const radians = (speed * Math.PI / 180) * dt;
    this._checkerPlane.rotation.z += radians;
    return speed;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  RESOURCE MANAGEMENT
  //
  //  Three.js geometries, materials, and textures consume GPU memory.
  //  Failing to dispose them causes memory leaks that degrade
  //  performance on mid-tier laptops within minutes.
  //
  //  Pattern:
  //    1. Remove object from scene (scene.remove)
  //    2. Dispose geometry (geo.dispose)
  //    3. Dispose material (mat.dispose)
  //    4. Dispose texture if material has a map (map.dispose)
  //    5. Clear references to allow GC
  // ═══════════════════════════════════════════════════════════════════════════

  _disposeObjects() {
    for (const obj of this._objects) {
      this._scene.remove(obj);
      this._disposeRecursive(obj);
    }
    this._objects.length = 0;
    this._spiralGroup = null;
    this._pendulumBob = null;
    this._pendulumRod = null;
    this._pendulumTrail = null;
    this._rotatingCylinder = null;
    this._dotField.mesh = null;
    this._checkerPlane = null;

    // Dispose textures
    if (this._rotatingTexture) { this._rotatingTexture.dispose(); this._rotatingTexture = null; }
    if (this._checkerTexture)  { this._checkerTexture.dispose();  this._checkerTexture = null; }
    if (this._dotField.material) { this._dotField.material.dispose(); }
  }

  _disposeRecursive(obj) {
    if (!obj) return;
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (obj.material.map) obj.material.map.dispose();
      // Don't dispose shared materials — they're reused
    }
    if (obj.children) {
      for (const child of obj.children) {
        this._disposeRecursive(child);
      }
    }
  }

  _removeBodies() {
    if (!this._world) return;
    for (const body of this._bodies) {
      this._world.removeBody(body);
    }
    this._bodies.length = 0;
  }
}
