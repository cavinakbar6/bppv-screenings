/**
 * nystagmus-detector.js — Zero-Dataset Nystagmus Detection Algorithm
 *
 * ──────────────────────────────────────────────────────────────────────
 *  THE MATHEMATICAL ALGORITHM
 * ──────────────────────────────────────────────────────────────────────
 *
 *  Input:  (x, y) pupil coordinates from MediaPipe Iris landmarks
 *          at ~30 FPS (one sample per video frame)
 *
 *  Step 1: VELOCITY EXTRACTION
 *          Compute dx/dt and dy/dt from consecutive pupil positions.
 *          Apply coordinate-to-degree conversion using face width as
 *          a reference distance proxy.
 *
 *  Step 2: SIGNAL CONDITIONING
 *          High-pass filter (0.5 Hz) — removes DC drift and slow
 *          head movements that are not nystagmus.
 *          Low-pass filter (15 Hz) — removes high-frequency noise
 *          from MediaPipe jitter and lighting fluctuations.
 *          EMA smoothing (α=0.3) — final temporal averaging.
 *
 *  Step 3: BANDPASS ISOLATION (2-5 Hz — clinical nystagmus range)
 *          A dedicated Butterworth bandpass filter isolates the
 *          nystagmus frequency band.  BPPV nystagmus typically
 *          oscillates at 2-5 Hz.  Energy outside this band is
 *          considered artifact (head tremor < 2 Hz, noise > 5 Hz).
 *
 *  Step 4: FFT FREQUENCY ANALYSIS
 *          Cooley-Tukey FFT on the last 2 seconds of bandpassed
 *          signal.  Extract:
 *            - Dominant frequency (Hz) — the peak of the spectrum
 *            - Spectral power in 2-5 Hz band — how much energy
 *              is concentrated in the nystagmus range
 *            - Spectral power ratio — band power / total power
 *
 *  Step 5: ZERO-CROSSING ANALYSIS
 *          Count sign changes in the bandpassed velocity signal.
 *          Each zero-crossing pair = one oscillation cycle.
 *          Compute zero-crossing rate (ZCR) in Hz.
 *          Nystagmus produces a ZCR of 4-10 crossings/sec
 *          (2-5 Hz × 2 crossings per cycle).
 *
 *  Step 6: SPV (Slow-Phase Velocity) COMPUTATION
 *          Median of absolute velocity in a sliding window.
 *          SPV > 2 °/s with frequency in 2-5 Hz = nystagmus.
 *
 *  Step 7: BPPV RISK SCORING
 *          Combine 4 independent signals into a 0-100% risk score:
 *
 *          riskScore = w1·freqScore + w2·spvScore + w3·powerScore + w4·zcrScore
 *
 *          Where:
 *            freqScore  — 1.0 if dominant freq is in [2,5] Hz, 0 otherwise
 *                         (gaussian falloff at edges)
 *            spvScore   — min(SPV / 5, 1.0)  (saturates at 5 °/s)
 *            powerScore — min(bandPower / threshold, 1.0)
 *            zcrScore   — 1.0 if ZCR is in [4,10] crossings/sec
 *
 *          Weights: w1=0.35, w2=0.30, w3=0.20, w4=0.15
 *
 *  Output:  { detected: boolean, riskPercent: number, frequency, spv, ... }
 *
 * ──────────────────────────────────────────────────────────────────────
 *  CLINICAL THRESHOLDS (BPPV)
 * ──────────────────────────────────────────────────────────────────────
 *
 *  Parameter        │ Normal    │ Mild      │ Moderate  │ Severe
 *  ─────────────────┼───────────┼───────────┼───────────┼──────────
 *  SPV (°/s)        │ < 2       │ 2 – 5     │ 5 – 10    │ > 10
 *  Frequency (Hz)   │ < 0.3     │ 0.3 – 1   │ 1 – 3     │ > 3
 *  Dominant freq    │ —         │ 2 – 5 Hz  │ 2 – 5 Hz  │ 2 – 5 Hz
 *  Risk score       │ 0 – 15%   │ 15 – 40%  │ 40 – 70%  │ 70 – 100%
 *
 * ──────────────────────────────────────────────────────────────────────
 */

