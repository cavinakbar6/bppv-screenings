<p align="center">
  <img src="https://img.shields.io/badge/Platform-Web-brightgreen?style=for-the-badge" />
  <img src="https://img.shields.io/badge/CV-MediaPipe-blue?style=for-the-badge&logo=google" />
  <img src="https://img.shields.io/badge/Physics-Cannon.js-orange?style=for-the-badge" />
  <img src="https://img.shields.io/badge/Charts-Chart.js-red?style=for-the-badge&logo=chart.js" />
  <img src="https://img.shields.io/badge/3D-Three.js-black?style=for-the-badge&logo=three.js" />
  <img src="https://img.shields.io/badge/DSP-Custom_JS-purple?style=for-the-badge" />
  <img src="https://img.shields.io/badge/Language-JavaScript-yellow?style=for-the-badge&logo=javascript" />
</p>

<h1 align="center">NeuroScreen</h1>
<p align="center">
  <strong>Implementasi Lingkungan Virtual Berbasis Physics Engine pada WebAssembly<br/>untuk Skrining Vertigo (BPPV) Melalui Analisis Nystagmus Terakselerasi Webcam</strong><br/>
  <sub>MediaPipe Face Mesh + Iris · Cannon.js Physics · Zero-Dataset Nystagmus Algorithm · Visual Stimulus Engine · Dix-Hallpike Protocol</sub>
</p>

<p align="center">
  <a href="#overview">Overview</a> •
  <a href="#features">Features</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#quickstart">Quick Start</a> •
  <a href="#the-algorithm">The Algorithm</a> •
  <a href="#visual-stimulus">Visual Stimulus</a> •
  <a href="#tech-stack">Tech Stack</a> •
  <a href="#file-structure">File Structure</a> •
  <a href="#clinical-context">Clinical Context</a>
</p>

---

## Overview

**NeuroScreen** is a browser-based medical screening tool for **BPPV (Benign Paroxysmal Positional Vertigo)** — the most common cause of vertigo. It uses **MediaPipe Face Mesh** with 478 facial landmarks and **iris tracking** for sub-pixel pupil detection, combined with a **Cannon.js physics engine** that simulates the vestibular system (otolith + 3 semicircular canals) in a virtual 3D environment.

A **zero-dataset nystagmus detection algorithm** processes raw pupil coordinates through a complete DSP pipeline — velocity extraction → signal conditioning → bandpass filtering (2-5 Hz) → FFT analysis → zero-crossing rate → BPPV risk scoring (0-100%).

A **physics-driven visual stimulus engine** creates optokinetic spirals, swinging pendulums, rotating scenes, expanding dot fields, and checkerboard patterns to provoke vestibular responses for diagnostic purposes.

> **No hardware required. No downloads. Just a browser and a webcam.**
> **100% client-side — patient data never leaves the browser.**

---

## Features

