/**
 * signal-processor.js — Digital Signal Processing pipeline for nystagmus analysis.
 *
 * Provides:
 *   - Low-pass filter (Butterworth 2nd order)
 *   - High-pass filter (remove DC drift)
 *   - Band-pass filter (isolate nystagmus frequency range 1-10 Hz)
 *   - Moving average filter
 *   - Exponential moving average (EMA)
 *   - Peak detection with prominence
 *   - SPV (Slow Phase Velocity) computation
 *   - FFT-based frequency analysis
 *   - Signal quality metrics (SNR, RMS)
 *   - Nystagmus beat classification (slow phase vs fast phase)
 */

// ─── Circular Buffer (efficient for real-time) ───
export class CircularBuffer {
  constructor(size) {
    this.size = size;
    this.buffer = new Float64Array(size);
    this.head = 0;
    this.count = 0;
  }

  push(val) {
    this.buffer[this.head] = val;
    this.head = (this.head + 1) % this.size;
    if (this.count < this.size) this.count++;
  }

  get(i) {
    if (i < 0 || i >= this.count) return 0;
    const idx = (this.head - this.count + i + this.size) % this.size;
    return this.buffer[idx];
  }

  latest() {
    return this.count > 0 ? this.buffer[(this.head - 1 + this.size) % this.size] : 0;
  }

  toArray() {
    const arr = new Array(this.count);
    for (let i = 0; i < this.count; i++) arr[i] = this.get(i);
    return arr;
  }

  clear() {
    this.head = 0;
    this.count = 0;
    this.buffer.fill(0);
  }
}

// ─── Butterworth 2nd Order Low-Pass Filter ───
export class LowPassFilter {
  constructor(cutoffFreq, sampleRate) {
    this.setParams(cutoffFreq, sampleRate);
    this.x1 = 0; this.x2 = 0;
    this.y1 = 0; this.y2 = 0;
  }

  setParams(cutoffFreq, sampleRate) {
    const nyq = sampleRate / 2;
    const freq = Math.min(cutoffFreq, nyq * 0.99);
    const omega = Math.tan(Math.PI * freq / nyq);
    const omega2 = omega * omega;
    const sqrt2 = Math.SQRT2;
    const norm = 1 + sqrt2 * omega + omega2;

    this.b0 = omega2 / norm;
    this.b1 = 2 * this.b0;
    this.b2 = this.b0;
    this.a1 = 2 * (omega2 - 1) / norm;
    this.a2 = (1 - sqrt2 * omega + omega2) / norm;
  }

  process(x) {
    if (!isFinite(x)) return this.y1; // guard against NaN/Infinity
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
            - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }

  reset() {
    this.x1 = 0; this.x2 = 0;
    this.y1 = 0; this.y2 = 0;
  }
}

// ─── Butterworth 2nd Order High-Pass Filter ───
export class HighPassFilter {
  constructor(cutoffFreq, sampleRate) {
    this.setParams(cutoffFreq, sampleRate);
    this.x1 = 0; this.x2 = 0;
    this.y1 = 0; this.y2 = 0;
  }

  setParams(cutoffFreq, sampleRate) {
    const nyq = sampleRate / 2;
    const freq = Math.min(cutoffFreq, nyq * 0.99);
    const omega = Math.tan(Math.PI * freq / nyq);
    const omega2 = omega * omega;
    const sqrt2 = Math.SQRT2;
    const norm = 1 + sqrt2 * omega + omega2;

    this.b0 = 1 / norm;
    this.b1 = -2 / norm;
    this.b2 = 1 / norm;
    this.a1 = 2 * (omega2 - 1) / norm;
    this.a2 = (1 - sqrt2 * omega + omega2) / norm;
  }

  process(x) {
    if (!isFinite(x)) return this.y1; // guard against NaN/Infinity
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
            - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }

  reset() {
    this.x1 = 0; this.x2 = 0;
    this.y1 = 0; this.y2 = 0;
  }
}

// ─── Moving Average Filter ───
export class MovingAverage {
  constructor(windowSize) {
    this.window = windowSize;
    this.buffer = new CircularBuffer(windowSize);
  }

  process(x) {
    this.buffer.push(x);
    let sum = 0;
    for (let i = 0; i < this.buffer.count; i++) sum += this.buffer.get(i);
    return sum / this.buffer.count;
  }

  reset() { this.buffer.clear(); }
}