import {
  CircularBuffer,
  LowPassFilter,
  HighPassFilter,
  EMA,
  PeakDetector,
  SPVCalculator,
  BeatClassifier,
  SimpleFFT,
} from './signal-processor.js';

// ─── Clinical Constants ───
const CLINICAL = {
  // Nystagmus frequency band (Hz)
  FREQ_BAND_LOW: 2.0,
  FREQ_BAND_HIGH: 5.0,

  // SPV thresholds (°/s)
  SPV_MILD: 2.0,
  SPV_MODERATE: 5.0,
  SPV_SEVERE: 10.0,

  // Zero-crossing rate thresholds (crossings/sec)
  // 2 Hz × 2 = 4, 5 Hz × 2 = 10
  ZCR_LOW: 4.0,
  ZCR_HIGH: 10.0,

  // Risk score thresholds (%)
  RISK_MILD: 15,
  RISK_MODERATE: 40,
  RISK_SEVERE: 70,
};

// ─── Algorithm Parameters ───
const PARAMS = {
  SAMPLE_RATE: 30,           // FPS
  WINDOW_SECONDS: 2.0,       // analysis window (seconds)
  MIN_SAMPLES: 30,           // minimum samples before analysis

  // Filter cutoffs (Hz)
  HIGH_PASS_CUTOFF: 0.5,     // remove DC drift
  LOW_PASS_CUTOFF: 15.0,     // remove noise
  SMOOTH_ALPHA: 0.3,         // EMA smoothing

  // Risk score weights
  W_FREQ: 0.35,              // frequency in band
  W_SPV: 0.30,               // slow-phase velocity
  W_POWER: 0.20,             // spectral power in band
  W_ZCR: 0.15,               // zero-crossing rate

  // Spectral power threshold (tuned empirically)
  POWER_THRESHOLD: 0.5,

  // Coordinate-to-degree conversion
  // Assumes webcam at ~60cm, face width ~15cm → ~14° visual angle
  // MediaPipe normalized coords [0,1] × face_pixels → degrees
  DEG_PER_PIXEL: 0.09,       // approximate °/pixel at 640×480
};

// ═══════════════════════════════════════════════════
// NystagmusDetector Class
// ═══════════════════════════════════════════════════

export class NystagmusDetector {
  constructor(sampleRate = PARAMS.SAMPLE_RATE) {
    this.sampleRate = sampleRate;
    this.windowSize = Math.round(sampleRate * PARAMS.WINDOW_SECONDS);

    // ── Signal conditioning filters ──
    this.highPass = new HighPassFilter(PARAMS.HIGH_PASS_CUTOFF, sampleRate);
    this.lowPass = new LowPassFilter(PARAMS.LOW_PASS_CUTOFF, sampleRate);
    this.smooth = new EMA(PARAMS.SMOOTH_ALPHA);

    // ── Analysis buffers ──
    this.rawVelocityBuffer = new CircularBuffer(sampleRate * 10);  // 10 sec
    this.filteredBuffer = new CircularBuffer(sampleRate * 10);
    this.bandpassedBuffer = new CircularBuffer(this.windowSize);   // 2 sec

    // ── SPV and beat analysis ──
    this.spvCalc = new SPVCalculator({ sampleRate, windowSeconds: 2 });
    this.beatClassifier = new BeatClassifier({ sampleRate });
    this.peakDetector = new PeakDetector({ minProminence: 1.0, minDistance: Math.round(sampleRate * 0.1) });

    // ── Previous pupil position for velocity computation ──
    this._prevPupilX = null;
    this._prevPupilY = null;
    this._prevTimestamp = null;

    // ── Zero-crossing state ──
    this._prevSign = 0;
    this._zeroCrossings = 0;
    this._zcrWindowStart = 0;

    // ── Cached results ──
    this._lastResult = null;
    this._frameCount = 0;

    // ── FFT throttle ──
    this._fftFrameCount = 0;
    this._fftInterval = 6;  // recompute FFT every 6 frames (~5 Hz at 30 FPS)
    this._cachedFreqResult = null;
  }