| Category | Feature |
|---|---|
| **Computer Vision** | MediaPipe Face Mesh (478 landmarks) + Iris tracking (sub-pixel pupil detection) |
| **Canvas Bridge** | Dual-canvas overlay system — transparent MediaPipe canvas over webcam, synchronized with WebGL |
| **Nystagmus Algorithm** | Zero-dataset DSP: velocity extraction → HP/LP filter → bandpass (2-5 Hz) → FFT → ZCR → risk score (0-100%) |
| **Physics Engine** | Cannon.js vestibular simulation — otolith mass-spring-damper + 3 semicircular canal fluid dynamics |
| **Visual Stimulus** | 5 stimulus types: OKN Spiral, Pendulum, Rotating Scene, Expanding Dots, Checkerboard |
| **3D Visualization** | Three.js interactive 3D inner-ear model with real-time physics-driven animation |
| **Signal Processing** | Butterworth LP/HP filters, EMA smoothing, SPV computation, Cooley-Tukey FFT frequency analysis |
| **Charts** | Chart.js real-time visualizations — eye velocity, frequency spectrum, SPV history |
| **Protocol** | Automated 5-step Dix-Hallpike protocol with voice guidance in Indonesian |
| **Voice Guide** | Indonesian voice guidance via Web Speech API with Chrome bug workarounds |
| **Oscilloscopes** | 4-channel real-time oscilloscopes (Lateral, Anterior, Posterior, SPV) |
| **Results** | Live results panel with SPV, frequency, direction, severity, BPPV risk %, and classification |
| **Export** | Printable HTML report with clinical interpretation |
| **Privacy** | 100% client-side — zero server dependencies for data processing |

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────────┐
│                           Browser (Client)                                │
│                                                                          │
│  ┌──────────┐   ┌─────────────────────┐   ┌──────────────────────────┐  │
│  │  Webcam   │──▶│ MediaPipe Face Mesh │──▶│   Eye Tracker            │  │
│  │  getUser  │   │ (478 landmarks)     │   │   (pupil velocity)       │  │
│  │  Media    │   │ + Iris Tracking     │   │   + blink detection      │  │
│  └──────────┘   └─────────────────────┘   └──────────┬───────────────┘  │
│                                                       │                  │
│                  ┌────────────────────┐               ▼                  │
│                  │   Canvas Bridge    │   ┌──────────────────────────┐  │
│                  │  (transparent      │   │   Nystagmus Detector     │  │
│                  │   overlay z=1)     │   │   (Zero-Dataset Algo)    │  │
│                  └────────────────────┘   │                           │  │
│                                           │  Pupil(x,y) → Velocity   │  │
│                                           │  → HP(0.5Hz) → LP(15Hz)  │  │
│                                           │  → Bandpass(2-5Hz)        │  │
│                                           │  → FFT → ZCR → Risk %    │  │
│                                           └──────────┬───────────────┘  │
│                                                       │                  │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │              Signal Processing Pipeline (DSP)                      │  │
│  │  ┌──────────┐  ┌──────────┐  ┌─────────┐  ┌──────┐  ┌────────┐  │  │
│  │  │High-Pass  │─▶│Low-Pass  │─▶│  EMA    │─▶│ SPV  │─▶│  FFT   │  │  │
│  │  │0.5 Hz     │  │15 Hz     │  │α = 0.3  │  │Median│  │Cooley- │  │  │
│  │  └──────────┘  └──────────┘  └─────────┘  └──────┘  │Tukey   │  │  │
│  │                    │                     │           └────────┘  │  │
│  │                    ▼                     ▼                       │  │
│  │              Beat Detector        Chart.js Visualizations        │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│                              │                                          │
│  ┌──────────────┐            ▼       ┌───────────────────┐             │
│  │  Cannon.js    │     ┌──────────┐  │  Oscilloscopes    │             │
│  │  Physics      │────▶│Three.js  │  │  (4-channel)      │             │
│  │  Engine       │     │3D Scene  │  │                   │             │
│  │  (Vestibular) │     └──────────┘  └───────────────────┘             │
│  └──────────────┘            ▲                                          │
│                              │                                          │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │              Visual Stimulus Engine                                │  │
│  │  ┌─────────┐ ┌──────────┐ ┌──────────┐ ┌──────┐ ┌─────────────┐ │  │
│  │  │OKN      │ │Pendulum  │ │Rotating  │ │Dots  │ │Checkerboard │ │  │
│  │  │Spiral   │ │damped    │ │Scene     │ │optic │ │OKN+vection  │ │  │
│  │  │30°/s    │ │harmonic  │ │20°/s     │ │flow  │ │25°/s        │ │  │
│  │  └─────────┘ └──────────┘ └──────────┘ └──────┘ └─────────────┘ │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│                              │                                          │
│                              ▼                                          │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │              Dix-Hallpike Protocol FSM                             │  │
│  │  Prep → Right → Sit → Left → Results → Diagnosis                  │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│                              │                                          │
│                              ▼                                          │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────┐            │
│  │  Results      │  │  Voice Guide │  │  Export Report    │            │
│  │  Panel + Risk%│  │  (Indonesian)│  │  (HTML/Print)     │            │
│  └──────────────┘  └──────────────┘  └───────────────────┘            │
└──────────────────────────────────────────────────────────────────────────┘
```

---

## Quick Start

### Prerequisites

- **Node.js** 14+ (for the static file server)
- A modern browser (Chrome 90+, Edge 90+, Firefox 100+)
- A webcam

### Run

```bash
# Navigate to project
cd KMIPN

