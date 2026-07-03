/**
 * app.js — Main BPPV screening controller.
 *
 * Architecture:
 *   MediaPipe Face Mesh + Iris → Eye Tracker → Signal Processing Pipeline
 *   Cannon.js Physics Engine → Three.js 3D Visualization
 *   Chart.js → Real-time nystagmus frequency visualization
 *   Dix-Hallpike Protocol FSM → Voice Guide (Indonesian)
 *
 * All data from webcam. 100% client-side.
 */

// ─── CV Pipeline (MediaPipe) ───
import * as MediaPipeDetector from './cv/mediapipe-detector.js';
import * as EyeTracker from './cv/eye-tracker.js';
import { initBridge, beginFrame, endFrame, getContext as getOverlayCtx, getDimensions as getOverlayDims, trackTiming, getStats as getBridgeStats } from './cv/canvas-bridge.js';

// ─── Physics (Cannon.js) ───
import { initPhysics, stepPhysics, resetPhysics, getOtolithX, getCanal, getCanalSPV, getTime, getPhysicsState } from './physics/vestibular-physics.js';
import { initScene, updateScene, destroyScene, getScene } from './physics/scene-3d.js';
import { VisualStimulus, StimulusType } from './physics/visual-stimulus.js';

// ─── DSP ───
import { EMA, CircularBuffer, BeatClassifier, SignalPipeline, SimpleFFT } from './dsp/signal-processor.js';
import { NystagmusDetector } from './dsp/nystagmus-detector.js';

// ─── UI ───
import { Scope } from './ui/scope.js';
import { initCharts, pushVelocity, pushFrequencySpectrum, pushSPV, clearCharts, destroyCharts } from './ui/nystagmus-chart.js';

// ─── Voice ───
import * as VoiceGuide from './voice/voice-guide.js';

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

// Processing (overlay canvas managed by canvas-bridge.js)
let _pipelineH = null, _pipelineV = null;
let _beatClassH = null;
let _velSmoothH = null, _velSmoothV = null;
let _nystagmusDetector = null;  // Step 3: zero-dataset nystagmus algorithm

// MediaPipe
let _mediapipeReady = false;

// Visual Stimulus
let _visualStimulus = null;
let _activeStimulus = null; // current stimulus clinical data

