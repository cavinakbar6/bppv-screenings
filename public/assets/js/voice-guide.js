/**
 * voice-guide.js — Voice guidance for BPPV screening.
 *
 * Uses Web Speech API (SpeechSynthesis) with robust fallbacks.
 *
 * BUGS FIXED:
 *   - Chrome long-utterance bug: chunk text into ≤200 char segments
 *   - Forced Indonesian: detect actual available voice, fall back gracefully
 *   - No error recovery: retry failed utterances up to 2 times
 *   - Aggressive dedup: reduced window from 3s → 800ms
 *   - Voice loading race condition: queue speak() calls until voices loaded
 *   - Missing onboundary/onend error states
 */

// ─── Configuration ───
const CFG = {
  LANG: 'id-ID',           // Preferred language
  FALLBACK_LANGS: ['id', 'ms', 'en-US', 'en', 'en-GB'],  // Fallback chain
  RATE: 0.9,
  PITCH: 1.0,
  VOLUME: 0.8,
  QUEUE_MODE: 'interrupt',
  MAX_CHUNK_LEN: 200,      // Chrome bug workaround: chunk long text
  DEDUP_WINDOW_MS: 800,    // Reduced from 3000ms — was blocking legitimate repeats
  MAX_RETRIES: 2,
};

// ─── State ───
let _enabled = true;
let _speaking = false;
let _queue = [];
let _currentUtterance = null;
let _voice = null;
let _initialized = false;
let _lastSpoken = '';
let _lastSpokenTime = 0;
let _voicesLoaded = false;
let _pendingSpeak = [];    // Queue for calls made before voices load
let _retryCount = 0;

// ─── Protocol messages ───
const MESSAGES = {
  // Protocol steps
  preparation: 'Persiapan dimulai. Mohon duduk tegak dan pandang ke depan.',
  rightStart: 'Sekarang miringkan kepala ke kanan. Tahan posisi ini.',
  rightEnd: 'Posisi kanan selesai. Kembali duduk tegak.',
  leftStart: 'Sekarang miringkan kepala ke kiri. Tahan posisi ini.',
  leftEnd: 'Posisi kiri selesai. Kembali duduk tegak.',
  complete: 'Skrining selesai.',

  // Status
  faceDetected: 'Wajah terdeteksi.',
  faceLost: 'Wajah tidak terdeteksi. Mohon hadap kamera.',
  nystagmusDetected: 'Nystagmus terdeteksi.',
  noNystagmus: 'Tidak terdeteksi nystagmus.',

  // Results
  resultNormal: 'Hasil skrining normal. Tidak terdeteksi BPPV.',
  resultWarning: 'Terdeteksi nystagmus ringan. Diperlukan evaluasi lanjutan.',
  resultPositive: 'Terdeteksi nystagmus khas BPPV. Segera konsultasi ke dokter THT.',

  // Instructions
  lookForward: 'Pandang lurus ke depan.',
  stayStill: 'Tetap diam, jangan gerakkan kepala.',
  breathe: 'Tarik napas dalam dan rileks.',

  // Errors
  cameraError: 'Kamera tidak terdeteksi. Mohon izinkan akses kamera.',
  calibrating: 'Kalibrasi dimulai. Mohon pandang lurus ke kamera.',
  calibrationDone: 'Kalibrasi selesai.',
};

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/**
 * Initialize voice guide.
 */
export function init() {
  if (_initialized) return;

  if (!('speechSynthesis' in window)) {
    console.warn('[VoiceGuide] SpeechSynthesis not supported');
    _enabled = false;
    return;
  }

  // Load voices — may be sync or async depending on browser
  _loadVoice();

  if (speechSynthesis.onvoiceschanged !== undefined) {
    speechSynthesis.onvoiceschanged = () => {
      _loadVoice();
      // Flush any pending speak calls
      if (_voicesLoaded && _pendingSpeak.length > 0) {
        const pending = _pendingSpeak.splice(0);
        pending.forEach(p => speak(p.text, p.options));
      }
    };
  }

  // Chrome workaround: periodically resume the synth to prevent it from sleeping
  _startKeepAlive();

  _initialized = true;
}