# Start the server
node server.js

# Open in browser
# → http://localhost:3000
```

That's it. No `npm install`, no build step, no configuration. All dependencies load from CDN.

### First Launch

1. Browser will ask for camera permission — **allow it**
2. Tutorial overlay appears — follow the 5-step guide
3. MediaPipe downloads its model (~4 MB) on first load
4. Position your face in the webcam oval
5. Click "Mulai Skrining" to start the Dix-Hallpike protocol

---

## The Algorithm

### Zero-Dataset Nystagmus Detection

This is the core mathematical algorithm. It processes raw pupil (x, y) coordinates from MediaPipe Iris landmarks at 30 FPS and determines if BPPV-associated nystagmus is present.

```
Pupil(x, y) from MediaPipe Iris
         │
         ▼
┌─────────────────────────────────────────────────────┐
│  STEP 1: VELOCITY EXTRACTION                        │
│                                                     │
│  dx = pupilX[t] - pupilX[t-1]                       │
│  dt = timestamp[t] - timestamp[t-1]                 │
│  velH = (dx / dt) × degPerPixel                     │
│                                                     │
│  degPerPixel = 0.09° × (320 / faceWidth)            │
│  ≈ 0.09° at 60cm distance, 640×480 webcam           │
└───────────────────────┬─────────────────────────────┘
                        ▼
┌─────────────────────────────────────────────────────┐
│  STEP 2: SIGNAL CONDITIONING                        │
│                                                     │
│  HighPass(0.5 Hz) → removes DC drift + head sway    │
│  LowPass(15 Hz)   → removes MediaPipe jitter        │
│  EMA(α = 0.3)     → temporal smoothing              │
└───────────────────────┬─────────────────────────────┘
                        ▼
┌─────────────────────────────────────────────────────┐
│  STEP 3: BANDPASS ISOLATION (2–5 Hz)                │
│                                                     │
│  bandpass(x) = lowpass(x, 5Hz) − lowpass(x, 2Hz)   │
│                                                     │
│  BPPV nystagmus oscillates at 2–5 Hz.               │
│  Head tremor (<2 Hz) and noise (>5 Hz) rejected.    │
└───────────────────────┬─────────────────────────────┘
                        ▼
┌─────────────────────────────────────────────────────┐
│  STEP 4: FFT FREQUENCY ANALYSIS                     │
│                                                     │
│  Cooley-Tukey FFT on last 2 seconds (60 samples)    │
│  Extract:                                           │
│    dominantFreq — peak of magnitude spectrum         │
│    bandPower    — Σ|X[k]|² for 2–5 Hz bins          │
│    powerRatio   — bandPower / totalPower            │
└───────────────────────┬─────────────────────────────┘
                        ▼
┌─────────────────────────────────────────────────────┐
│  STEP 5: ZERO-CROSSING ANALYSIS                     │
│                                                     │
│  Count sign changes in bandpassed signal.           │
│  2 Hz nystagmus → 4 crossings/sec                   │
│  5 Hz nystagmus → 10 crossings/sec                  │
│  Normal eye     → 0–2 crossings/sec                 │
└───────────────────────┬─────────────────────────────┘
                        ▼
┌─────────────────────────────────────────────────────┐
│  STEP 6: SPV (Slow-Phase Velocity)                  │
│                                                     │
│  Median of |velocity| in 2-second window.           │
│  More robust than mean — saccade outliers           │
│  (fast phases) don't distort the result.            │
│  SPV > 2 °/s = clinically significant               │
└───────────────────────┬─────────────────────────────┘
                        ▼
