/**
 * scene-3d.js — Three.js 3D vestibular model, driven by Cannon.js physics.
 *
 * Renders:
 *   - Otolith sphere (clay-style, displaced by physics)
 *   - 3 semicircular canal tubes with cupula glow
 *   - Spring visualization connecting otolith to anchor
 *   - Wireframe ear outline ring
 *   - Interactive mouse-drag rotation
 *
 * Updated to work with vestibular-physics.js (Cannon.js) instead of
 * the original wasm-host.js.
 */

// ─── Three.js globals ───
let _scene, _camera, _renderer, _container;
let _otoMass, _canalMeshes = [], _cupIndicators = [], _springLine;
let _headGroup;
let _running = false;
let _mouseDown = false, _mouseX = 0, _mouseY = 0;
let _targetRotX = 0, _targetRotY = 0, _rotX = 0, _rotY = 0;

const CANAL_COLORS = [0x5b9bd5, 0xc97f9e, 0x6abf9e];
const CANAL_NAMES = ['Lateral', 'Anterior', 'Posterior'];

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/**
 * Initialize the Three.js scene.
 * @param {HTMLElement} containerEl — DOM element to render into
 */
export function initScene(containerEl) {
  _container = containerEl;
  const w = containerEl.clientWidth || 400;
  const h = containerEl.clientHeight || 300;

  // ── Scene ──
  _scene = new THREE.Scene();
  _scene.background = new THREE.Color(0x0f172a);

  // ── Camera ──
  _camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 100);
  _camera.position.set(0, 0.8, 4.5);
  _camera.lookAt(0, 0.2, 0);

  // ── Renderer ──
  _renderer = new THREE.WebGLRenderer({ antialias: true });
  _renderer.setSize(w, h);
  _renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  _renderer.toneMapping = THREE.ACESFilmicToneMapping;
  _renderer.toneMappingExposure = 1.2;
  containerEl.appendChild(_renderer.domElement);

  // ── Lighting ──
  _scene.add(new THREE.AmbientLight(0xe2e8f0, 0.7));
  const d1 = new THREE.DirectionalLight(0xffeedd, 1.0);
  d1.position.set(3, 4, 2);
  _scene.add(d1);
  const d2 = new THREE.DirectionalLight(0xaabbff, 0.35);
  d2.position.set(-2, -1, -3);
  _scene.add(d2);

  // ── Head group ──
  _headGroup = new THREE.Group();
  _scene.add(_headGroup);

  // ── Otolith sphere (clay-style) ──
  _otoMass = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 32, 32),
    new THREE.MeshStandardMaterial({
      color: 0xd4a574,
      roughness: 0.75,
      metalness: 0.05,
      emissive: 0x1a0d00,
      emissiveIntensity: 0.03,
    })
  );
  _otoMass.position.set(0, -0.1, 0);
  _headGroup.add(_otoMass);

  // ── Spring line ──
  const springMat = new THREE.LineBasicMaterial({ color: 0xdfe6e9, linewidth: 2 });
  const springGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0.3, 0),
    new THREE.Vector3(0, -0.1, 0),
  ]);
  _springLine = new THREE.Line(springGeo, springMat);
  _headGroup.add(_springLine);

  // ── Base bone structure (visual anchor) ──
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.6,
    metalness: 0.1,
  });
  const baseMesh = new THREE.Mesh(new THREE.SphereGeometry(0.35, 24, 24), baseMat);
  baseMesh.scale.set(1.2, 0.8, 1);
  baseMesh.position.y = 0.2;
  _headGroup.add(baseMesh);

  // ── Canals ──
  CANAL_COLORS.forEach((color, i) => {
    const curve = new THREE.CubicBezierCurve3(
      new THREE.Vector3(-0.65, 0.2, 0),
      new THREE.Vector3(-0.15, 1.2, 0.35 * (i === 0 ? 1 : -0.5)),
      new THREE.Vector3(0.15, 1.2, -0.35 * (i === 0 ? 1 : -0.5)),
      new THREE.Vector3(0.65, 0.2, 0)
    );
    const tubeGeo = new THREE.TubeGeometry(curve, 48, 0.055, 10, false);
    const tubeMat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.65,
      metalness: 0.05,
      transparent: true,
      opacity: 0.85,
    });
    const mesh = new THREE.Mesh(tubeGeo, tubeMat);
    mesh.rotation.x = (i - 1) * 0.3;
    mesh.rotation.z = (i - 1) * 0.15;
    _headGroup.add(mesh);
    _canalMeshes.push(mesh);

    // Cupula indicator
    const cupGeo = new THREE.SphereGeometry(0.07, 16, 16);
    const cupMat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.5,
      metalness: 0.1,
      transparent: true,
      opacity: 0.7,
      emissive: color,
      emissiveIntensity: 0.15,
    });
    const cupMesh = new THREE.Mesh(cupGeo, cupMat);
    cupMesh.position.copy(curve.getPointAt(0.5));
    cupMesh.rotation.copy(mesh.rotation);
    _headGroup.add(cupMesh);
    _cupIndicators.push(cupMesh);
  });

  // ── Wireframe ring (ear outline) ──
  const ringGeo = new THREE.TorusGeometry(1.1, 0.02, 8, 48);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x334155, wireframe: true });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.3;
  _headGroup.add(ring);

  // ── Mouse/touch drag for rotation ──
  containerEl.addEventListener('mousedown', (e) => {
    _mouseDown = true;
    _mouseX = e.clientX;
    _mouseY = e.clientY;
  });
  window.addEventListener('mouseup', () => { _mouseDown = false; });
  window.addEventListener('mousemove', (e) => {
    if (!_mouseDown) return;
    const dx = e.clientX - _mouseX;
    const dy = e.clientY - _mouseY;
    _targetRotY += dx * 0.008;
    _targetRotX += dy * 0.008;
    _targetRotX = Math.max(-1.2, Math.min(1.2, _targetRotX));
    _mouseX = e.clientX;
    _mouseY = e.clientY;
  });

  // ── Touch support ──
  containerEl.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      _mouseDown = true;
      _mouseX = e.touches[0].clientX;
      _mouseY = e.touches[0].clientY;
    }
  }, { passive: true });
  window.addEventListener('touchend', () => { _mouseDown = false; });
  window.addEventListener('touchmove', (e) => {
    if (!_mouseDown || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - _mouseX;
    const dy = e.touches[0].clientY - _mouseY;
    _targetRotY += dx * 0.008;
    _targetRotX += dy * 0.008;
    _targetRotX = Math.max(-1.2, Math.min(1.2, _targetRotX));
    _mouseX = e.touches[0].clientX;
    _mouseY = e.touches[0].clientY;
  }, { passive: true });

  // ── Resize ──
  const onResize = () => {
    const w2 = containerEl.clientWidth;
    const h2 = containerEl.clientHeight;
    if (w2 && h2) {
      _camera.aspect = w2 / h2;
      _camera.updateProjectionMatrix();
      _renderer.setSize(w2, h2);
    }
  };
  window.addEventListener('resize', onResize);

  _running = true;
  _animate();
}