// ─── Exponential Moving Average ───
export class EMA {
  constructor(alpha) {
    this.alpha = alpha; // 0 < alpha < 1, higher = more responsive
    this.value = 0;
    this.initialized = false;
  }

  process(x) {
    if (!isFinite(x)) return this.value; // guard against NaN/Infinity
    if (!this.initialized) {
      this.value = x;
      this.initialized = true;
      return x;
    }
    this.value = this.alpha * x + (1 - this.alpha) * this.value;
    return this.value;
  }

  reset() { this.value = 0; this.initialized = false; }
}

// ─── Signal Statistics ───
export class SignalStats {
  constructor(windowSize) {
    this.buffer = new CircularBuffer(windowSize);
  }

  push(val) {
    this.buffer.push(val);
  }

  mean() {
    if (this.buffer.count === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.buffer.count; i++) sum += this.buffer.get(i);
    return sum / this.buffer.count;
  }

  rms() {
    if (this.buffer.count === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.buffer.count; i++) {
      const v = this.buffer.get(i);
      sum += v * v;
    }
    return Math.sqrt(sum / this.buffer.count);
  }

  stdDev() {
    const m = this.mean();
    if (this.buffer.count === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.buffer.count; i++) {
      const d = this.buffer.get(i) - m;
      sum += d * d;
    }
    return Math.sqrt(sum / this.buffer.count);
  }

  peakToPeak() {
    if (this.buffer.count === 0) return 0;
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < this.buffer.count; i++) {
      const v = this.buffer.get(i);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return max - min;
  }

  snr() {
    const signal = this.rms();
    const noise = this.stdDev();
    if (noise === 0) return Infinity;
    return 20 * Math.log10(signal / noise);
  }

  clear() { this.buffer.clear(); }
}

// ─── Peak Detector ───
export class PeakDetector {
  constructor(options = {}) {
    this.minProminence = options.minProminence || 1.0;
    this.minDistance = options.minDistance || 5; // min samples between peaks
    this.lastPeakIdx = -Infinity;
    this.peaks = []; // { idx, value, prominence }
  }

  /**
   * Detect peaks in a signal array.
   * Returns array of { index, value, prominence }.
   */
  detect(signal) {
    this.peaks = [];
    if (signal.length < 3) return this.peaks;

    for (let i = 1; i < signal.length - 1; i++) {
      if (signal[i] > signal[i - 1] && signal[i] > signal[i + 1]) {
        // Local maximum found — compute prominence
        const prominence = this._computeProminence(signal, i);
        if (prominence >= this.minProminence && (i - this.lastPeakIdx) >= this.minDistance) {
          this.peaks.push({ index: i, value: signal[i], prominence });
          this.lastPeakIdx = i;
        }
      }
    }

    return this.peaks;
  }

  _computeProminence(signal, peakIdx) {
    const peakVal = signal[peakIdx];

    // Find minimum to the left
    let leftMin = peakVal;
    for (let i = peakIdx - 1; i >= 0; i--) {
      if (signal[i] < leftMin) leftMin = signal[i];
      if (signal[i] > peakVal) break; // higher peak found
    }

    // Find minimum to the right
    let rightMin = peakVal;
    for (let i = peakIdx + 1; i < signal.length; i++) {
      if (signal[i] < rightMin) rightMin = signal[i];
      if (signal[i] > peakVal) break;
    }

    return peakVal - Math.max(leftMin, rightMin);
  }

  reset() {
    this.lastPeakIdx = -Infinity;
    this.peaks = [];
  }
}

// ─── Nystagmus SPV Calculator ───
export class SPVCalculator {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate || 30;
    this.windowSeconds = options.windowSeconds || 2;
    this.windowSize = Math.round(this.sampleRate * this.windowSeconds);
    this.velocityBuffer = new CircularBuffer(this.windowSize);
    this.spv = 0;
    this.direction = 0; // -1 = left, 0 = none, 1 = right
  }

  /**
   * Push a velocity sample and compute SPV.
   * @param {number} velocity — horizontal eye velocity (pixels/frame or deg/s)
   * @returns {{ spv: number, direction: number }}
   */
  push(velocity) {
    // Guard against NaN/Infinity
    if (!isFinite(velocity)) velocity = 0;
    this.velocityBuffer.push(velocity);

    if (this.velocityBuffer.count < 5) {
      this.spv = 0;
      this.direction = 0;
      return { spv: 0, direction: 0 };
    }

    // Compute SPV as median of absolute velocities in window
    // (more robust than mean — unaffected by saccade outliers)
    const arr = this.velocityBuffer.toArray();
    const absArr = arr.map(v => Math.abs(v)).sort((a, b) => a - b);
    const median = absArr[Math.floor(absArr.length / 2)];

    // Direction from sign of mean
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;

    this.spv = isFinite(median) ? median : 0;
    this.direction = mean > 0.1 ? 1 : mean < -0.1 ? -1 : 0;

    return { spv: this.spv, direction: this.direction };
  }

  reset() {
    this.velocityBuffer.clear();
    this.spv = 0;
    this.direction = 0;
  }
}