┌─────────────────────────────────────────────────────┐
│  STEP 7: BPPV RISK SCORING (0–100%)                 │
│                                                     │
│  risk = w1·freqScore   (0.35)  ← freq in 2–5 Hz    │
│       + w2·spvScore    (0.30)  ← slow-phase vel     │
│       + w3·powerScore  (0.20)  ← spectral power     │
│       + w4·zcrScore    (0.15)  ← zero-cross rate    │
│                                                     │
│  Classification:                                    │
│    0–15%   → Normal                                 │
│    15–40%  → Mild nystagmus                         │
│    40–70%  → Moderate (BPPV likely)                 │
│    70–100% → Severe (BPPV positive)                 │
└─────────────────────────────────────────────────────┘
```

### Risk Score Weights

| Signal | Weight | Score Function |
|---|---|---|
| Frequency in band | 0.35 | Gaussian centered at 3.5 Hz, σ = 1.5 |
| SPV | 0.30 | Linear ramp: min(SPV / 5, 1.0) |
| Spectral power | 0.20 | Normalized: min(bandPower / 0.5, 1.0) |
| Zero-crossing rate | 0.15 | 1.0 if ZCR ∈ [4, 10], Gaussian falloff outside |

---

## Visual Stimulus

### Vestibular Provocation Engine

The visual stimulus system creates moving patterns that provoke vestibular responses for diagnostic purposes. Each stimulus type targets a specific mechanism:

| # | Stimulus | Physics Model | Vestibular Mechanism |
|---|----------|--------------|---------------------|
| 1 | **OKN Spiral** | Constant angular velocity (30°/s) | Optokinetic nystagmus — eyes follow rotating pattern |
| 2 | **Pendulum** | Damped harmonic oscillator: `θ'' = -(g/L)sin(θ) - c·θ'` | Smooth pursuit challenge — asymmetric gain in BPPV |
| 3 | **Rotating Scene** | Cylinder with vertical stripes, ω = 20°/s | Circular vection — visual-vestibular conflict |
| 4 | **Expanding Dots** | Radial optic flow: `v(r) = k·r̂`, 200 pooled dots | Linear vection — illusion of forward motion |
| 5 | **Checkerboard** | High-contrast tiled plane, ω = 25°/s | OKN + vection (combined, strongest stimulus) |

### Pendulum Physics

```
θ'' = -(g/L)·sin(θ) - c·θ'

where:
  θ  = angle from vertical (radians)
  g  = 9.81 m/s² (gravity)
  L  = 2.5 m (rod length)
  c  = 0.02 (damping)
  f₀ = (1/2π)√(g/L) ≈ 0.315 Hz (natural frequency)

Solved with semi-implicit (symplectic) Euler integration.
Conserves energy better than explicit Euler — prevents
artificial energy gain over long simulation runs.
```

### Memory & Performance

- All geometries/materials created **once** and reused (object pooling)
- Dot field uses pre-allocated `Float32Array` — zero per-frame allocation
- `dispose()` called on every Three.js resource before replacement
- No closures inside animation loop (prevents GC pressure)
- Frame budget: stimulus update < 2 ms

---

## Canvas Bridge

### How MediaPipe and WebGL Coexist

```
┌─────────────────────────────────────────┐
│  .webcam-wrapper (position: relative)   │
│  ┌─────────────────────────────────────┐│
│  │  <video>           z-index: 0       ││ ← raw webcam feed
│  │  ┌─────────────────────────────────┐││
│  │  │  <canvas>       z-index: 1      │││ ← transparent 2D overlay
│  │  │  pointer-events: none           │││   (MediaPipe landmarks)
│  │  │  ┌─────────────────────────────┐│││
│  │  │  │  .webcam-status  z-index: 2 ││││ ← floating UI pills
│  │  │  └─────────────────────────────┘│││
│  │  └─────────────────────────────────┘││
│  └─────────────────────────────────────┘│
└─────────────────────────────────────────┘

┌─────────────────────────────────────────┐
│  .scene-container (Three.js WebGL)      │
│  ┌─────────────────────────────────────┐│
│  │  Three.js <canvas>  (own context)   ││ ← independent WebGL canvas
│  └─────────────────────────────────────┘│
└─────────────────────────────────────────┘
```