/**
 * Update 3D scene with physics state.
 * @param {object} phys — from getPhysicsState() or manual state
 */
export function updateScene(phys) {
  if (!_otoMass) return;

  // Move otolith based on physics displacement
  const dx = (phys.otolithX || 0) * 0.1;
  const dy = (phys.otolithY || 0) * 0.05;
  _otoMass.position.x = dx;
  _otoMass.position.y = -0.1 + dy;

  // Update spring visualization
  if (_springLine) {
    const pts = [
      new THREE.Vector3(0, 0.35, 0),
      new THREE.Vector3(dx, -0.1 + dy, 0),
    ];
    _springLine.geometry.dispose();
    _springLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  }

  // Cupula glow driven by deflection
  if (phys.canals) {
    phys.canals.forEach((c, i) => {
      if (!_cupIndicators[i]) return;
      const defl = Math.abs(c.cup || 0);
      _cupIndicators[i].scale.setScalar(1 + defl * 0.2);
      _cupIndicators[i].material.emissiveIntensity = 0.3 + Math.min(defl * 0.15, 0.7);
    });
  }

  // Apply head rotation (from mouse drag + physics-driven head orientation)
  if (_headGroup) {
    _headGroup.rotation.x = _rotX + (phys.headAy || 0) * 0.003;
    _headGroup.rotation.y = _rotY;
    _headGroup.rotation.z = (phys.headAx || 0) * 0.003;
  }
}

/**
 * Set head rotation target (from protocol or manual control).
 */
export function setHeadRotation(rx, ry) {
  _targetRotX = rx;
  _targetRotY = ry;
}

/**
 * Destroy scene and clean up resources.
 */
export function destroyScene() {
  _running = false;
  if (_renderer) {
    _renderer.dispose();
    if (_renderer.domElement.parentNode) {
      _renderer.domElement.parentNode.removeChild(_renderer.domElement);
    }
  }
}

/**
 * Get the Three.js scene object (for adding stimulus objects).
 * @returns {THREE.Scene|null}
 */
export function getScene() {
  return _scene;
}

// ═══════════════════════════════════════════════════
// Internal
// ═══════════════════════════════════════════════════

function _animate() {
  if (!_running) return;
  requestAnimationFrame(_animate);

  // Smooth rotation interpolation
  _rotX += (_targetRotX - _rotX) * 0.08;
  _rotY += (_targetRotY - _rotY) * 0.08;

  _renderer.render(_scene, _camera);
}
