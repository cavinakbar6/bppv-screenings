/**
 * app.js — Main BPPV screening controller.
 *
 * REAL-TIME application. All data from webcam.
 * Features: voice guidance, real-time results, automated protocol.
 */

import { initPhysics, stepPhysics, resetPhysics, getOtolithX, getCanal, getCanalSPV, getTime } from './wasm-host.js';
import * as FaceDetector from './face-detector.js';
import * as OpticalFlow from './optical-flow.js';
import { initScene, updateScene, destroyScene } from './scene.js';
import { Scope } from './scope.js';
import {
  EMA, CircularBuffer,
  BeatClassifier, SignalPipeline
} from './signal-processor.js';
import * as VoiceGuide from './voice-guide.js';

// ─── State ───
const $ = (s) => document.querySelector(s);

let _running = false, _manual = false;
let _protocolStep = -1, _phaseTimer = 0;
let _headAx = 0, _headAy = 0;
let _diagnosis = 'testing';
let _scopLat, _scopAnt, _scopPost, _scopSPV;
let _lastTime = 0, _rafId = null;
let _fpsCount = 0, _fpsTime = 0, _fps = 0;
let _initDone = false;
let _tutorialStep = 0;
let _maxSPV = 0, _beatCount = 0;
let _voiceEnabled = true;
let _lastStepSpoken = -1;
let _results = {
  right: { spv: 0, freq: 0, beats: 0 },
  left: { spv: 0, freq: 0, beats: 0 },
};

// Webcam
let _videoEl = null;
let _stream = null;
let _hasCamera = false;

// Processing
let _procCanvas = null, _procCtx = null;
let _overlayCanvas = null, _overlayCtx = null;
let _pipelineH = null, _pipelineV = null;
let _beatClassH = null;
let _velSmoothH = null, _velSmoothV = null;
const PROC_W = 320;
const PROC_H = 240;

// Metrics
let _metrics = {
  velH: 0, velV: 0, spv: 0, spvH: 0, spvV: 0,
  frequency: 0, direction: 'none', severity: 'none',
  isNystagmus: false, pupilX: 0, pupilY: 0,
  faceDetected: false, confidence: 0,
  headRoll: 0, headPitch: 0, headYaw: 0,
  beatCount: 0, fps: 0, timestamp: 0,
};

let _spvHistory = new CircularBuffer(300);

// Dix-Hallpike protocol
const PROTOCOL = [
  { name: 'Persiapan',          duration: 5000,  headAx: 0,    headAy: 0,    voice: 'preparation' },
  { name: 'Dix-Hallpike Kanan', duration: 15000, headAx: 2.5,  headAy: 0.5,  voice: 'rightStart' },
  { name: 'Duduk Tegak',        duration: 5000,  headAx: 0,    headAy: 0,    voice: 'rightEnd' },
  { name: 'Dix-Hallpike Kiri',  duration: 15000, headAx: -2.5, headAy: 0.5,  voice: 'leftStart' },
  { name: 'Selesai',            duration: 0,     headAx: 0,    headAy: 0,    voice: 'complete' },
];

// ═══════════════════════════════════════════════════
// Toast
// ═══════════════════════════════════════════════════
function toast(msg, type = 'info') {
  const c = $('#toast-container');
  if (!c) return;
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  c.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}

// ═══════════════════════════════════════════════════
// Tutorial
// ═══════════════════════════════════════════════════
function showTutorial(step) {
  _tutorialStep = step ?? 0;
  const overlay = $('#tutorial-overlay');
  if (overlay) { overlay.classList.remove('hidden'); _renderTutorial(); }
}

function _renderTutorial() {
  const steps = document.querySelectorAll('.tutorial-step');
  if (!steps.length) return;
  steps.forEach((s, i) => s.classList.toggle('hidden', i !== _tutorialStep));
  const prev = $('#tut-prev'); if (prev) prev.disabled = _tutorialStep === 0;
  const next = $('#tut-next');
  if (next) {
    next.innerHTML = _tutorialStep === steps.length - 1
      ? 'Mulai! <span class="material-symbols-rounded">check</span>'
      : 'Selanjutnya <span class="material-symbols-rounded">arrow_forward</span>';
  }
  document.querySelectorAll('#tut-dots .dot').forEach((d, i) => d.classList.toggle('active', i === _tutorialStep));
}