**Single `requestAnimationFrame` loop** drives all subsystems:

| Frame Phase | Timing | Cost |
|---|---|---|
| MediaPipe detection | Every 2nd frame | ~6 ms (GPU) |
| Overlay drawing | Every frame | ~1 ms |
| Physics + 3D update | Every frame | ~2 ms |
| Oscilloscopes | Every 2nd frame | ~0.5 ms |
| Charts | Every 4th frame | ~0.3 ms |
| **Total** | | **~10 ms** (under 16.6 ms budget) |

---

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| **Computer Vision** | MediaPipe Face Mesh + Iris (@mediapipe/tasks-vision) | 478 face landmarks + sub-pixel iris tracking via WebAssembly |
| **Canvas Bridge** | Custom JS (Canvas 2D) | Transparent overlay coordination, HiDPI sync, frame timing |
| **Nystagmus Algorithm** | Custom DSP (Butterworth, FFT, ZCR) | Zero-dataset BPPV detection with risk scoring |
| **Physics** | Cannon.js (cannon-es) | Rigid body physics — vestibular system simulation |
| **Visual Stimulus** | Three.js + Custom physics | OKN spiral, pendulum, vection stimuli for vestibular provocation |
| **3D Rendering** | Three.js (CDN) | Interactive 3D inner-ear visualization |
| **Charts** | Chart.js | Real-time nystagmus frequency/velocity/SPV visualizations |
| **Voice** | Web Speech API | Indonesian voice guidance with Chrome workarounds |
| **UI** | TailwindCSS + Custom CSS | Professional medical-themed responsive design |
| **Server** | Node.js `http` module | Static file serving |

---

## File Structure

```
├── server.js                                  # Static file server (Node.js, port 3000)
├── README.md                                  # This file
├── .gitignore
└── public/
    ├── index.html                             # Main application (TailwindCSS + Chart.js)
    ├── build-wasm.js                          # WASM build script (vestibular physics)
    ├── nystagmus.wat                          # WebAssembly text format source
    └── assets/
        ├── css/
        │   └── styles.css                     # Custom CSS (supplements Tailwind)
        └── js/
            ├── app.js                         # Main controller & protocol FSM
            │
            ├── cv/                            # ── Computer Vision Pipeline ──
            │   ├── mediapipe-detector.js      # MediaPipe Face Mesh + Iris integration
            │   ├── eye-tracker.js             # Pupil velocity extraction + blink handling
            │   └── canvas-bridge.js           # Dual-canvas overlay coordination
            │
            ├── physics/                       # ── Physics Engine ──
            │   ├── vestibular-physics.js      # Cannon.js vestibular simulation
            │   ├── scene-3d.js                # Three.js 3D inner-ear renderer
            │   └── visual-stimulus.js         # Vestibular provocation stimuli
            │
            ├── dsp/                           # ── Digital Signal Processing ──
            │   ├── signal-processor.js        # Filters, SPV, FFT, beat classifier
            │   └── nystagmus-detector.js      # Zero-dataset BPPV detection algorithm
            │
            ├── ui/                            # ── UI Components ──
            │   ├── scope.js                   # Oscilloscope canvas widgets
            │   └── nystagmus-chart.js         # Chart.js visualizations
            │
            └── voice/                         # ── Voice Guidance ──
                └── voice-guide.js             # Indonesian Web Speech API guidance
```

---

## How It Works

### 1. MediaPipe Face Mesh + Iris Detection
The webcam feed is processed by **MediaPipe FaceLandmarker** running via WebAssembly (GPU-accelerated). It detects **478 3D face landmarks** and **iris center positions** with sub-pixel accuracy. Head pose is extracted from the facial transformation matrix. Blink detection uses face blendshapes.

### 2. Canvas Bridge
A transparent 2D canvas overlays the webcam video (z-index stacking). MediaPipe landmark drawings, velocity vectors, SPV bars, and positioning guides are rendered on this overlay. Three.js has its own independent WebGL canvas in a separate DOM subtree. Both are driven by a single `requestAnimationFrame` loop.

