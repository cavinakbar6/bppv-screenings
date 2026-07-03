/**
 * nystagmus-chart.js — Real-time Chart.js nystagmus frequency visualization.
 *
 * Provides:
 *   - Time-series line chart for eye velocity (horizontal + vertical)
 *   - Frequency spectrum chart (FFT magnitude vs frequency)
 *   - SPV history chart with threshold lines
 *   - Beat frequency bar chart
 *
 * Uses Chart.js for rendering with streaming data buffers.
 */

// ─── Chart.js import ───
// Loaded via CDN in index.html: <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>

// ─── Configuration ───
const CHART_COLORS = {
  horizontal: {
    line: 'rgb(37, 99, 235)',
    fill: 'rgba(37, 99, 235, 0.1)',
  },
  vertical: {
    line: 'rgb(220, 38, 38)',
    fill: 'rgba(220, 38, 38, 0.1)',
  },
  spv: {
    line: 'rgb(15, 118, 110)',
    fill: 'rgba(15, 118, 110, 0.1)',
  },
  frequency: {
    line: 'rgb(217, 119, 6)',
    fill: 'rgba(217, 119, 6, 0.15)',
  },
  threshold: {
    line: 'rgba(220, 38, 38, 0.4)',
  },
};

const MAX_DATA_POINTS = 200;
const MAX_FREQ_BINS = 50;

// ─── State ───
let _velocityChart = null;
let _frequencyChart = null;
let _spvChart = null;

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/**
 * Initialize all charts.
 * @param {object} canvasIds — { velocity, frequency, spv }
 */
export function initCharts(canvasIds) {
  if (typeof Chart === 'undefined') {
    console.warn('[Charts] Chart.js not loaded');
    return false;
  }

  // Set global defaults
  Chart.defaults.font.family = "'Plus Jakarta Sans', sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.color = '#94a3b8';

  if (canvasIds.velocity) {
    _velocityChart = _createVelocityChart(canvasIds.velocity);
  }
  if (canvasIds.frequency) {
    _frequencyChart = _createFrequencyChart(canvasIds.frequency);
  }
  if (canvasIds.spv) {
    _spvChart = _createSPVChart(canvasIds.spv);
  }

  console.log('[Charts] Initialized ✓');
  return true;
}

/**
 * Push a velocity data point to the velocity chart.
 * @param {number} velH — horizontal velocity
 * @param {number} velV — vertical velocity
 */
export function pushVelocity(velH, velV) {
  if (!_velocityChart) return;
  const data = _velocityChart.data;
  data.labels.push('');
  data.datasets[0].data.push(velH);
  data.datasets[1].data.push(velV);

  if (data.labels.length > MAX_DATA_POINTS) {
    data.labels.shift();
    data.datasets[0].data.shift();
    data.datasets[1].data.shift();
  }
  _velocityChart.update('none');
}

/**
 * Push frequency spectrum data.
 * @param {number[]} frequencies — frequency bins
 * @param {number[]} magnitudes — magnitude values
 */
export function pushFrequencySpectrum(frequencies, magnitudes) {
  if (!_frequencyChart) return;
  const data = _frequencyChart.data;

  // Only use first MAX_FREQ_BINS
  const n = Math.min(frequencies.length, MAX_FREQ_BINS);
  data.labels = [];
  data.datasets[0].data = [];
  for (let i = 0; i < n; i++) {
    data.labels.push(frequencies[i].toFixed(1));
    data.datasets[0].data.push(magnitudes[i]);
  }
  _frequencyChart.update('none');
}

/**
 * Push SPV value to the SPV chart.
 * @param {number} spv — slow-phase velocity
 * @param {number} threshold — nystagmus detection threshold
 */
export function pushSPV(spv, threshold = 2) {
  if (!_spvChart) return;
  const data = _spvChart.data;
  data.labels.push('');
  data.datasets[0].data.push(spv);
  data.datasets[1].data.push(threshold);

  if (data.labels.length > MAX_DATA_POINTS) {
    data.labels.shift();
    data.datasets[0].data.shift();
    data.datasets[1].data.shift();
  }
  _spvChart.update('none');
}

/**
 * Clear all chart data.
 */
