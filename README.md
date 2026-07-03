<p align="center">
  <img src="https://img.shields.io/badge/Platform-Web-brightgreen?style=for-the-badge" />
  <img src="https://img.shields.io/badge/Language-JavaScript-yellow?style=for-the-badge&logo=javascript" />
  <img src="https://img.shields.io/badge/3D-Three.js-black?style=for-the-badge&logo=three.js" />
  <img src="https://img.shields.io/badge/Dependencies-Zero-blue?style=for-the-badge" />
  <img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" />
</p>

<h1 align="center">NeuroScreen</h1>
<p align="center">
  <strong>Real-time BPPV Screening via Webcam-based Nystagmus Detection</strong><br/>
  <sub>Vestibular Physics Engine • Dix-Hallpike Protocol • Voice Guidance • DSP Pipeline</sub>
</p>

<p align="center">
  <a href="#features">Features</a> •
  <a href="#demo">Demo</a> •
  <a href="#quickstart">Quick Start</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#how-it-works">How It Works</a> •
  <a href="#tech-stack">Tech Stack</a> •
  <a href="#license">License</a>
</p>

---

## Overview

**NeuroScreen** is a browser-based medical screening tool for **BPPV (Benign Paroxysmal Positional Vertigo)** — the most common cause of vertigo. It uses a standard webcam to detect **nystagmus** (involuntary eye movements) in real-time, following the clinically-recognized **Dix-Hallpike maneuver protocol**.

> **No hardware required. No downloads. Just a browser and a webcam.**

The application performs real-time face and eye detection, computes eye velocity via optical flow, applies digital signal processing to extract nystagmus metrics (SPV, frequency, direction), and presents a clinical-grade diagnosis — all client-side with zero server dependencies.

---

## Features

| Category | Feature |
|---|---|
| **Detection** | Real-time face & eye detection via skin-color segmentation (YCbCr color space) |
| **Tracking** | Pupil centroid tracking with optical flow for horizontal eye velocity |
| **Signal Processing** | Butterworth LP/HP filters, EMA smoothing, SPV computation, FFT frequency analysis |
| **Protocol** | Automated 5-step Dix-Hallpike protocol (Preparation → Right → Sit → Left → Results) |
| **Voice Guide** | Indonesian voice guidance via Web Speech API with Chrome bug workarounds |
| **Physics** | Vestibular physics engine — 3 semicircular canals + otolith (damped harmonic oscillators) |
| **3D Visualization** | Interactive 3D inner-ear model (Three.js) with mouse-drag rotation |
| **Oscilloscopes** | 4-channel real-time oscilloscopes (Lateral, Anterior, Posterior, SPV) |
| **Results** | Live results panel with SPV, frequency, direction, severity, and BPPV score |
| **Export** | Printable HTML report with clinical interpretation |
| **UI** | Professional medical-themed responsive design |
| **Privacy** | 100% client-side — no data leaves the browser |

---

## Demo

```
┌─────────────────────────────────────────────────────────┐
│  🏥 NeuroScreen                                         │
├────────────────────────┬────────────────────────────────┤
│  ┌──────────────────┐  │  ┌──────────────────────────┐  │
│  │   📷 Webcam Feed  │  │  │   🦻 3D Inner Ear Model  │  │
│  │   [Face + Eyes]   │  │  │   [Interactive 3D View]  │  │
│  │   ROI Overlay     │  │  │   Otolith + 3 Canals     │  │
│  └──────────────────┘  │  └──────────────────────────┘  │
├────────────────────────┴────────────────────────────────┤
│  📊 Oscilloscopes                                        │
│  [Lateral] [Anterior] [Posterior] [SPV]                  │
├──────────────────────────────────────────────────────────┤
│  [▶ Start] [🎛 Manual] [🔄 Reset] [📥 Export]           │
├──────────────────────────────────────────────────────────┤
│  📋 Results                                              │
│  Nystagmus: DETECTED │ SPV: 5.2 °/s │ Freq: 1.2 Hz     │
│  Direction: Horizontal │ Severity: Moderate              │
│  ┌──────────────┐  ┌──────────────┐                      │
│  │ Right Dix-H  │  │ Left Dix-H   │                      │
│  │ SPV: 5.2     │  │ SPV: 2.1     │                      │
│  │ Freq: 1.2    │  │ Freq: 0.8    │                      │
│  └──────────────┘  └──────────────┘                      │
│  ⚠️ Mild nystagmus detected — further evaluation needed  │
└──────────────────────────────────────────────────────────┘
```

---

## Quick Start

### Prerequisites

- **Node.js** 14+ (for the static file server)
- A modern browser (Chrome, Edge, Firefox)
- A webcam

### Run

```bash
# Clone the repository
git clone https://github.com/YOUR_USERNAME/bppv-screening.git
cd bppv-screening

# Start the server
node server.js

# Open in browser
# → http://localhost:3000
```