  /**
   * Process one frame of pupil (x, y) coordinates.
   *
   * This is the MAIN ENTRY POINT.  Call this every frame with the
   * raw MediaPipe iris center coordinates.
   *
   * @param {number} pupilX — pupil x coordinate (pixels or normalized)
   * @param {number} pupilY — pupil y coordinate (pixels or normalized)
   * @param {number} timestamp — performance.now() / 1000 (seconds)
   * @param {object} opts — { faceWidth, isBlinking, confidence }
   * @returns {NystagmusResult}
   */
  processPupil(pupilX, pupilY, timestamp, opts = {}) {
    this._frameCount++;
    const { faceWidth = 320, isBlinking = false, confidence = 1 } = opts;

    // ── Guard: skip during blinks ──
    if (isBlinking) {
      return this._lastResult || this._emptyResult();
    }

    // ── Guard: need previous position for velocity ──
    if (this._prevPupilX === null) {
      this._prevPupilX = pupilX;
      this._prevPupilY = pupilY;
      this._prevTimestamp = timestamp;
      return this._emptyResult();
    }

    // ══════════════════════════════════════════════
    // STEP 1: VELOCITY EXTRACTION
    // ══════════════════════════════════════════════
    const dt = Math.max(timestamp - this._prevTimestamp, 0.001);

    // Raw pixel velocity
    const dxPixels = pupilX - this._prevPupilX;
    const dyPixels = pupilY - this._prevPupilY;

    // Convert to degrees/second
    // Using face width as distance proxy: wider face = closer to camera
    const degPerPixel = PARAMS.DEG_PER_PIXEL * (320 / Math.max(faceWidth, 100));
    const rawVelH = (dxPixels / dt) * degPerPixel;  // °/s horizontal
    const rawVelV = (dyPixels / dt) * degPerPixel;  // °/s vertical

    this._prevPupilX = pupilX;
    this._prevPupilY = pupilY;
    this._prevTimestamp = timestamp;

    // Clamp to realistic range
    const clampedVelH = Math.max(-80, Math.min(80, rawVelH));
    const clampedVelV = Math.max(-80, Math.min(80, rawVelV));

    // Store raw velocity
    this.rawVelocityBuffer.push(clampedVelH);

    // ══════════════════════════════════════════════
    // STEP 2: SIGNAL CONDITIONING
    // ══════════════════════════════════════════════
    // High-pass → remove DC drift and slow head movements
    let filtered = this.highPass.process(clampedVelH);
    // Low-pass → remove high-frequency noise
    filtered = this.lowPass.process(filtered);
    // EMA → temporal smoothing
    filtered = this.smooth.process(filtered);

    // Guard NaN/Infinity
    if (!isFinite(filtered)) filtered = 0;

    this.filteredBuffer.push(filtered);

    // ══════════════════════════════════════════════
    // STEP 3: BANDPASS ISOLATION (2-5 Hz)
    // ══════════════════════════════════════════════
    // Apply bandpass by subtracting low-freq and high-freq energy
    // Using the already-filtered signal, we further isolate 2-5 Hz
    // by running a secondary bandpass via two cascaded filters
    const bandpassed = this._applyBandpass(filtered);
    this.bandpassedBuffer.push(bandpassed);

    // ══════════════════════════════════════════════
    // STEP 5: ZERO-CROSSING ANALYSIS
    // ══════════════════════════════════════════════
    this._updateZeroCrossing(bandpassed, timestamp);

    // ══════════════════════════════════════════════
    // STEP 6: SPV COMPUTATION
    // ══════════════════════════════════════════════
    const spvResult = this.spvCalc.push(filtered);

    // Beat classification
    const beat = this.beatClassifier.process(filtered, timestamp);

    // ══════════════════════════════════════════════
    // STEP 4: FFT FREQUENCY ANALYSIS (throttled)
    // ══════════════════════════════════════════════
    this._fftFrameCount++;
    if (this._fftFrameCount >= this._fftInterval || !this._cachedFreqResult) {
      this._fftFrameCount = 0;
      this._cachedFreqResult = this._analyzeFrequency();
    }

    const { dominantFreq, bandPower, totalPower, powerRatio } = this._cachedFreqResult;

    // ══════════════════════════════════════════════
    // STEP 7: BPPV RISK SCORING
    // ══════════════════════════════════════════════
    const risk = this._computeRisk(spvResult.spv, dominantFreq, bandPower, powerRatio);

    // Assemble result
    const result = {
      // ── Core detection ──
      detected: risk.score >= CLINICAL.RISK_MILD,
      riskPercent: risk.score,
      riskLevel: risk.level,

      // ── Signal metrics ──
      velocity: clampedVelH,
      filteredVelocity: filtered,
      spv: spvResult.spv,
      spvDirection: spvResult.direction,

      // ── Frequency analysis ──
      frequency: dominantFreq,
      bandPower: bandPower,
      totalPower: totalPower,
      powerRatio: powerRatio,

      // ── Zero-crossing ──
      zeroCrossingRate: this._getZCR(timestamp),

      // ── Beat analysis ──
      beatCount: this.beatClassifier.beats.length,
      lastBeat: beat,

      // ── Risk breakdown ──
      riskBreakdown: risk.breakdown,

      // ── Metadata ──
      confidence: confidence,
      timestamp: timestamp,
      frameCount: this._frameCount,
    };

    this._lastResult = result;
    return result;
  }