// Metrics
let _metrics = {
  velH: 0, velV: 0, spv: 0, spvH: 0, spvV: 0,
  frequency: 0, direction: 'none', severity: 'none',
  isNystagmus: false, pupilX: 0, pupilY: 0,
  faceDetected: false, confidence: 0,
  headRoll: 0, headPitch: 0, headYaw: 0,
  beatCount: 0, fps: 0, timestamp: 0,
  // Step 3: Nystagmus algorithm metrics
  riskPercent: 0, riskLevel: 'normal', nystagmusDetected: false,
  bandPower: 0, powerRatio: 0, zeroCrossingRate: 0,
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

  // ── Physics (Cannon.js) ──
  toast('Menginisialisasi Cannon.js physics engine…', 'info');
  try { await initPhysics(); toast('Physics engine siap ✓', 'success'); }
  catch (e) { toast('Physics error: ' + e.message, 'error'); }

  // ── 3D Scene (Three.js) ──
  const sceneEl = $('#scene-container');
  if (sceneEl) {
    try { initScene(sceneEl); toast('Scene 3D siap ✓', 'success'); }
    catch (e) { console.error('Scene error:', e); }
  }

  // ── Visual Stimulus (vestibular provocation) ──
  try {
    const threeScene = getScene();
    if (threeScene) {
      _visualStimulus = new VisualStimulus(threeScene);
      toast('Visual stimulus engine siap ✓', 'success');
    }
  } catch (e) { console.error('Stimulus error:', e); }

  // ── MediaPipe Face Mesh ──
  toast('Menginisialisasi MediaPipe Face Mesh…', 'info');
  try {
    _mediapipeReady = await MediaPipeDetector.init({ delegate: 'GPU' });
    if (_mediapipeReady) {
      toast('MediaPipe Face Mesh siap ✓', 'success');
      $('#val-mode').textContent = 'MediaPipe';
    } else {
      toast('MediaPipe gagal — menggunakan fallback', 'error');
      $('#val-mode').textContent = 'Fallback';
    }
  } catch (e) {
    console.error('MediaPipe error:', e);
    toast('MediaPipe error: ' + e.message, 'error');
  }

  // ── Eye Tracker ──
  EyeTracker.init();

  // ── Oscilloscopes ──
  try {
    if ($('#scope-lateral'))  _scopLat  = new Scope($('#scope-lateral'),  { color: '#74b9ff', label: 'Lateral',  unit: '°/s' });
    if ($('#scope-anterior')) _scopAnt  = new Scope($('#scope-anterior'), { color: '#fd79a8', label: 'Anterior', unit: '°/s' });
    if ($('#scope-posterior'))_scopPost = new Scope($('#scope-posterior'),{ color: '#55efc4', label: 'Posterior', unit: '°/s' });
    if ($('#scope-spv'))      _scopSPV  = new Scope($('#scope-spv'),      { color: '#fdcb6e', label: 'SPV',     unit: '°/s' });
    toast('Oscilloscope siap ✓', 'success');
  } catch (e) { console.error('Scope error:', e); }

  // ── Chart.js Visualizations ──
  try {
    initCharts({
      velocity: 'chart-velocity',
      frequency: 'chart-frequency',
      spv: 'chart-spv',
    });
    toast('Chart.js siap ✓', 'success');
  } catch (e) { console.error('Chart error:', e); }

  // ── Canvas Bridge (transparent overlay on top of video) ──
  // Manages: HiDPI size sync, DPR scaling, clear-to-transparent,
  // pointer-events passthrough, frame timing tracking.
  // The overlay canvas sits at z-index:1 above the <video> (z-index:0).
  // Three.js has its OWN canvas in #scene-container (separate WebGL context).
  initBridge({
    overlayCanvasId: 'webcam-overlay-canvas',
    videoId: 'webcam-video',
    containerId: 'webcam-wrapper',
  });

  // ── Signal processing ──
  const sampleRate = 30;
  _pipelineH = new SignalPipeline(sampleRate);
  _pipelineV = new SignalPipeline(sampleRate);
  _beatClassH = new BeatClassifier({ sampleRate });
  _velSmoothH = new EMA(0.4);
  _velSmoothV = new EMA(0.4);

  // ── Nystagmus Detector (Step 3: zero-dataset algorithm) ──
  // Processes raw pupil (x,y) → velocity → bandpass(2-5Hz) → FFT → risk score
  _nystagmusDetector = new NystagmusDetector(sampleRate);

  // ── Start webcam ──
  await _startWebcam();

  // ── Buttons ──
  $('#btn-start')?.addEventListener('click', startTest);
  $('#btn-manual')?.addEventListener('click', startManual);
  $('#btn-reset')?.addEventListener('click', resetTest);
  $('#btn-export')?.addEventListener('click', exportReport);

  // ── Visual Stimulus Buttons ──
  document.querySelectorAll('[data-stimulus]').forEach(btn => {
    btn.addEventListener('click', () => {
      const type = btn.dataset.stimulus;
      if (_visualStimulus) {
        _visualStimulus.start(type, { intensity: 1.0, direction: 1 });
        _updateStimulusUI(type);
        toast('Stimulus aktif: ' + btn.textContent.trim(), 'info');
      }
    });
  });
  $('#stim-stop')?.addEventListener('click', () => {
    if (_visualStimulus) {
      _visualStimulus.stop();
      _activeStimulus = null;
      _updateStimulusUI(null);
      toast('Stimulus dihentikan', 'info');
    }
  });

  // ── Sliders ──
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

  // ── Start render loop ──
  _lastTime = performance.now();
  _fpsTime = performance.now();
  _initDone = true;
  toast('Sistem siap — memulai deteksi MediaPipe…', 'info');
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
  if (_rafId) { cancelAnimationFrame(_rafId); _rafId = null; }

  resetPhysics();
  _pipelineH.reset(); _pipelineV.reset();
  _beatClassH.reset();
  _velSmoothH.reset(); _velSmoothV.reset();
  _spvHistory.clear();
  clearCharts();
  EyeTracker.reset();
  _nystagmusDetector.reset();
  _running = true; _manual = false;
  _protocolStep = 0; _phaseTimer = 0;
  _beatCount = 0; _maxSPV = 0;
  _lastStepSpoken = -1;
  _results = { right: { spv: 0, freq: 0, beats: 0 }, left: { spv: 0, freq: 0, beats: 0 } };
  _diagnosis = 'testing';
  $('#btn-start') && ($('#btn-start').disabled = true);
  $('#btn-export') && ($('#btn-export').disabled = true);

  const rp = $('#results-panel');
  if (rp) rp.classList.remove('hidden');

  toast('Memulai protokol Dix-Hallpike…', 'info');
  VoiceGuide.speak('Protokol Dix-Hallpike dimulai. Mohon duduk tegak dan pandang ke depan.');
  updateStepChips(); updateDiagnosis();
  _updateResultsPanel();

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

  if (_rafId) { cancelAnimationFrame(_rafId); _rafId = null; }

  resetPhysics();
  _pipelineH.reset(); _pipelineV.reset();
  _spvHistory.clear();
  clearCharts();
  EyeTracker.reset();
  _nystagmusDetector.reset();
  if (_visualStimulus) { _visualStimulus.stop(); _activeStimulus = null; _updateStimulusUI(null); }
  const sr = $('#slider-roll'), sp = $('#slider-pitch');
  if (sr) { sr.value = 0; $('#val-roll').textContent = '0.00'; }
  if (sp) { sp.value = 0; $('#val-pitch').textContent = '0.00'; }
  $('#btn-start') && ($('#btn-start').disabled = false);
  $('#btn-manual') && ($('#btn-manual').disabled = false);
  $('#btn-manual')?.classList.remove('clay-btn--primary');
  $('#btn-export') && ($('#btn-export').disabled = true);
  $('#progress-fill') && ($('#progress-fill').style.width = '0%');

  const rp = $('#results-panel');
  if (rp) rp.classList.add('hidden');

  updateStepChips(); updateDiagnosis();
  _updateResultsPanel();
  toast('Reset ✓', 'info');
  VoiceGuide.stop();

  _lastTime = performance.now();
  _loop();
}