That's it. No `npm install`, no build step, no configuration.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                        Browser (Client)                       │
│                                                              │
│  ┌──────────┐   ┌──────────────┐   ┌───────────────────┐    │
│  │  Webcam   │──▶│ Face Detector │──▶│  Optical Flow     │    │
│  │  (getUser  │   │ (YCbCr skin  │   │  (Pupil centroid  │    │
│  │   Media)  │   │  detection)  │   │   tracking)       │    │
│  └──────────┘   └──────────────┘   └────────┬──────────┘    │
│                                              │               │
│                                              ▼               │
│  ┌──────────────────────────────────────────────────────┐    │
│  │              Signal Processing Pipeline               │    │
│  │  ┌──────────┐  ┌──────────┐  ┌─────────┐  ┌──────┐ │    │
│  │  │High-Pass  │─▶│Low-Pass  │─▶│  EMA    │─▶│ SPV  │ │    │
│  │  │Filter     │  │Filter    │  │Smoothing│  │Calc  │ │    │
│  │  └──────────┘  └──────────┘  └─────────┘  └──────┘ │    │
│  │                    │                     │           │    │
│  │                    ▼                     ▼           │    │
│  │              Beat Detector        FFT Frequency      │    │
│  └──────────────────────────────────────────────────────┘    │
│                          │                                    │
│                          ▼                                    │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────┐  │
│  │  Vestibular   │  │  3D Scene    │  │  Oscilloscopes    │  │
│  │  Physics      │  │  (Three.js)  │  │  (4-channel)      │  │
│  │  Engine       │  │              │  │                   │  │
│  └──────────────┘  └──────────────┘  └───────────────────┘  │
│                          │                                    │
│                          ▼                                    │
│  ┌──────────────────────────────────────────────────────┐    │
│  │              Dix-Hallpike Protocol FSM                │    │
│  │  Prep → Right → Sit → Left → Results → Diagnosis     │    │
│  └──────────────────────────────────────────────────────┘    │
│                          │                                    │
│                          ▼                                    │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────┐  │
│  │  Results      │  │  Voice Guide │  │  Export Report    │  │
│  │  Panel        │  │  (Indonesian)│  │  (HTML/Print)     │  │
│  └──────────────┘  └──────────────┘  └───────────────────┘  │
└──────────────────────────────────────────────────────────────┘
```

---

## How It Works

### 1. Face & Eye Detection
The webcam feed is downsampled to 80×60 pixels and converted to YCbCr color space. Skin-color segmentation identifies the face region, and the eye ROI is estimated from face geometry (upper 40% of the face bounding box).

### 2. Eye Velocity Tracking
Pupil centroids (darkest pixels) are tracked across frames using a weighted centroid algorithm. The frame-to-frame displacement gives horizontal eye velocity in pixels/frame, converted to degrees/second.

### 3. Signal Processing
Raw velocity is processed through a Butterworth high-pass filter (removes DC drift), low-pass filter (removes high-frequency noise), and EMA smoothing. SPV (Slow-Phase Velocity) is computed as the median velocity over a sliding window.

### 4. Nystagmus Classification
- **SPV > 2 °/s** with **frequency > 0.3 Hz** → Nystagmus detected
- **SPV > 10 °/s** → Severe
- **SPV > 5 °/s** → Moderate
- **SPV > 2 °/s** → Mild
- **Direction**: Horizontal, Vertical, or Rotary (from H/V SPV ratio)

### 5. BPPV Diagnosis
```
if (maxSPV > 3 && maxFreq > 0.3) → BPPV Positive
if (maxSPV > 1)                  → Warning (mild nystagmus)
else                             → Normal
```

---

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| **Runtime** | Vanilla JavaScript (ES Modules) | Zero-dependency client-side app |
| **3D Rendering** | Three.js (CDN) | Interactive 3D inner-ear visualization |
| **Detection** | Custom YCbCr segmentation | Face & eye region identification |
| **Tracking** | Custom optical flow | Pupil centroid velocity measurement |
| **DSP** | Custom Butterworth/FFT | Signal filtering and frequency analysis |
| **Voice** | Web Speech API | Indonesian voice guidance |
| **Physics** | Custom JS engine | Vestibular system simulation |
| **Server** | Node.js `http` module | Static file serving with COOP/COEP headers |
| **UI** | CSS3 (Plus Jakarta Sans) | Professional medical theme |

**Total client-side code: ~2,800 lines of JavaScript. Zero npm dependencies.**

---

## File Structure

```
├── server.js                        # Static file server (Node.js, port 3000)
├── README.md                        # This file
├── .gitignore
└── public/
    ├── index.html                   # Main application page
    ├── build-wasm.js                # WASM build script
    ├── nystagmus.wat                # WebAssembly text format source
    └── assets/
        ├── css/
        │   └── styles.css           # Professional medical theme
        └── js/
            ├── app.js               # Main controller & protocol FSM
            ├── face-detector.js     # Face & eye detection (YCbCr)
            ├── optical-flow.js      # Pupil centroid tracking
            ├── signal-processor.js  # DSP pipeline (filters, SPV, FFT)
            ├── voice-guide.js       # Indonesian voice guidance
            ├── wasm-host.js         # Vestibular physics engine
            ├── scope.js             # Oscilloscope canvas widgets
            └── scene.js             # Three.js 3D visualization
```

---

## Clinical Context

**BPPV** is caused by displaced otoconia (calcium crystals) in the semicircular canals of the inner ear. When the head is moved into certain positions (as in the Dix-Hallpike maneuver), these crystals stimulate the cupula, producing characteristic nystagmus.

| Metric | Normal | Mild | Moderate | Severe |
|---|---|---|---|---|
| **SPV** | < 2 °/s | 2–5 °/s | 5–10 °/s | > 10 °/s |
| **Frequency** | < 0.3 Hz | 0.3–1 Hz | 1–3 Hz | > 3 Hz |
| **Direction** | None | Horizontal | Horizontal/Rotary | Rotary |

> ⚠️ **Disclaimer**: This tool is a screening aid, not a diagnostic device. Results should be interpreted by a qualified healthcare professional. Always consult an ENT specialist for definitive diagnosis.

---

## License

MIT License — see [LICENSE](LICENSE) for details.

---

<p align="center">
  Built for <strong>KMIPN 2026</strong><br/>
  <sub>Indonesian Student Scientific Competition</sub>
</p>
"# bppv-screenings" 
"# bppv-screenings" 
"# bppv-screenings" 