  /**
   * Get the last computed result without processing.
   * @returns {NystagmusResult|null}
   */
  getLastResult() {
    return this._lastResult;
  }

  /**
   * Get the filtered velocity buffer as an array (for Chart.js).
   * @returns {number[]}
   */
  getFilteredSignal() {
    return this.filteredBuffer.toArray();
  }

  /**
   * Get the bandpassed signal as an array (for Chart.js).
   * @returns {number[]}
   */
  getBandpassedSignal() {
    return this.bandpassedBuffer.toArray();
  }

  /**
   * Get FFT spectrum data (for Chart.js frequency visualization).
   * @returns {{ frequencies: number[], magnitudes: number[] }}
   */
  getSpectrum() {
    const signal = this.bandpassedBuffer.toArray();
    if (signal.length < 10) return { frequencies: [], magnitudes: [] };
    return SimpleFFT.analyze(signal, this.sampleRate);
  }

  /**
   * Reset all state.
   */
  reset() {
    this.highPass.reset();
    this.lowPass.reset();
    this.smooth.reset();
    this.rawVelocityBuffer.clear();
    this.filteredBuffer.clear();
    this.bandpassedBuffer.clear();
    this.spvCalc.reset();
    this.beatClassifier.reset();
    this.peakDetector.reset();
    this._prevPupilX = null;
    this._prevPupilY = null;
    this._prevTimestamp = null;
    this._prevSign = 0;
    this._zeroCrossings = 0;
    this._zcrWindowStart = 0;
    this._lastResult = null;
    this._frameCount = 0;
    this._fftFrameCount = 0;
    this._cachedFreqResult = null;
  }

  // ═══════════════════════════════════════════════════
  // Internal: Bandpass Filter (2-5 Hz)
  // ═══════════════════════════════════════════════════