// ─── Nystagmus Beat Classifier ───
export class BeatClassifier {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate || 30;
    this.velocityThreshold = options.velocityThreshold || 2.0; // px/frame
    this.slowPhaseMaxDuration = options.slowPhaseMaxDuration || 0.5; // seconds
    this.fastPhaseMaxDuration = options.fastPhaseMaxDuration || 0.2; // seconds

    this.beats = []; // { startTime, endTime, peakVelocity, direction, type }
    this.currentBeat = null;
    this.sampleIdx = 0;
  }

  /**
   * Process one velocity sample.
   * @param {number} velocity
   * @param {number} timestamp — in seconds
   * @returns {object|null} — completed beat or null
   */
  process(velocity, timestamp) {
    const absVel = Math.abs(velocity);
    const direction = velocity > 0 ? 'right' : 'left';

    if (absVel > this.velocityThreshold) {
      if (!this.currentBeat) {
        // Start new beat
        this.currentBeat = {
          startTime: timestamp,
          endTime: timestamp,
          peakVelocity: absVel,
          direction: direction,
          samples: [velocity],
        };
      } else {
        // Continue current beat
        this.currentBeat.endTime = timestamp;
        this.currentBeat.peakVelocity = Math.max(this.currentBeat.peakVelocity, absVel);
        this.currentBeat.samples.push(velocity);
      }
    } else {
      if (this.currentBeat) {
        // End of beat — classify it
        const duration = this.currentBeat.endTime - this.currentBeat.startTime;
        const beat = {
          ...this.currentBeat,
          duration: duration,
          type: duration < this.fastPhaseMaxDuration ? 'fast' : 'slow',
          meanVelocity: this.currentBeat.samples.reduce((s, v) => s + Math.abs(v), 0) / this.currentBeat.samples.length,
        };
        delete beat.samples;
        this.beats.push(beat);
        this.currentBeat = null;
        return beat;
      }
    }

    this.sampleIdx++;
    return null;
  }

  getBeats() { return this.beats; }

  getFrequency(windowSeconds) {
    if (this.beats.length < 2) return 0;
    const now = this.beats[this.beats.length - 1].endTime;
    const windowStart = now - windowSeconds;
    const recentBeats = this.beats.filter(b => b.endTime >= windowStart);
    return recentBeats.length / windowSeconds;
  }

  reset() {
    this.beats = [];
    this.currentBeat = null;
    this.sampleIdx = 0;
  }
}

// ─── Simple FFT (for frequency analysis) ───
export class SimpleFFT {
  /**
   * Compute magnitude spectrum of real signal.
   * @param {number[]} signal — time-domain signal
   * @param {number} sampleRate
   * @returns {{ frequencies: number[], magnitudes: number[] }}
   */
  static analyze(signal, sampleRate) {
    const N = signal.length;
    if (N < 2) return { frequencies: [], magnitudes: [] };

    // Use next power of 2
    const n = Math.pow(2, Math.ceil(Math.log2(N)));
    const real = new Float64Array(n);
    const imag = new Float64Array(n);
    for (let i = 0; i < N; i++) real[i] = signal[i];

    // Cooley-Tukey FFT
    SimpleFFT._fft(real, imag, n);

    // Magnitude spectrum (first half only — symmetric)
    const halfN = Math.floor(n / 2);
    const frequencies = new Array(halfN);
    const magnitudes = new Array(halfN);

    for (let i = 0; i < halfN; i++) {
      frequencies[i] = (i * sampleRate) / n;
      magnitudes[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]) / n;
    }