// ═══════════════════════════════════════════════════
// Init
// ═══════════════════════════════════════════════════
async function init() {
  // Voice guide
  VoiceGuide.init();

  // Voice toggle button
  const btnVoice = $('#btn-voice');
  if (btnVoice) {
    btnVoice.addEventListener('click', () => {
      _voiceEnabled = !_voiceEnabled;
      VoiceGuide.setEnabled(_voiceEnabled);
      btnVoice.innerHTML = _voiceEnabled
        ? '<span class="material-symbols-rounded">volume_up</span>'
        : '<span class="material-symbols-rounded">volume_off</span>';
      btnVoice.classList.toggle('clay-btn--muted', !_voiceEnabled);
      toast(_voiceEnabled ? 'Panduan suara aktif' : 'Panduan suara nonaktif', 'info');
    });
  }

  // Tutorial buttons
  const tutNext = $('#tut-next');
  if (tutNext) {
    tutNext.addEventListener('click', () => {
      const steps = document.querySelectorAll('.tutorial-step');
      if (_tutorialStep < steps.length - 1) { _tutorialStep++; _renderTutorial(); }
      else {
        $('#tutorial-overlay')?.classList.add('hidden');
        _autoStart();
      }
    });
  }
  $('#tut-prev')?.addEventListener('click', () => { if (_tutorialStep > 0) { _tutorialStep--; _renderTutorial(); } });
  $('#btn-tutorial')?.addEventListener('click', () => showTutorial(0));

  if (!localStorage.getItem('bppv_tutorial_seen')) {
    showTutorial(0);
    localStorage.setItem('bppv_tutorial_seen', '1');
  } else {
    $('#tutorial-overlay')?.classList.add('hidden');
    setTimeout(() => _autoStart(), 100);
  }

  // Physics
  toast('Menginisialisasi physics engine…', 'info');
  try { await initPhysics(); toast('Physics engine siap ✓', 'success'); }
  catch (e) { toast('Physics error: ' + e.message, 'error'); }

  // 3D Scene
  const sceneEl = $('#scene-container');
  if (sceneEl) {
    try { initScene(sceneEl); toast('Scene 3D siap ✓', 'success'); }
    catch (e) { console.error('Scene error:', e); }
  }

  // Oscilloscopes
  try {
    if ($('#scope-lateral'))  _scopLat  = new Scope($('#scope-lateral'),  { color: '#74b9ff', label: 'Lateral',  unit: '°/s' });
    if ($('#scope-anterior')) _scopAnt  = new Scope($('#scope-anterior'), { color: '#fd79a8', label: 'Anterior', unit: '°/s' });
    if ($('#scope-posterior'))_scopPost = new Scope($('#scope-posterior'),{ color: '#55efc4', label: 'Posterior', unit: '°/s' });
    if ($('#scope-spv'))      _scopSPV  = new Scope($('#scope-spv'),      { color: '#fdcb6e', label: 'SPV',     unit: '°/s' });
    toast('Oscilloscope siap ✓', 'success');
  } catch (e) { console.error('Scope error:', e); }

  // Processing canvases
  _procCanvas = document.createElement('canvas');
  _procCanvas.width = PROC_W;
  _procCanvas.height = PROC_H;
  _procCtx = _procCanvas.getContext('2d', { willReadFrequently: true });
  _overlayCanvas = $('#webcam-overlay-canvas');
  if (_overlayCanvas) _overlayCtx = _overlayCanvas.getContext('2d');

  // Signal processing
  const sampleRate = 30;
  _pipelineH = new SignalPipeline(sampleRate);
  _pipelineV = new SignalPipeline(sampleRate);
  _beatClassH = new BeatClassifier({ sampleRate });
  _velSmoothH = new EMA(0.4);
  _velSmoothV = new EMA(0.4);

  // Face detector + optical flow
  FaceDetector.init();
  OpticalFlow.init(PROC_W, PROC_H);

  // Start webcam
  await _startWebcam();

  // Buttons
  $('#btn-start')?.addEventListener('click', startTest);
  $('#btn-manual')?.addEventListener('click', startManual);
  $('#btn-reset')?.addEventListener('click', resetTest);
  $('#btn-export')?.addEventListener('click', exportReport);

  // Sliders
  const sliderRoll = $('#slider-roll');
  const sliderPitch = $('#slider-pitch');
  if (sliderRoll) sliderRoll.addEventListener('input', () => {
    const v = parseFloat(sliderRoll.value);
    $('#val-roll').textContent = v.toFixed(2);
    if (_manual) _headAx = v;
  });
  if (sliderPitch) sliderPitch.addEventListener('input', () => {
    const v = parseFloat(sliderPitch.value);
    $('#val-pitch').textContent = v.toFixed(2);
    if (_manual) _headAy = v;
  });

  // Start render loop
  _lastTime = performance.now();
  _fpsTime = performance.now();
  _initDone = true;
  toast('Sistem siap — memulai deteksi…', 'info');
  VoiceGuide.speak('Sistem skrining BPPV siap. Tekan tombol mulai skrining untuk memulai.');
  _loop();
}

// ═══════════════════════════════════════════════════
// Webcam
// ═══════════════════════════════════════════════════
async function _startWebcam() {
  _videoEl = $('#webcam-video');
  if (!_videoEl) { toast('Video element tidak ditemukan!', 'error'); return; }

  try {
    _stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
    });
    _videoEl.srcObject = _stream;
    await _videoEl.play();
    _hasCamera = true;
    $('#cam-status').innerHTML = '<span class="status-dot active"></span> Kamera Aktif';
    $('#val-mode').textContent = 'Real-time';
    toast('Kamera aktif ✓ Posisikan wajah Anda di tengah kamera', 'success');
    VoiceGuide.speak('Kamera aktif. Posisikan wajah dan dada Anda di tengah kamera dengan pencahayaan yang cukup.');
  } catch (e) {
    console.error('Camera error:', e);
    _hasCamera = false;
    $('#cam-status').innerHTML = '<span class="status-dot" style="background:#e17055"></span> Kamera Error';
    $('#val-mode').textContent = 'Error';
    toast('Kamera tidak tersedia: ' + e.message, 'error');
    VoiceGuide.speak('Kamera tidak terdeteksi. Mohon izinkan akses kamera.');
  }
}