// ═══════════════════════════════════════════════════
// Main Loop
// ═══════════════════════════════════════════════════
let _detectionFrameCount = 0;
const DETECTION_INTERVAL = 2;
let _lastDetection = null;
let _scopeFrameCount = 0;
const SCOPE_INTERVAL = 2;
let _chartFrameCount = 0;
const CHART_INTERVAL = 4; // update charts every 4 frames

function _loop() {
  _rafId = requestAnimationFrame(_loop);

  try {
    const frameStart = performance.now();
    const now = frameStart;
    const dt = Math.min((now - _lastTime) / 1000, 0.05);
    _lastTime = now;

    // FPS
    _fpsCount++;
    if (now - _fpsTime >= 1000) {
      _fps = _fpsCount; _fpsCount = 0; _fpsTime = now;
      $('#val-fps-sys') && ($('#val-fps-sys').textContent = _fps);
      $('#fps-pill') && ($('#fps-pill').textContent = 'FPS: ' + _fps);
    }

    // ── MEDIAPIPE DETECTION PIPELINE ──
    _detectionFrameCount++;
    if (_hasCamera && _videoEl && _videoEl.readyState >= 2 && _detectionFrameCount >= DETECTION_INTERVAL) {
      _detectionFrameCount = 0;

      let detection = null;
      if (_mediapipeReady) {
        const detStart = performance.now();
        detection = MediaPipeDetector.detect(_videoEl, 640, 480);
        trackTiming('detection', performance.now() - detStart);
      }

      if (detection && detection.confidence > 0.1) {
        _lastDetection = detection;
        _metrics.faceDetected = true;
        _metrics.confidence = detection.confidence;
        _metrics.pupilX = detection.pupil.x;
        _metrics.pupilY = detection.pupil.y;

        // Head pose from MediaPipe
        _metrics.headRoll = detection.pose.roll;
        _metrics.headPitch = detection.pose.pitch;
        _metrics.headYaw = detection.pose.yaw;

        // Eye tracking → velocity
        const eyeMetrics = EyeTracker.processDetection(detection);

        // Smooth velocity
        let rawVelH = eyeMetrics.velX;
        let rawVelV = eyeMetrics.velY;

        if (!isFinite(rawVelH)) rawVelH = 0;
        if (!isFinite(rawVelV)) rawVelV = 0;
        rawVelH = Math.max(-50, Math.min(50, rawVelH));
        rawVelV = Math.max(-50, Math.min(50, rawVelV));

        _metrics.velH = _velSmoothH.process(rawVelH);
        _metrics.velV = _velSmoothV.process(rawVelV);

        if (!isFinite(_metrics.velH)) _metrics.velH = 0;
        if (!isFinite(_metrics.velV)) _metrics.velV = 0;

        // Signal processing
        const timestamp = now / 1000;
        const resultH = _pipelineH.process(_metrics.velH, timestamp);
        const resultV = _pipelineV.process(_metrics.velV, timestamp);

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

        // ── STEP 3: Nystagmus Detection Algorithm (Zero-Dataset) ──
        // Processes raw pupil (x,y) → velocity → bandpass(2-5Hz) → FFT → BPPV risk
        const nystResult = _nystagmusDetector.processPupil(
          detection.pupil.x,
          detection.pupil.y,
          timestamp,
          {
            faceWidth: detection.face?.w || 320,
            isBlinking: eyeMetrics.isBlinking,
            confidence: detection.confidence,
          }
        );

        // Update metrics with nystagmus detector output
        _metrics.riskPercent = nystResult.riskPercent;
        _metrics.riskLevel = nystResult.riskLevel;
        _metrics.nystagmusDetected = nystResult.detected;
        _metrics.bandPower = nystResult.bandPower;
        _metrics.powerRatio = nystResult.powerRatio;
        _metrics.zeroCrossingRate = nystResult.zeroCrossingRate;

        if (_running && (_protocolStep === 1 || _protocolStep === 3)) {
          _maxSPV = Math.max(_maxSPV, _metrics.spv);
        }

        // Draw MediaPipe overlay
        _drawMediaPipeOverlay(detection);

        // Push to charts (throttled)
        _chartFrameCount++;
        if (_chartFrameCount >= CHART_INTERVAL) {
          _chartFrameCount = 0;
          pushVelocity(_metrics.velH, _metrics.velV);
          pushSPV(_metrics.spv);

          // FFT frequency spectrum from nystagmus detector (Step 3)
          const spectrum = _nystagmusDetector.getSpectrum();
          if (spectrum.frequencies.length > 5) {
            pushFrequencySpectrum(spectrum.frequencies, spectrum.magnitudes);
          }
        }
      } else {
        _lastDetection = null;
        _metrics.faceDetected = false;
        _metrics.confidence = 0;
        _clearOverlay();
      }
    } else if (_lastDetection) {
      _drawMediaPipeOverlay(_lastDetection);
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

      if (_protocolStep !== _lastStepSpoken) {
        _lastStepSpoken = _protocolStep;
        if (step.voice) VoiceGuide.speakStep(step.voice);
      }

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
          _showFinalResults();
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

    // ── UPDATE PHYSICS STATE ──
    const physState = getPhysicsState();

    // Oscilloscopes (throttled)
    _scopeFrameCount++;
    if (_scopeFrameCount >= SCOPE_INTERVAL) {
      _scopeFrameCount = 0;
      if (_scopLat)  { _scopLat.push(physState.canalSPV[0]); _scopLat.draw(); }
      if (_scopAnt)  { _scopAnt.push(physState.canalSPV[1]); _scopAnt.draw(); }
      if (_scopPost) { _scopPost.push(physState.canalSPV[2]); _scopPost.draw(); }
      if (_scopSPV)  { _scopSPV.push(_metrics.velH || 0); _scopSPV.draw(); }
    }

    // 3D Scene
    updateScene({
      otolithX: physState.otolithX,
      otolithY: physState.otolithY,
      canals: physState.canals,
      headAx: _headAx,
      headAy: _headAy,
    });

    // Visual Stimulus (vestibular provocation)
    if (_visualStimulus && _visualStimulus.isActive()) {
      _activeStimulus = _visualStimulus.update(dt);
    }

    // Metrics DOM updates
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('val-risk', (_metrics.riskPercent || 0) + '%');
    set('val-spv', (_metrics.spv || 0).toFixed(2));
    set('val-freq', (_metrics.frequency || 0).toFixed(1));
    set('val-conf', ((_metrics.confidence || 0) * 100).toFixed(0) + '%');
    set('val-oto', physState.otolithX.toFixed(4));
    set('val-time', physState.time.toFixed(1));
    set('val-lateral', physState.canalSPV[0].toFixed(2));
    set('val-anterior', physState.canalSPV[1].toFixed(2));
    set('val-posterior', physState.canalSPV[2].toFixed(2));
    set('val-spv-scope', (_metrics.velH || 0).toFixed(2));
    set('beat-pill', 'Beat: ' + _metrics.beatCount);

    updateDiagnosis();

    // ── FRAME TIMING ──
    trackTiming('total', performance.now() - frameStart);

  } catch (e) { console.error('Loop error:', e); }
}

// ═══════════════════════════════════════════════════
// MediaPipe Overlay Drawing (via Canvas Bridge)
// ═══════════════════════════════════════════════════
function _drawMediaPipeOverlay(detection) {
  const oc = getOverlayCtx();
  if (!oc) return;

  // Bridge handles: size sync, DPR scaling, clear-to-transparent
  beginFrame();

  // Get CSS-pixel dimensions from bridge (already DPR-scaled internally)
  const { width: w, height: h } = getOverlayDims();
  if (w < 10 || h < 10) return;

  // Draw MediaPipe landmarks (iris circles, eye contours, face oval)
  MediaPipeDetector.drawOverlay(oc, detection, w, h);

  // SPV bar at bottom
  if (_metrics.spv > 0.1) {
    const barH = 4, barW = Math.min(_metrics.spv / 15, 1) * w;
    oc.fillStyle = _metrics.spv > 10 ? 'rgba(220,38,38,0.8)' : _metrics.spv > 5 ? 'rgba(217,119,6,0.8)' : 'rgba(5,150,105,0.8)';
    oc.fillRect(0, h - barH, barW, barH);
  }

  // Position guide if face not properly sized
  if (detection.face) {
    const faceWidthRatio = detection.face.w / w;
    if (faceWidthRatio < 0.15 || faceWidthRatio > 0.55) {
      _drawPositionGuide(oc, w, h, faceWidthRatio < 0.15 ? 'closer' : 'farther');
    }
  }

  endFrame();
}

function _clearOverlay() {
  const oc = getOverlayCtx();
  if (!oc) return;
  beginFrame(); // clears to transparent
  endFrame();
}

function _drawPositionGuide(oc, w, h, reason) {

  oc.fillStyle = 'rgba(15,23,42,0.3)';
  oc.fillRect(0, 0, w, h);

  const cx = w / 2, cy = h * 0.4;
  const rx = w * 0.2, ry = h * 0.3;
  oc.strokeStyle = 'rgba(15,118,110,0.7)';
  oc.lineWidth = 3;
  oc.setLineDash([8, 4]);
  oc.beginPath();
  oc.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  oc.stroke();
  oc.setLineDash([]);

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

  oc.textAlign = 'left';
}

// ═══════════════════════════════════════════════════
// Results Panel
// ═══════════════════════════════════════════════════
function _updateResultsPanel() {
  setTxt('rt-spv', (_metrics.spv || 0).toFixed(2));
  setTxt('rt-freq', (_metrics.frequency || 0).toFixed(1));
  setTxt('rt-direction', _metrics.direction);
  setTxt('rt-severity', _metrics.severity);
  setTxt('rt-beats', _metrics.beatCount);

  // Step 3: BPPV risk percentage from nystagmus algorithm
  setTxt('rt-risk', (_metrics.riskPercent || 0) + '%');
  const riskEl = document.getElementById('rt-risk');
  if (riskEl) {
    riskEl.className = 'risk-' + (_metrics.riskLevel || 'normal') + ' text-sm font-extrabold';
  }

  const sevEl = document.getElementById('rt-severity');
  if (sevEl) sevEl.className = 'severity-' + _metrics.severity + ' text-sm font-extrabold';

  setTxt('res-right-spv', _results.right.spv.toFixed(2));
  setTxt('res-right-freq', _results.right.freq.toFixed(1));
  setTxt('res-right-beats', _results.right.beats);

  setTxt('res-left-spv', _results.left.spv.toFixed(2));
  setTxt('res-left-freq', _results.left.freq.toFixed(1));
  setTxt('res-left-beats', _results.left.beats);

  const diagEl = document.getElementById('res-diagnosis');
  if (diagEl) {
    const labels = { testing: 'Sedang berjalan…', normal: 'Normal — BPPV Negatif', warning: 'Nystagmus Ringan', positive: 'BPPV Positif' };
    diagEl.textContent = labels[_diagnosis] || '';
    diagEl.className = 'result-diagnosis diag-' + _diagnosis;
  }

  const nystEl = document.getElementById('rt-nystagmus');
  if (nystEl) {
    // Use both legacy check and new algorithm
    const detected = _metrics.nystagmusDetected || _metrics.isNystagmus;
    nystEl.textContent = detected ? 'TERDETEKSI' : 'Tidak Terdeteksi';
    nystEl.className = 'result-value ' + (detected ? 'nyst-active text-sm' : 'nyst-none text-sm');
  }
}

function setTxt(id, v) {
  const el = document.getElementById(id);
  if (el) el.textContent = v;
}

/**
 * Update stimulus button UI to reflect active state.
 */
function _updateStimulusUI(activeType) {
  // Highlight active stimulus button
  document.querySelectorAll('[data-stimulus]').forEach(btn => {
    btn.classList.toggle('clay-btn--primary', btn.dataset.stimulus === activeType);
  });
  // Show/hide stop button
  const stopBtn = $('#stim-stop');
  if (stopBtn) stopBtn.style.display = activeType ? 'inline-flex' : 'none';
  // Update status text
  const statusEl = $('#stimulus-status');
  if (statusEl) {
    const labels = {
      optokinetic_spiral: 'OKN Spiral — Rotasi 30°/s',
      pendulum: 'Pendulum — Oscilasi 0.5 Hz',
      rotating_scene: 'Rotasi Scene — Veksi 20°/s',
      expanding_dots: 'Dots — Veksi Linear',
      checkerboard: 'Papan Catur — OKN + Veksi',
    };
    statusEl.textContent = activeType ? (labels[activeType] || 'Aktif') : 'Tidak Aktif';
  }
}

// ═══════════════════════════════════════════════════
// Final Results Display
// ═══════════════════════════════════════════════════
function _showFinalResults() {
  _updateResultsPanel();

  const rp = $('#results-panel');
  if (rp) {
    rp.classList.remove('hidden');
    rp.scrollIntoView({ behavior: 'smooth', block: 'center' });
    rp.style.border = '2px solid var(--tw-ring-color, #0f766e)';
    rp.style.boxShadow = '0 0 20px rgba(15,118,110,.15)';
  }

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

  $('#btn-export') && ($('#btn-export').disabled = false);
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
  const riskPercent = _metrics.riskPercent || 0;

  // Combine legacy SPV-based classification with nystagmus algorithm risk
  // The algorithm's risk score incorporates frequency, SPV, spectral power, and ZCR
  if (riskPercent >= 70 || (maxSpv > 3 && maxFreq > 0.3)) return 'positive';
  if (riskPercent >= 15 || maxSpv > 1) return 'warning';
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
    <p>NeuroScreen — Sistem Skrining Vertigo Real-time (MediaPipe + Cannon.js)</p>
    <p>${dateStr} • ${timeStr}</p>
  </div>
  <div class="diagnosis ${_diagnosis}">${diagLabels[_diagnosis] || 'Tidak Diketahui'}</div>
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
    <p>MediaPipe Face Mesh + Cannon.js Physics + DSP Pipeline</p>
    <p>Dokumen ini bukan pengganti diagnosis medis profesional.</p>
  </div>
</body>
</html>`;

  const printWindow = window.open('', '_blank');
  if (printWindow) {
    printWindow.document.write(html);
    printWindow.document.close();
    setTimeout(() => printWindow.print(), 500);
  }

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