export function clearCharts() {
  if (_velocityChart) {
    _velocityChart.data.labels = [];
    _velocityChart.data.datasets[0].data = [];
    _velocityChart.data.datasets[1].data = [];
    _velocityChart.update();
  }
  if (_frequencyChart) {
    _frequencyChart.data.labels = [];
    _frequencyChart.data.datasets[0].data = [];
    _frequencyChart.update();
  }
  if (_spvChart) {
    _spvChart.data.labels = [];
    _spvChart.data.datasets[0].data = [];
    _spvChart.data.datasets[1].data = [];
    _spvChart.update();
  }
}

/**
 * Destroy all charts.
 */
export function destroyCharts() {
  if (_velocityChart) { _velocityChart.destroy(); _velocityChart = null; }
  if (_frequencyChart) { _frequencyChart.destroy(); _frequencyChart = null; }
  if (_spvChart) { _spvChart.destroy(); _spvChart = null; }
}

// ═══════════════════════════════════════════════════
// Chart factories
// ═══════════════════════════════════════════════════

function _createVelocityChart(canvasId) {
  const ctx = document.getElementById(canvasId);
  if (!ctx) return null;

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'Horizontal (°/s)',
          data: [],
          borderColor: CHART_COLORS.horizontal.line,
          backgroundColor: CHART_COLORS.horizontal.fill,
          borderWidth: 1.5,
          fill: true,
          tension: 0.3,
          pointRadius: 0,
        },
        {
          label: 'Vertical (°/s)',
          data: [],
          borderColor: CHART_COLORS.vertical.line,
          backgroundColor: CHART_COLORS.vertical.fill,
          borderWidth: 1.5,
          fill: true,
          tension: 0.3,
          pointRadius: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: {
        intersect: false,
        mode: 'index',
      },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: {
            boxWidth: 12,
            padding: 8,
            font: { size: 10, weight: '600' },
          },
        },
        tooltip: {
          enabled: true,
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y.toFixed(2)}`,
          },
        },
      },
      scales: {
        x: {
          display: false,
        },
        y: {
          grid: {
            color: 'rgba(148, 163, 184, 0.1)',
          },
          ticks: {
            font: { size: 10 },
            callback: (v) => v.toFixed(1),
          },
          title: {
            display: true,
            text: '°/s',
            font: { size: 10, weight: '600' },
          },
        },
      },
    },
  });
}

function _createFrequencyChart(canvasId) {
  const ctx = document.getElementById(canvasId);
  if (!ctx) return null;

  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels: [],
      datasets: [
        {
          label: 'Magnitude',
          data: [],
          backgroundColor: CHART_COLORS.frequency.fill,
          borderColor: CHART_COLORS.frequency.line,
          borderWidth: 1,
          borderRadius: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => `${items[0].label} Hz`,
            label: (ctx) => `Magnitude: ${ctx.parsed.y.toFixed(3)}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            font: { size: 9 },
            maxTicksLimit: 10,
          },
          title: {
            display: true,
            text: 'Frequency (Hz)',
            font: { size: 10, weight: '600' },
          },
        },
        y: {
          grid: {
            color: 'rgba(148, 163, 184, 0.1)',
          },
          ticks: {
            font: { size: 9 },
            callback: (v) => v.toFixed(2),
          },
          title: {
            display: true,
            text: 'Magnitude',
            font: { size: 10, weight: '600' },
          },
        },
      },
    },
  });
}

function _createSPVChart(canvasId) {
  const ctx = document.getElementById(canvasId);
  if (!ctx) return null;

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'SPV (°/s)',
          data: [],
          borderColor: CHART_COLORS.spv.line,
          backgroundColor: CHART_COLORS.spv.fill,
          borderWidth: 2,
          fill: true,
          tension: 0.3,
          pointRadius: 0,
        },
        {
          label: 'Threshold',
          data: [],
          borderColor: CHART_COLORS.threshold.line,
          borderWidth: 1,
          borderDash: [6, 3],
          fill: false,
          pointRadius: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: {
        intersect: false,
        mode: 'index',
      },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: {
            boxWidth: 12,
            padding: 8,
            font: { size: 10, weight: '600' },
          },
        },
      },
      scales: {
        x: { display: false },
        y: {
          grid: {
            color: 'rgba(148, 163, 184, 0.1)',
          },
          ticks: {
            font: { size: 10 },
            callback: (v) => v.toFixed(1),
          },
          title: {
            display: true,
            text: '°/s',
            font: { size: 10, weight: '600' },
          },
          suggestedMin: 0,
          suggestedMax: 15,
        },
      },
    },
  });
}