function _autoStart() {
  if (!_initDone) { setTimeout(() => _autoStart(), 200); return; }
  if (_running) return;
  startTest();
}

// ═══════════════════════════════════════════════════
// Protocol Control
// ═══════════════════════════════════════════════════
function startTest() {
  if (_running) return;
  // Cancel any existing loop to prevent double-loops
  if (_rafId) { cancelAnimationFrame(_rafId); _rafId = null; }

  resetPhysics();
  _pipelineH.reset(); _pipelineV.reset();
  _beatClassH.reset();
  _velSmoothH.reset(); _velSmoothV.reset();
  _spvHistory.clear();
  _running = true; _manual = false;
  _protocolStep = 0; _phaseTimer = 0;
  _beatCount = 0; _maxSPV = 0;
  _lastStepSpoken = -1;
  _results = { right: { spv: 0, freq: 0, beats: 0 }, left: { spv: 0, freq: 0, beats: 0 } };
  _diagnosis = 'testing';
  $('#btn-start') && ($('#btn-start').disabled = true);
  $('#btn-export') && ($('#btn-export').disabled = true);

  // Show results panel
  const rp = $('#results-panel');
  if (rp) rp.classList.remove('hidden');

  toast('Memulai protokol Dix-Hallpike…', 'info');
  VoiceGuide.speak('Protokol Dix-Hallpike dimulai. Mohon duduk tegak dan pandang ke depan.');
  updateStepChips(); updateDiagnosis();
  _updateResultsPanel();

  // Restart the render loop
  _lastTime = performance.now();
  _loop();
}

function startManual() {
  if (_manual) { _manual = false; $('#btn-manual')?.classList.remove('clay-btn--primary'); return; }
  if (_running) _running = false;
  _manual = true;
  _headAx = parseFloat($('#slider-roll')?.value) || 0;
  _headAy = parseFloat($('#slider-pitch')?.value) || 0;
  $('#btn-manual')?.classList.add('clay-btn--primary');
  $('#btn-start') && ($('#btn-start').disabled = false);
  const b = $('#diagnosis-banner');
  if (b) { b.className = 'diagnosis-banner testing'; b.textContent = '🎛 Mode Manual — atur slider'; }
  toast('Mode manual aktif', 'info');
  VoiceGuide.speak('Mode manual aktif. Gunakan slider untuk mengatur orientasi kepala.');
}

function resetTest() {
  _running = false; _manual = false;
  _protocolStep = -1; _diagnosis = 'testing';
  _headAx = 0; _headAy = 0;
  _beatCount = 0; _maxSPV = 0;
  _lastStepSpoken = -1;

  // Cancel the animation loop to prevent CPU leak, restart it after reset
  if (_rafId) { cancelAnimationFrame(_rafId); _rafId = null; }

  resetPhysics();
  _pipelineH.reset(); _pipelineV.reset();
  _spvHistory.clear();
  const sr = $('#slider-roll'), sp = $('#slider-pitch');
  if (sr) { sr.value = 0; $('#val-roll').textContent = '0.00'; }
  if (sp) { sp.value = 0; $('#val-pitch').textContent = '0.00'; }
  $('#btn-start') && ($('#btn-start').disabled = false);
  $('#btn-manual') && ($('#btn-manual').disabled = false);
  $('#btn-manual')?.classList.remove('clay-btn--primary');
  $('#btn-export') && ($('#btn-export').disabled = true);
  $('#progress-fill') && ($('#progress-fill').style.width = '0%');

  // Hide results panel
  const rp = $('#results-panel');
  if (rp) rp.classList.add('hidden');

  updateStepChips(); updateDiagnosis();
  _updateResultsPanel();
  toast('Reset ✓', 'info');
  VoiceGuide.stop();

  // Restart the render loop (detection continues even when protocol is stopped)
  _lastTime = performance.now();
  _loop();
}

// ═══════════════════════════════════════════════════
// Main Loop — optimized for performance
// ═══════════════════════════════════════════════════
let _detectionFrameCount = 0;
const DETECTION_INTERVAL = 3; // only run detection every 3 frames
let _lastDetection = null;
let _scopeFrameCount = 0;
const SCOPE_INTERVAL = 2; // only draw scopes every 2 frames