  /**
   * Apply a bandpass filter to isolate 2-5 Hz.
   * Uses the difference of two low-pass filters as a bandpass:
   *   bandpass(x) = lowpass(x, 5Hz) - lowpass(x, 2Hz)
   *
   * This is simpler than a full Butterworth bandpass and
   * sufficient for nystagmus detection.
   */
  _applyBandpass(sample) {
    // Lazy-init bandpass filters
    if (!this._bpLow) {
      this._bpLow = new LowPassFilter(CLINICAL.FREQ_BAND_HIGH, this.sampleRate);  // pass below 5 Hz
      this._bpHigh = new LowPassFilter(CLINICAL.FREQ_BAND_LOW, this.sampleRate);  // pass below 2 Hz
    }

    const lowPassed = this._bpLow.process(sample);   // everything below 5 Hz
    const highPassed = this._bpHigh.process(sample);  // everything below 2 Hz
    const bandpassed = lowPassed - highPassed;         // 2-5 Hz only

    return isFinite(bandpassed) ? bandpassed : 0;
  }

  // ═══════════════════════════════════════════════════
  // Internal: FFT Frequency Analysis
  // ═══════════════════════════════════════════════════

  /**
   * Analyze the frequency content of the bandpassed signal.
   * Returns dominant frequency, band power, and power ratio.
   */
  _analyzeFrequency() {
    const signal = this.bandpassedBuffer.toArray();
    if (signal.length < this.sampleRate) {
      return { dominantFreq: 0, bandPower: 0, totalPower: 0, powerRatio: 0 };
    }

    // Use the last WINDOW_SECONDS of data
    const recent = signal.slice(-this.windowSize);

    // FFT analysis
    const { frequencies, magnitudes } = SimpleFFT.analyze(recent, this.sampleRate);
    if (magnitudes.length < 2) {
      return { dominantFreq: 0, bandPower: 0, totalPower: 0, powerRatio: 0 };
    }

    // Find dominant frequency (skip DC bin)
    let maxMag = 0, maxIdx = 0;
    for (let i = 1; i < magnitudes.length; i++) {
      if (magnitudes[i] > maxMag) {
        maxMag = magnitudes[i];
        maxIdx = i;
      }
    }
    const dominantFreq = frequencies[maxIdx];

    // Compute power in nystagmus band (2-5 Hz)
    let bandPower = 0;
    let totalPower = 0;
    for (let i = 1; i < magnitudes.length; i++) {
      const power = magnitudes[i] * magnitudes[i];  // power = magnitude²
      totalPower += power;
      if (frequencies[i] >= CLINICAL.FREQ_BAND_LOW && frequencies[i] <= CLINICAL.FREQ_BAND_HIGH) {
        bandPower += power;
      }
    }

    const powerRatio = totalPower > 0 ? bandPower / totalPower : 0;

    return { dominantFreq, bandPower, totalPower, powerRatio };
  }

  // ═══════════════════════════════════════════════════
  // Internal: Zero-Crossing Rate
  // ═══════════════════════════════════════════════════

  /**
   * Track zero-crossings in the bandpassed signal.
   * A zero-crossing occurs when the signal changes sign.
   * Nystagmus at 2-5 Hz produces 4-10 crossings/sec.
   */
  _updateZeroCrossing(sample, timestamp) {
    const sign = sample > 0 ? 1 : sample < 0 ? -1 : 0;

    if (this._prevSign !== 0 && sign !== 0 && sign !== this._prevSign) {
      this._zeroCrossings++;
    }
    this._prevSign = sign;

    // Reset counter every WINDOW_SECONDS
    if (timestamp - this._zcrWindowStart >= PARAMS.WINDOW_SECONDS) {
      this._zcrWindowStart = timestamp;
      this._zeroCrossings = 0;
    }
  }

  /**
   * Get current zero-crossing rate (crossings per second).
   */
  _getZCR(timestamp) {
    const elapsed = Math.max(timestamp - this._zcrWindowStart, 0.001);
    return this._zeroCrossings / elapsed;
  }

  // ═══════════════════════════════════════════════════
  // Internal: BPPV Risk Scoring
  // ═══════════════════════════════════════════════════