    return { frequencies, magnitudes };
  }

  /**
   * Find dominant frequency in signal.
   */
  static dominantFrequency(signal, sampleRate) {
    const { frequencies, magnitudes } = SimpleFFT.analyze(signal, sampleRate);
    if (magnitudes.length < 2) return 0;

    let maxMag = 0, maxIdx = 0;
    for (let i = 1; i < magnitudes.length; i++) { // skip DC
      if (magnitudes[i] > maxMag) {
        maxMag = magnitudes[i];
        maxIdx = i;
      }
    }

    return frequencies[maxIdx];
  }

  static _fft(real, imag, n) {
    // Bit-reversal permutation
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [real[i], real[j]] = [real[j], real[i]];
        [imag[i], imag[j]] = [imag[j], imag[i]];
      }
    }

    // Cooley-Tukey
    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const angle = -2 * Math.PI / len;
      const wReal = Math.cos(angle);
      const wImag = Math.sin(angle);

      for (let i = 0; i < n; i += len) {
        let curReal = 1, curImag = 0;
        for (let j = 0; j < halfLen; j++) {
          const tReal = curReal * real[i + j + halfLen] - curImag * imag[i + j + halfLen];
          const tImag = curReal * imag[i + j + halfLen] + curImag * real[i + j + halfLen];
          real[i + j + halfLen] = real[i + j] - tReal;
          imag[i + j + halfLen] = imag[i + j] - tImag;
          real[i + j] += tReal;
          imag[i + j] += tImag;
          const newCurReal = curReal * wReal - curImag * wImag;
          curImag = curReal * wImag + curImag * wReal;
          curReal = newCurReal;
        }
      }
    }
  }
}

// ─── Complete Signal Processing Pipeline ───
export class SignalPipeline {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;

    // Filters
    this.lowPass = new LowPassFilter(15, sampleRate);     // remove high-freq noise
    this.highPass = new HighPassFilter(0.5, sampleRate);  // remove DC drift
    this.notch50 = null; // could add 50Hz notch filter
    this.smooth = new EMA(0.3);                           // smoothing

    // Analysis
    this.stats = new SignalStats(sampleRate * 3);         // 3-second window
    this.spvCalc = new SPVCalculator({ sampleRate });
    this.beatClass = new BeatClassifier({ sampleRate });
    this.peakDet = new PeakDetector({ minProminence: 1.5, minDistance: Math.round(sampleRate * 0.1) });

    // Raw and processed buffers
    this.rawBuffer = new CircularBuffer(sampleRate * 10); // 10 seconds
    this.processedBuffer = new CircularBuffer(sampleRate * 10);
    this.velocityBuffer = new CircularBuffer(sampleRate * 10);

    // Output
    this.lastBeat = null;

    // Frequency computation throttle (FFT is expensive)
    this._freqFrameCount = 0;
    this._freqInterval = 6;      // recompute frequency every 6 frames (~5 Hz at 30fps)
    this._cachedFrequency = 0;
  }

  /**
   * Process one raw sample through the full pipeline.
   * @param {number} raw — raw eye position or velocity
   * @param {number} timestamp — in seconds
   * @returns {{ filtered, spv, direction, beat, frequency, quality }}
   */
  process(raw, timestamp) {
    this.rawBuffer.push(raw);

    // Filter: high-pass (remove DC) → low-pass (remove noise)
    let filtered = this.highPass.process(raw);
    filtered = this.lowPass.process(filtered);
    filtered = this.smooth.process(filtered);

    this.processedBuffer.push(filtered);
    this.stats.push(filtered);

    // SPV
    const spvResult = this.spvCalc.push(filtered);

    // Beat detection
    const beat = this.beatClass.process(filtered, timestamp);
    if (beat) this.lastBeat = beat;

    // Frequency (throttled — FFT is expensive, only recompute every N frames)
    this._freqFrameCount++;
    if (this._freqFrameCount >= this._freqInterval) {
      this._freqFrameCount = 0;
      const recentSignal = this.processedBuffer.toArray().slice(-this.sampleRate * 2);
      this._cachedFrequency = SimpleFFT.dominantFrequency(recentSignal, this.sampleRate);
    }

    // Quality
    const rms = this.stats.rms();
    const snr = this.stats.snr();

    return {
      filtered,
      spv: spvResult.spv,
      direction: spvResult.direction,
      beat,
      frequency: this._cachedFrequency,
      quality: { rms, snr, stdDev: this.stats.stdDev() },
    };
  }

  reset() {
    this.lowPass.reset();
    this.highPass.reset();
    this.smooth.reset();
    this.stats.clear();
    this.spvCalc.reset();
    this.beatClass.reset();
    this.peakDet.reset();
    this.rawBuffer.clear();
    this.processedBuffer.clear();
    this.velocityBuffer.clear();
    this.lastBeat = null;
    this._freqFrameCount = 0;
    this._cachedFrequency = 0;
  }
}