function _loop() {
  _rafId = requestAnimationFrame(_loop);

  try {
    const now = performance.now();
    const dt = Math.min((now - _lastTime) / 1000, 0.05);
    _lastTime = now;

    // FPS
    _fpsCount++;
    if (now - _fpsTime >= 1000) {
      _fps = _fpsCount; _fpsCount = 0; _fpsTime = now;
      $('#val-fps-sys') && ($('#val-fps-sys').textContent = _fps);
      $('#fps-pill') && ($('#fps-pill').textContent = 'FPS: ' + _fps);
    }

    // ── DETECTION PIPELINE (not every frame — skip for performance) ──
    _detectionFrameCount++;
    if (_hasCamera && _videoEl && _videoEl.readyState >= 2 && _detectionFrameCount >= DETECTION_INTERVAL) {
      _detectionFrameCount = 0;

      // Only draw to proc canvas when we actually need detection
      _procCtx.drawImage(_videoEl, 0, 0, PROC_W, PROC_H);
      const frameData = _procCtx.getImageData(0, 0, PROC_W, PROC_H);
      const detection = FaceDetector.detect(_videoEl, PROC_W, PROC_H);

      if (detection && detection.confidence > 0.1) {
        // Validate face size — should be 15-55% of frame width (head+chest view)
        const faceWidthRatio = detection.face.w / PROC_W;
        if (faceWidthRatio < 0.15 || faceWidthRatio > 0.55) {
          // Face too small (full body) or too large (too close)
          _lastDetection = null;
          _metrics.faceDetected = false;
          _clearOverlay();
          _drawPositionGuide(faceWidthRatio < 0.15 ? 'closer' : 'farther');
          return;
        }

        _lastDetection = detection;
        _metrics.faceDetected = true;
        _metrics.confidence = detection.confidence;
        _metrics.pupilX = detection.pupil.x;
        _metrics.pupilY = detection.pupil.y;

        // Head pose
        const faceCX = detection.face.x + detection.face.w / 2;
        const faceCY = detection.face.y + detection.face.h / 2;
        _metrics.headRoll = Math.atan2(detection.rightEye.y - detection.leftEye.y, detection.rightEye.x - detection.leftEye.x) * (180 / Math.PI);
        _metrics.headPitch = ((faceCY - PROC_H / 2) / (PROC_H / 2)) * 5;
        _metrics.headYaw = ((faceCX - PROC_W / 2) / (PROC_W / 2)) * 5;

        // Optical flow — use face bounding box
        const faceROI = detection.face;
        if (faceROI.w > 10 && faceROI.h > 10) {
          const flow = OpticalFlow.compute(frameData, faceROI, PROC_W, PROC_H);
          // Convert pixel velocity to degrees/second
          // Low gain: 0.05 * fps — avoids false positives from noise
          let rawVelH = flow.velX * 0.05 * (_fps || 30);
          let rawVelV = flow.velY * 0.05 * (_fps || 30);

          // Guard against NaN/Infinity — clamp to realistic range
          if (!isFinite(rawVelH)) rawVelH = 0;
          if (!isFinite(rawVelV)) rawVelV = 0;
          rawVelH = Math.max(-50, Math.min(50, rawVelH));
          rawVelV = Math.max(-50, Math.min(50, rawVelV));

          _metrics.velH = _velSmoothH.process(rawVelH);
          _metrics.velV = _velSmoothV.process(rawVelV);

          // Final guard on smoothed values
          if (!isFinite(_metrics.velH)) _metrics.velH = 0;
          if (!isFinite(_metrics.velV)) _metrics.velV = 0;

          // Signal processing
          const timestamp = now / 1000;
          const resultH = _pipelineH.process(_metrics.velH, timestamp);
          const resultV = _pipelineV.process(_metrics.velV, timestamp);

          // Guard SPV values
          const spvH = isFinite(resultH.spv) ? Math.min(resultH.spv, 100) : 0;
          const spvV = isFinite(resultV.spv) ? Math.min(resultV.spv, 100) : 0;

          _metrics.spvH = spvH;
          _metrics.spvV = spvV;
          _metrics.spv = Math.max(spvH, spvV);
          _spvHistory.push(_metrics.spv);
          _metrics.frequency = isFinite(resultH.frequency) ? Math.min(resultH.frequency, 20) : 0;

          const total = spvH + spvV;
          _metrics.direction = total > 0.1 ? (spvH / total > 0.7 ? 'horizontal' : spvH / total < 0.3 ? 'vertical' : 'rotary') : 'none';
          _metrics.severity = _metrics.spv >= 10 ? 'severe' : _metrics.spv >= 5 ? 'moderate' : _metrics.spv >= 2 ? 'mild' : 'none';
          _metrics.isNystagmus = _metrics.spv >= 2 && _metrics.frequency >= 0.3;

          const beat = _beatClassH.process(_metrics.velH, timestamp);
          if (beat) _beatCount++;
          _metrics.beatCount = _beatCount;
          _metrics.timestamp = timestamp;

          if (_running && (_protocolStep === 1 || _protocolStep === 3)) {
            _maxSPV = Math.max(_maxSPV, _metrics.spv);
          }
        }
        _drawDetectionOverlay(detection);
      } else {
        _lastDetection = null;
        _metrics.faceDetected = false;
        _metrics.confidence = 0;
        _clearOverlay();
      }
    } else if (_lastDetection) {
      // Reuse last detection for overlay between detection frames
      _drawDetectionOverlay(_lastDetection);
    }

    // ── PROTOCOL STATE MACHINE ──
    if (_running && _protocolStep >= 0 && _protocolStep < PROTOCOL.length) {
      const step = PROTOCOL[_protocolStep];
      _phaseTimer += dt * 1000;

      _headAx += (step.headAx - _headAx) * 0.15;
      _headAy += (step.headAy - _headAy) * 0.15;

      const sr = $('#slider-roll'), sp = $('#slider-pitch');
      if (sr) sr.value = _headAx;
      $('#val-roll') && ($('#val-roll').textContent = _headAx.toFixed(2));
      $('#val-pitch') && ($('#val-pitch').textContent = _headAy.toFixed(2));

      // Voice guidance for each step
      if (_protocolStep !== _lastStepSpoken) {
        _lastStepSpoken = _protocolStep;
        if (step.voice) VoiceGuide.speakStep(step.voice);
      }

      // Update results panel in real-time
      _updateResultsPanel();

      if (step.duration > 0 && _phaseTimer >= step.duration) {
        if (_protocolStep === 1) _results.right = { spv: _maxSPV, freq: _metrics.frequency, beats: _beatCount };
        if (_protocolStep === 3) _results.left = { spv: _maxSPV, freq: _metrics.frequency, beats: _beatCount };

        _protocolStep++; _phaseTimer = 0; _beatCount = 0; _maxSPV = 0;
        updateStepChips();

        if (_protocolStep >= PROTOCOL.length) {
          _running = false;
          _protocolStep = PROTOCOL.length - 1;
          _diagnosis = classify();
          $('#btn-start') && ($('#btn-start').disabled = false);
          $('#btn-export') && ($('#btn-export').disabled = false);
          toast('Skrining selesai!', 'success');

          // Show final results
          _showFinalResults();

          // Read results aloud (after a short delay)
          setTimeout(() => VoiceGuide.speakResult(_diagnosis), 1000);
        }
      }
      stepPhysics(_headAx, _headAy, dt);
      updateProgressBar();
    } else if (_manual) {
      stepPhysics(_headAx, _headAy, dt);
    } else {
      stepPhysics(_headAx, _headAy, dt);
    }

    // ── UPDATE PHYSICS (always — lightweight) ──
    const canals = [getCanal(0), getCanal(1), getCanal(2)];
    const canalSPV = [getCanalSPV(0), getCanalSPV(1), getCanalSPV(2)];
    const otoX = getOtolithX();

    // Oscilloscopes (not every frame — skip for performance)
    _scopeFrameCount++;
    if (_scopeFrameCount >= SCOPE_INTERVAL) {
      _scopeFrameCount = 0;
      if (_scopLat)  { _scopLat.push(canalSPV[0]); _scopLat.draw(); }
      if (_scopAnt)  { _scopAnt.push(canalSPV[1]); _scopAnt.draw(); }
      if (_scopPost) { _scopPost.push(canalSPV[2]); _scopPost.draw(); }
      if (_scopSPV)  { _scopSPV.push(_metrics.velH || 0); _scopSPV.draw(); }
    }

    // 3D Scene (lightweight — Three.js handles its own frame rate)
    updateScene({ otolithX: otoX, canals, headAx: _headAx, headAy: _headAy });

    // Metrics (lightweight DOM updates)
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('val-spv', (_metrics.spv || 0).toFixed(2));
    set('val-freq', (_metrics.frequency || 0).toFixed(1));
    set('val-conf', ((_metrics.confidence || 0) * 100).toFixed(0) + '%');
    set('val-oto', otoX.toFixed(4));
    set('val-time', getTime().toFixed(1));
    set('val-lateral', canalSPV[0].toFixed(2));
    set('val-anterior', canalSPV[1].toFixed(2));
    set('val-posterior', canalSPV[2].toFixed(2));
    set('val-spv-scope', (_metrics.velH || 0).toFixed(2));
    set('beat-pill', 'Beat: ' + _metrics.beatCount);

    updateDiagnosis();

  } catch (e) { console.error('Loop error:', e); }
}