  /**
   * Compute BPPV risk score (0-100%).
   *
   * Combines 4 independent signals:
   *   1. Frequency score — is the dominant frequency in the 2-5 Hz band?
   *   2. SPV score — how fast are the slow-phase eye movements?
   *   3. Power score — how much spectral energy is in the nystagmus band?
   *   4. ZCR score — is the zero-crossing rate consistent with nystagmus?
   *
   * @param {number} spv — slow-phase velocity (°/s)
   * @param {number} dominantFreq — dominant frequency from FFT (Hz)
   * @param {number} bandPower — spectral power in 2-5 Hz band
   * @param {number} powerRatio — bandPower / totalPower
   * @returns {{ score: number, level: string, breakdown: object }}
   */
  _computeRisk(spv, dominantFreq, bandPower, powerRatio) {
    // ── 1. Frequency Score ──
    // Gaussian centered at 3.5 Hz (midpoint of 2-5 Hz band)
    // σ = 1.5 → at 2 Hz and 5 Hz, score ≈ 0.5
    let freqScore = 0;
    if (dominantFreq >= CLINICAL.FREQ_BAND_LOW && dominantFreq <= CLINICAL.FREQ_BAND_HIGH) {
      const center = (CLINICAL.FREQ_BAND_LOW + CLINICAL.FREQ_BAND_HIGH) / 2; // 3.5
      const sigma = 1.5;
      const dist = dominantFreq - center;
      freqScore = Math.exp(-(dist * dist) / (2 * sigma * sigma));
    }

    // ── 2. SPV Score ──
    // Linear ramp: 0 at 0 °/s, 1.0 at 5 °/s
    const spvScore = Math.min(Math.abs(spv) / CLINICAL.SPV_MODERATE, 1.0);

    // ── 3. Power Score ──
    // Normalized against threshold
    const powerScore = Math.min(bandPower / PARAMS.POWER_THRESHOLD, 1.0);

    // ── 4. Zero-Crossing Rate Score ──
    // 1.0 if ZCR is in [4, 10] crossings/sec, gaussian falloff outside
    const zcr = this._getZCR(this._prevTimestamp || 0);
    let zcrScore = 0;
    if (zcr >= CLINICAL.ZCR_LOW && zcr <= CLINICAL.ZCR_HIGH) {
      zcrScore = 1.0;
    } else if (zcr > 0) {
      // Gaussian falloff
      const center = (CLINICAL.ZCR_LOW + CLINICAL.ZCR_HIGH) / 2; // 7
      const sigma = 4;
      const dist = zcr - center;
      zcrScore = Math.max(0, Math.exp(-(dist * dist) / (2 * sigma * sigma)));
    }

    // ── Weighted combination ──
    const score = Math.round(
      (PARAMS.W_FREQ * freqScore +
       PARAMS.W_SPV * spvScore +
       PARAMS.W_POWER * powerScore +
       PARAMS.W_ZCR * zcrScore) * 100
    );

    // ── Classification ──
    let level;
    if (score >= CLINICAL.RISK_SEVERE) level = 'severe';
    else if (score >= CLINICAL.RISK_MODERATE) level = 'moderate';
    else if (score >= CLINICAL.RISK_MILD) level = 'mild';
    else level = 'normal';

    return {
      score: Math.max(0, Math.min(100, score)),
      level,
      breakdown: {
        freqScore: Math.round(freqScore * 100),
        spvScore: Math.round(spvScore * 100),
        powerScore: Math.round(powerScore * 100),
        zcrScore: Math.round(zcrScore * 100),
      },
    };
  }

  // ═══════════════════════════════════════════════════
  // Internal: Helpers
  // ═══════════════════════════════════════════════════

  _emptyResult() {
    return {
      detected: false,
      riskPercent: 0,
      riskLevel: 'normal',
      velocity: 0,
      filteredVelocity: 0,
      spv: 0,
      spvDirection: 0,
      frequency: 0,
      bandPower: 0,
      totalPower: 0,
      powerRatio: 0,
      zeroCrossingRate: 0,
      beatCount: 0,
      lastBeat: null,
      riskBreakdown: { freqScore: 0, spvScore: 0, powerScore: 0, zcrScore: 0 },
      confidence: 0,
      timestamp: 0,
      frameCount: 0,
    };
  }
}