/**
 * Enable or disable voice guide.
 */
export function setEnabled(enabled) {
  _enabled = enabled;
  if (!enabled) {
    speechSynthesis.cancel();
    _queue = [];
    _speaking = false;
    _pendingSpeak = [];
  }
}

/**
 * Check if voice is enabled.
 */
export function isEnabled() {
  return _enabled;
}

/**
 * Check if currently speaking.
 */
export function isSpeaking() {
  return _speaking;
}

/**
 * Speak a message.
 * @param {string} text — text to speak
 * @param {object} options — { rate, pitch, volume, priority }
 */
export function speak(text, options = {}) {
  if (!_enabled || !text) return;

  // If voices haven't loaded yet, queue for later
  if (!_voicesLoaded) {
    _pendingSpeak.push({ text, options });
    return;
  }

  // Deduplicate (don't repeat same message within DEDUP_WINDOW_MS)
  const now = Date.now();
  if (text === _lastSpoken && now - _lastSpokenTime < CFG.DEDUP_WINDOW_MS) return;
  _lastSpoken = text;
  _lastSpokenTime = now;

  const opts = {
    rate: options.rate || CFG.RATE,
    pitch: options.pitch || CFG.PITCH,
    volume: options.volume || CFG.VOLUME,
  };

  if (options.priority === 'high' || CFG.QUEUE_MODE === 'interrupt') {
    speechSynthesis.cancel();
    _queue = [];
    _retryCount = 0;
    _speakChunked(text, opts);
  } else {
    _queue.push({ text, opts });
    if (!_speaking) _processQueue();
  }
}

/**
 * Stop all speech.
 */
export function stop() {
  speechSynthesis.cancel();
  _queue = [];
  _speaking = false;
  _retryCount = 0;
}

/**
 * Speak protocol step.
 */
export function speakStep(stepName) {
  const msg = MESSAGES[stepName];
  if (msg) speak(msg, { priority: 'high' });
}

/**
 * Speak result.
 */
export function speakResult(diagnosis) {
  const msg = MESSAGES['result' + diagnosis.charAt(0).toUpperCase() + diagnosis.slice(1)];
  if (msg) speak(msg, { priority: 'high' });
}

/**
 * Speak status update.
 */
export function speakStatus(status) {
  const msg = MESSAGES[status];
  if (msg) speak(msg);
}

/**
 * Get all available messages (for UI display).
 */
export function getMessages() {
  return { ...MESSAGES };
}

// ═══════════════════════════════════════════════════
// Internal
// ═══════════════════════════════════════════════════

/**
 * Load the best available voice.
 * Tries: id-ID → id → ms → en-US → en → first available
 */
function _loadVoice() {
  const voices = speechSynthesis.getVoices();
  if (voices.length === 0) return; // Will retry on onvoiceschanged

  // Try each fallback language in order
  for (const lang of CFG.FALLBACK_LANGS) {
    const found = voices.find(v => v.lang === lang) ||
                  voices.find(v => v.lang.startsWith(lang + '-')) ||
                  voices.find(v => v.lang.startsWith(lang));
    if (found) {
      _voice = found;
      _voicesLoaded = true;
      console.log('[VoiceGuide] Using voice:', _voice.name, '(' + _voice.lang + ')');
      if (!_voice.lang.startsWith('id')) {
        console.warn('[VoiceGuide] Indonesian voice not available, using:', _voice.lang);
      }
      return;
    }
  }

  // Absolute fallback: first voice
  _voice = voices[0] || null;
  _voicesLoaded = true;
  if (_voice) {
    console.log('[VoiceGuide] Fallback voice:', _voice.name, '(' + _voice.lang + ')');
  }
}