// ═══════════════════════════════════════════════════
// Results Panel
// ═══════════════════════════════════════════════════
function _updateResultsPanel() {
  // Real-time metrics
  setTxt('rt-spv', (_metrics.spv || 0).toFixed(2));
  setTxt('rt-freq', (_metrics.frequency || 0).toFixed(1));
  setTxt('rt-direction', _metrics.direction);
  setTxt('rt-severity', _metrics.severity);
  setTxt('rt-beats', _metrics.beatCount);

  // Severity badge color
  const sevEl = document.getElementById('rt-severity');
  if (sevEl) {
    sevEl.className = 'result-value severity-' + _metrics.severity;
  }

  // Right results
  setTxt('res-right-spv', _results.right.spv.toFixed(2));
  setTxt('res-right-freq', _results.right.freq.toFixed(1));
  setTxt('res-right-beats', _results.right.beats);

  // Left results
  setTxt('res-left-spv', _results.left.spv.toFixed(2));
  setTxt('res-left-freq', _results.left.freq.toFixed(1));
  setTxt('res-left-beats', _results.left.beats);

  // Diagnosis
  const diagEl = document.getElementById('res-diagnosis');
  if (diagEl) {
    const labels = { testing: 'Sedang berjalan…', normal: 'Normal — BPPV Negatif', warning: 'Nystagmus Ringan', positive: 'BPPV Positif' };
    diagEl.textContent = labels[_diagnosis] || '';
    diagEl.className = 'result-diagnosis diag-' + _diagnosis;
  }

  // Nystagmus indicator
  const nystEl = document.getElementById('rt-nystagmus');
  if (nystEl) {
    nystEl.textContent = _metrics.isNystagmus ? 'TERDETEKSI' : 'Tidak Terdeteksi';
    nystEl.className = 'result-value ' + (_metrics.isNystagmus ? 'nyst-active' : 'nyst-none');
  }
}

