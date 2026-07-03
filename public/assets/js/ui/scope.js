/**
 * scope.js — Real-time oscilloscope canvas widget.
 *
 * Usage:
 *   const s = new Scope(canvasEl, { color, label, unit });
 *   s.push(value);   // push one data point per frame
 *   s.draw();        // render the trace
 */
export class Scope {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.color = opts.color || '#74b9ff';
    this.label = opts.label || '';
    this.unit = opts.unit || '';
    this.maxPoints = opts.maxPoints || 200;
    this.data = [];
    this.peakPos = 0.1;
    this.peakNeg = -0.1;
    this._lastVal = 0;
    this._w = 0;
    this._h = 0;
    this._dpr = 1;

    // Do initial size setup
    this._syncSize();
  }

  /**
   * Sync canvas internal resolution with its CSS rendered size.
   * Only resizes when dimensions actually change (resizing clears canvas).
   */
  _syncSize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 5 || rect.height < 5) return;

    this._dpr = Math.min(window.devicePixelRatio || 1, 2);
    const newW = Math.round(rect.width * this._dpr);
    const newH = Math.round(rect.height * this._dpr);

    // Only resize if changed (resizing clears the canvas)
    if (this.canvas.width !== newW || this.canvas.height !== newH) {
      this.canvas.width = newW;
      this.canvas.height = newH;
      this.ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    }

    this._w = rect.width;
    this._h = rect.height;
  }

  /**
   * Push a new data point.
   */
  push(val) {
    this.data.push(val);
    if (this.data.length > this.maxPoints) this.data.shift();
    this._lastVal = val;

    // Track peaks with slow decay
    if (val > this.peakPos) this.peakPos = val;
    if (val < this.peakNeg) this.peakNeg = val;
    this.peakPos *= 0.995;
    this.peakNeg *= 0.995;
    // Ensure minimum range
    if (this.peakPos < 0.1) this.peakPos = 0.1;
    if (this.peakNeg > -0.1) this.peakNeg = -0.1;
  }

  /**
   * Draw the oscilloscope trace.
   */
  draw() {
    this._syncSize();

    const { ctx, _w: w, _h: h, data, color, maxPoints } = this;
    if (w < 10 || h < 10) return;

    const pad = 5;

    // Clear entire canvas
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();

    // Background
    ctx.fillStyle = '#0a0812';
    ctx.fillRect(0, 0, w, h);

    // Determine Y range from data
    let yMin, yMax;
    if (data.length > 0) {
      const recentSlice = data.slice(-60);
      const dMin = Math.min(...recentSlice, this.peakNeg * 1.1);
      const dMax = Math.max(...recentSlice, this.peakPos * 1.1);
      const span = Math.max(dMax - dMin, 0.5);
      const center = (dMin + dMax) / 2;
      yMin = center - span * 0.6;
      yMax = center + span * 0.6;
    } else {
      yMin = -2;
      yMax = 2;
    }

    const gw = w - pad * 2;
    const gh = h - pad * 2;
    const mapY = (v) => pad + gh * (1 - (v - yMin) / (yMax - yMin));
    const mapX = (idx) => pad + (gw * idx) / (maxPoints - 1);

    // Grid lines (4 horizontal)
    ctx.strokeStyle = 'rgba(155,89,182,0.1)';
    ctx.lineWidth = 0.5;
    for (let i = 0; i <= 4; i++) {
      const y = pad + (gh * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(w - pad, y);
      ctx.stroke();
    }

    // Zero reference line
    const y0 = mapY(0);
    if (y0 > pad && y0 < h - pad) {
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 0.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(pad, y0);
      ctx.lineTo(w - pad, y0);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Draw trace (if we have data)
    if (data.length > 1) {
      const startIdx = Math.max(0, data.length - maxPoints);

      // Glow layer
      ctx.beginPath();
      ctx.strokeStyle = color + '30';
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (let i = startIdx; i < data.length; i++) {
        const x = mapX(i - startIdx);
        const y = mapY(data[i]);
        if (i === startIdx) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Main trace
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      for (let i = startIdx; i < data.length; i++) {
        const x = mapX(i - startIdx);
        const y = mapY(data[i]);
        if (i === startIdx) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Leading dot (current value)
      const lastX = mapX(data.length - 1 - startIdx);
      const lastY = mapY(data[data.length - 1]);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(lastX, lastY, 3, 0, Math.PI * 2);
      ctx.fill();

      // Dot glow
      ctx.fillStyle = color + '40';
      ctx.beginPath();
      ctx.arc(lastX, lastY, 7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Value readout (top-right)
    ctx.fillStyle = color;
    ctx.font = '600 11px Inter, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(this._lastVal.toFixed(2) + ' ' + this.unit, w - pad - 2, pad + 2);

    // Range labels (top-left and bottom-left)
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.font = '600 8px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(yMax.toFixed(1), pad + 2, pad + 2);
    ctx.textBaseline = 'bottom';
    ctx.fillText(yMin.toFixed(1), pad + 2, h - pad - 2);

    // Label (top-left, below range)
    if (this.label) {
      ctx.fillStyle = 'rgba(255,255,255,0.15)';
      ctx.font = '600 7px Inter, sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(this.label, pad + 2, pad + 12);
    }
  }

  destroy() {
    this.data = [];
  }
}