### 3. Eye Velocity Tracking
The **Eye Tracker** module takes iris center coordinates from MediaPipe and computes frame-to-frame velocity in degrees/second, using face width as a distance proxy for calibration. Blink detection prevents false velocity spikes during eye closure.

### 4. Nystagmus Detection Algorithm
Raw pupil (x,y) → velocity → high-pass (0.5 Hz) → low-pass (15 Hz) → bandpass (2-5 Hz) → FFT → zero-crossing rate → SPV → weighted risk score (0-100%). See [The Algorithm](#the-algorithm) for the full mathematical breakdown.

### 5. Cannon.js Vestibular Physics
The physics engine simulates:
- **Otolith**: mass-spring-damper responding to gravity tilt (head roll/pitch)
- **3 semicircular canals**: fluid dynamics modeled as damped pendulums
- **Cupula deflection**: driven by angular velocity with exponential decay

### 6. Visual Stimulus Engine
Five stimulus types create controlled visual patterns to provoke vestibular responses:
- **OKN Spiral**: rotating logarithmic spiral drives optokinetic nystagmus
- **Pendulum**: damped harmonic oscillator challenges smooth pursuit
- **Rotating Scene**: striped cylinder creates circular vection
- **Expanding Dots**: radial optic flow creates linear vection
- **Checkerboard**: rotating high-contrast tiles (strongest OKN + vection)

### 7. Dix-Hallpike Protocol
Automated 5-step protocol with voice guidance:
1. **Persiapan** (5s) — duduk tegak, pandang depan
2. **Dix-Hallpike Kanan** (15s) — miring kepala ke kanan
3. **Duduk Tegak** (5s) — kembali ke posisi netral
4. **Dix-Hallpike Kiri** (15s) — miring kepala ke kiri
5. **Hasil** — diagnosis akhir

### 8. BPPV Diagnosis
```
riskPercent = w1·freqScore + w2·spvScore + w3·powerScore + w4·zcrScore

if (riskPercent >= 70 || maxSPV > 3 && maxFreq > 0.3) → BPPV Positive
if (riskPercent >= 15 || maxSPV > 1)                   → Warning
else                                                     → Normal
```

---

## Clinical Context

**BPPV** is caused by displaced otoconia (calcium crystals) in the semicircular canals of the inner ear. When the head is moved into certain positions (as in the Dix-Hallpike maneuver), these crystals stimulate the cupula, producing characteristic nystagmus.

| Metric | Normal | Mild | Moderate | Severe |
|---|---|---|---|---|
| **SPV** | < 2 °/s | 2–5 °/s | 5–10 °/s | > 10 °/s |
| **Frequency** | < 0.3 Hz | 0.3–1 Hz | 1–3 Hz | > 3 Hz |
| **Risk Score** | 0–15% | 15–40% | 40–70% | 70–100% |
| **Direction** | None | Horizontal | Horizontal/Rotary | Rotary |

---

## Performance Targets

| Metric | Target | Implementation |
|---|---|---|
| Frame rate | 60 FPS (16.6 ms) | Detection throttled to every 2nd frame |
| MediaPipe inference | < 8 ms | GPU delegate, WebAssembly SIMD |
| Physics step | < 2 ms | Cannon.js with 2 substeps |
| Overlay drawing | < 1 ms | Canvas 2D, no readback |
| Memory | Stable | Object pooling, typed arrays, dispose() |
| Total frame budget | ~10 ms | Well under 16.6 ms target |

---

> ⚠️ **Disclaimer**: This tool is a screening aid, not a diagnostic device. Results should be interpreted by a qualified healthcare professional. Always consult an ENT specialist for definitive diagnosis.

---

<p align="center">
  Built for <strong>KMIPN 2026</strong><br/>
  <sub>Kompetisi Mahasiswa Ilmiah Provinsi Nasional</sub><br/>
  <sub>Implementasi Lingkungan Virtual Berbasis Physics Engine pada WebAssembly untuk Skrining Vertigo (BPPV) Melalui Analisis Nystagmus Terakselerasi Webcam</sub>
</p>