function setTxt(id, v) {
  const el = document.getElementById(id);
  if (el) el.textContent = v;
}

// ═══════════════════════════════════════════════════
// Final Results Display
// ═══════════════════════════════════════════════════
function _showFinalResults() {
  // Update results panel with final data
  _updateResultsPanel();

  // Scroll to results panel
  const rp = $('#results-panel');
  if (rp) {
    rp.classList.remove('hidden');
    rp.scrollIntoView({ behavior: 'smooth', block: 'center' });

    // Add a "completed" visual state
    rp.style.border = '2px solid var(--c-primary)';
    rp.style.boxShadow = '0 0 20px rgba(15,118,110,.15)';
  }

  // Update diagnosis banner to final state
  const banner = $('#diagnosis-banner');
  if (banner) {
    const labels = {
      normal:   '✅ Hasil: Normal — Tidak terdeteksi BPPV',
      warning:  '⚠️ Hasil: Nystagmus ringan — evaluasi lanjutan diperlukan',
      positive: '🔴 Hasil: BPPV Positif — segera konsultasi dokter THT',
    };
    banner.textContent = labels[_diagnosis] || 'Skrining selesai';
    banner.className = 'diagnosis-banner ' + _diagnosis;
  }

  // Enable export button
  $('#btn-export') && ($('#btn-export').disabled = false);
}

// ═══════════════════════════════════════════════════
// Overlay Drawing
// ═══════════════════════════════════════════════════
function _drawDetectionOverlay(detection) {
  if (!_overlayCtx || !_overlayCanvas) return;
  const oc = _overlayCtx;
  const w = _overlayCanvas.width = _overlayCanvas.parentElement.clientWidth;
  const h = _overlayCanvas.height = _overlayCanvas.parentElement.clientHeight;
  const sx = w / PROC_W, sy = h / PROC_H;

  oc.clearRect(0, 0, w, h);

  // Face box
  const fx = detection.face.x * sx, fy = detection.face.y * sy;
  const fw = detection.face.w * sx, fh = detection.face.h * sy;
  oc.strokeStyle = 'rgba(15,118,110,0.4)';
  oc.lineWidth = 2; oc.setLineDash([6, 3]);
  oc.strokeRect(fx, fy, fw, fh);
  oc.setLineDash([]);

  // Eye tracking region (upper 40% of face, center 70%)
  const erx = fx + fw * 0.15;
  const ery = fy + fh * 0.15;
  const erw = fw * 0.70;
  const erh = fh * 0.35;
  oc.strokeStyle = 'rgba(37,99,235,0.7)';
  oc.lineWidth = 2;
  oc.strokeRect(erx, ery, erw, erh);
  oc.fillStyle = 'rgba(37,99,235,0.05)';
  oc.fillRect(erx, ery, erw, erh);

  // Labels
  oc.font = '600 10px Plus Jakarta Sans, sans-serif';
  oc.fillStyle = 'rgba(37,99,235,0.9)';
  oc.fillText('ROI Mata', erx + 2, ery - 4);

  // Pupil centroid
  const pcx = detection.pupil.x * sx, pcy = detection.pupil.y * sy;
  oc.fillStyle = 'rgba(220,38,38,0.9)';
  oc.beginPath(); oc.arc(pcx, pcy, 5, 0, Math.PI * 2); oc.fill();
  oc.strokeStyle = 'rgba(220,38,38,0.5)'; oc.lineWidth = 1;
  oc.beginPath(); oc.moveTo(pcx - 10, pcy); oc.lineTo(pcx + 10, pcy);
  oc.moveTo(pcx, pcy - 10); oc.lineTo(pcx, pcy + 10); oc.stroke();

  // Velocity vector
  if (Math.abs(_metrics.velH) > 0.3 || Math.abs(_metrics.velV) > 0.3) {
    oc.strokeStyle = 'rgba(5,150,105,0.9)';
    oc.lineWidth = 2;
    oc.beginPath(); oc.moveTo(pcx, pcy);
    oc.lineTo(pcx + _metrics.velH * 5, pcy + _metrics.velV * 5);
    oc.stroke();
  }

  // SPV bar at bottom
  if (_metrics.spv > 0.1) {
    const barH = 4, barW = Math.min(_metrics.spv / 15, 1) * w;
    oc.fillStyle = _metrics.spv > 10 ? 'rgba(220,38,38,0.8)' : _metrics.spv > 5 ? 'rgba(217,119,6,0.8)' : 'rgba(5,150,105,0.8)';
    oc.fillRect(0, h - barH, barW, barH);
  }
}