/**
 * Chrome bug workaround: speech synthesis stops after ~15 seconds.
 * Chunk long text into smaller segments and speak them sequentially.
 */
function _speakChunked(text, opts) {
  const chunks = _chunkText(text);
  if (chunks.length === 1) {
    _speakNow(chunks[0], opts);
  } else {
    // Push all chunks to front of queue (in reverse so first is first)
    for (let i = chunks.length - 1; i >= 0; i--) {
      _queue.unshift({ text: chunks[i], opts, isChunk: true });
    }
    _processQueue();
  }
}

/**
 * Split text into chunks that Chrome can handle without cutting off.
 * Breaks at sentence boundaries when possible.
 */
function _chunkText(text) {
  if (text.length <= CFG.MAX_CHUNK_LEN) return [text];

  const chunks = [];
  let remaining = text;

  while (remaining.length > CFG.MAX_CHUNK_LEN) {
    // Try to break at sentence boundary
    let breakIdx = -1;
    const searchEnd = Math.min(remaining.length, CFG.MAX_CHUNK_LEN);

    // Look for sentence-ending punctuation
    for (let i = searchEnd - 1; i >= CFG.MAX_CHUNK_LEN * 0.4; i--) {
      if ('.!?,;:'.includes(remaining[i])) {
        breakIdx = i + 1;
        break;
      }
    }

    // Fallback: break at space
    if (breakIdx === -1) {
      breakIdx = remaining.lastIndexOf(' ', CFG.MAX_CHUNK_LEN);
      if (breakIdx === -1) breakIdx = CFG.MAX_CHUNK_LEN;
    }

    chunks.push(remaining.substring(0, breakIdx).trim());
    remaining = remaining.substring(breakIdx).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

function _speakNow(text, opts) {
  // Chrome workaround: resume synth before speaking
  if (speechSynthesis.paused) {
    speechSynthesis.resume();
  }

  const utterance = new SpeechSynthesisUtterance(text);

  // Only set lang to Indonesian if we actually have an Indonesian voice
  if (_voice && _voice.lang.startsWith('id')) {
    utterance.lang = CFG.LANG;
  } else if (_voice) {
    utterance.lang = _voice.lang;
  } else {
    utterance.lang = CFG.LANG;
  }

  utterance.rate = opts.rate;
  utterance.pitch = opts.pitch;
  utterance.volume = opts.volume;
  if (_voice) utterance.voice = _voice;

  utterance.onstart = () => { _speaking = true; };
  utterance.onend = () => {
    _speaking = false;
    _retryCount = 0;
    _processQueue();
  };
  utterance.onerror = (e) => {
    _speaking = false;
    // Don't retry on 'canceled' (user/interrupt) or 'interrupted'
    if (e.error === 'canceled' || e.error === 'interrupted') {
      _retryCount = 0;
      _processQueue();
      return;
    }
    // Retry on actual errors (network, synthesis-failed, etc.)
    if (_retryCount < CFG.MAX_RETRIES) {
      _retryCount++;
      console.warn('[VoiceGuide] Speech error, retrying (' + _retryCount + '/' + CFG.MAX_RETRIES + '):', e.error);
      setTimeout(() => _speakNow(text, opts), 200);
    } else {
      console.error('[VoiceGuide] Speech failed after retries:', e.error);
      _retryCount = 0;
      _processQueue();
    }
  };

  _currentUtterance = utterance;
  speechSynthesis.speak(utterance);
}

function _processQueue() {
  if (_queue.length === 0) return;
  const next = _queue.shift();
  _speakNow(next.text, next.opts);
}

/**
 * Chrome workaround: the synth can go to sleep if not used.
 * Periodically poke it with an empty utterance to keep it alive.
 */
function _startKeepAlive() {
  setInterval(() => {
    if (speechSynthesis.speaking || !_enabled) return;
    // Resume if paused (Chrome bug)
    if (speechSynthesis.paused) {
      speechSynthesis.resume();
    }
  }, 10000);
}