function _clearOverlay() {
  if (!_overlayCtx || !_overlayCanvas) return;
  _overlayCtx.clearRect(0, 0, _overlayCanvas.width, _overlayCanvas.height);
}

/**
 * Draw positioning guide when face is not properly positioned.
 * @param {string} reason — 'closer' (face too small) or 'farther' (face too large)
 */
function _drawPositionGuide(reason) {
  if (!_overlayCtx || !_overlayCanvas) return;
  const oc = _overlayCtx;
  const w = _overlayCanvas.width = _overlayCanvas.parentElement.clientWidth;
  const h = _overlayCanvas.height = _overlayCanvas.parentElement.clientHeight;
  oc.clearRect(0, 0, w, h);

  // Semi-transparent overlay
  oc.fillStyle = 'rgba(15,23,42,0.3)';
  oc.fillRect(0, 0, w, h);

  // Target oval (where face should be)
  const cx = w / 2, cy = h * 0.4;
  const rx = w * 0.2, ry = h * 0.3;
  oc.strokeStyle = 'rgba(15,118,110,0.7)';
  oc.lineWidth = 3;
  oc.setLineDash([8, 4]);
  oc.beginPath();
  oc.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  oc.stroke();
  oc.setLineDash([]);

  // Icon and text
  const icon = reason === 'closer' ? '📷➡️👤' : '📷⬅️👤';
  const msg = reason === 'closer'
    ? 'Posisikan wajah Anda lebih dekat ke kamera'
    : 'Posisikan wajah Anda lebih jauh dari kamera';

  oc.font = '600 14px Plus Jakarta Sans, sans-serif';
  oc.fillStyle = 'rgba(255,255,255,0.95)';
  oc.textAlign = 'center';
  oc.fillText(msg, cx, h * 0.78);

  oc.font = '500 11px Plus Jakarta Sans, sans-serif';
  oc.fillStyle = 'rgba(255,255,255,0.7)';
  oc.fillText('Kepala & dada terlihat di dalam oval', cx, h * 0.85);

  // Subtitle
  oc.font = '400 10px Plus Jakarta Sans, sans-serif';
  oc.fillStyle = 'rgba(255,255,255,0.5)';
  oc.fillText('Pastikan pencahayaan cukup dan wajah menghadap kamera', cx, h * 0.92);

  oc.textAlign = 'left'; // reset
}

// ═══════════════════════════════════════════════════
// UI Helpers
// ═══════════════════════════════════════════════════
function updateStepChips() {
  document.querySelectorAll('.step-chip').forEach((chip) => {
    const i = parseInt(chip.dataset.step);
    chip.classList.remove('active', 'done');
    if (i < _protocolStep) chip.classList.add('done');
    else if (i === _protocolStep && _running) chip.classList.add('active');
  });
}

function updateProgressBar() {
  const fill = $('#progress-fill');
  if (!fill) return;
  const total = PROTOCOL.reduce((s, p) => s + p.duration, 0);
  const elapsed = PROTOCOL.slice(0, _protocolStep).reduce((s, p) => s + p.duration, 0) + _phaseTimer;
  fill.style.width = ((elapsed / total) * 100).toFixed(1) + '%';
}

function updateDiagnosis() {
  const banner = $('#diagnosis-banner');
  if (!banner) return;
  banner.className = 'diagnosis-banner ' + _diagnosis;
  const labels = {
    testing:  '⏳ Menjalankan protokol Dix-Hallpike…',
    normal:   '✅ Tidak terdeteksi nystagmus patologis — BPPV negatif',
    warning:  '⚠️ Nystagmus ringan terdeteksi — evaluasi lanjutan diperlukan',
    positive: '🔴 Nystagmus khas BPPV terdeteksi — rujuk spesialis THT',
  };
  banner.textContent = labels[_diagnosis] || '';
}

function classify() {
  const maxSpv = Math.max(_results.right.spv, _results.left.spv);
  const maxFreq = Math.max(_results.right.freq, _results.left.freq);
  if (maxSpv > 3 && maxFreq > 0.3) return 'positive';
  if (maxSpv > 1) return 'warning';
  return 'normal';
}

function exportReport() {
  const now = new Date();
  const dateStr = now.toLocaleDateString('id-ID', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const timeStr = now.toLocaleTimeString('id-ID');

  const diagLabels = {
    normal: 'NORMAL — BPPV Negatif',
    warning: 'NYSTAGMUS RINGAN — Evaluasi Lanjutan',
    positive: 'BPPV POSITIF — Rujuk Spesialis THT',
    testing: 'Belum Selesai',
  };

  const diagColors = {
    normal: '#059669',
    warning: '#d97706',
    positive: '#dc2626',
    testing: '#94a3b8',
  };

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <title>Laporan Skrining BPPV</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Segoe UI', sans-serif; color: #1e293b; padding: 40px; max-width: 800px; margin: 0 auto; }
    .header { text-align: center; margin-bottom: 30px; border-bottom: 3px solid #0f766e; padding-bottom: 20px; }
    .header h1 { font-size: 24px; color: #0f766e; }
    .header p { color: #64748b; font-size: 14px; margin-top: 5px; }
    .section { margin-bottom: 24px; }
    .section h2 { font-size: 16px; color: #0f766e; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; margin-bottom: 12px; }
    .row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f1f5f9; }
    .row span:first-child { color: #64748b; font-weight: 500; }
    .row span:last-child { font-weight: 700; font-family: monospace; }
    .diagnosis { text-align: center; padding: 20px; border-radius: 12px; margin: 20px 0; font-size: 20px; font-weight: 800; }
    .diagnosis.normal { background: #d1fae5; color: #059669; }
    .diagnosis.warning { background: #fef3c7; color: #d97706; }
    .diagnosis.positive { background: #fee2e2; color: #dc2626; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; }
    .card h3 { font-size: 14px; color: #475569; margin-bottom: 8px; }
    .footer { text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #e2e8f0; color: #94a3b8; font-size: 12px; }
    @media print { body { padding: 20px; } }
  </style>
</head>
<body>
  <div class="header">
    <h1>🏥 Laporan Skrining BPPV</h1>
    <p>NeuroScreen — Sistem Skrining Vertigo Real-time</p>
    <p>${dateStr} • ${timeStr}</p>
  </div>

  <div class="diagnosis ${_diagnosis}">
    ${diagLabels[_diagnosis] || 'Tidak Diketahui'}
  </div>

  <div class="section">
    <h2>📊 Hasil Dix-Hallpike</h2>
    <div class="grid">
      <div class="card">
        <h3>🔵 Dix-Hallpike Kanan</h3>
        <div class="row"><span>SPV</span><span>${_results.right.spv.toFixed(2)} °/s</span></div>
        <div class="row"><span>Frekuensi</span><span>${_results.right.freq.toFixed(1)} Hz</span></div>
        <div class="row"><span>Beat</span><span>${_results.right.beats}</span></div>
      </div>
      <div class="card">
        <h3>🔴 Dix-Hallpike Kiri</h3>
        <div class="row"><span>SPV</span><span>${_results.left.spv.toFixed(2)} °/s</span></div>
        <div class="row"><span>Frekuensi</span><span>${_results.left.freq.toFixed(1)} Hz</span></div>
        <div class="row"><span>Beat</span><span>${_results.left.beats}</span></div>
      </div>
    </div>
  </div>

  <div class="section">
    <h2>📈 Metrik Nystagmus</h2>
    <div class="row"><span>SPV Maksimum</span><span>${Math.max(_results.right.spv, _results.left.spv).toFixed(2)} °/s</span></div>
    <div class="row"><span>Frekuensi</span><span>${Math.max(_results.right.freq, _results.left.freq).toFixed(1)} Hz</span></div>
    <div class="row"><span>Arah</span><span>${_metrics.direction}</span></div>
    <div class="row"><span>Keparahan</span><span>${_metrics.severity}</span></div>
  </div>

  <div class="section">
    <h2>📋 Interpretasi</h2>
    <p style="line-height:1.7;color:#475569;">
      ${_diagnosis === 'normal' ? 'Hasil skrining menunjukkan tidak adanya nystagmus patologis. Tidak ditemukan indikasi BPPV pada pemeriksaan ini.' :
        _diagnosis === 'warning' ? 'Terdeteksi nystagmus ringan. Disarankan untuk melakukan evaluasi lanjutan dengan dokter spesialis THT untuk konfirmasi diagnosis.' :
        _diagnosis === 'positive' ? 'Terdeteksi nystagmus khas BPPV dengan parameter yang signifikan. Disarankan untuk segera berkonsultasi dengan dokter spesialis THT untuk penanganan lebih lanjut.' :
        'Skrining belum selesai.'}
    </p>
  </div>

  <div class="footer">
    <p>Laporan ini dihasilkan oleh sistem NeuroScreen — BPPV Vestibular Screening</p>
    <p>Dokumen ini bukan pengganti diagnosis medis profesional.</p>
  </div>
</body>
</html>`;

  // Open in new window for printing
  const printWindow = window.open('', '_blank');
  if (printWindow) {
    printWindow.document.write(html);
    printWindow.document.close();
    setTimeout(() => printWindow.print(), 500);
  }

  // Also save as HTML file
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `laporan-bppv-${now.toISOString().slice(0, 10)}.html`;
  a.click();
  URL.revokeObjectURL(url);

  toast('Laporan siap cetak ✓', 'success');
  VoiceGuide.speak('Laporan skrining berhasil dibuat. Silakan cetak atau simpan.');
}

// Boot
document.addEventListener('DOMContentLoaded', init);
