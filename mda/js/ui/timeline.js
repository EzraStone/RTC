/**
 * Finding timeline.
 *
 * A binned history of when findings were raised, stacked by severity, with a
 * marker for the current simulation time. Clicking a bin selects the most
 * severe finding raised in it.
 *
 * It deliberately does not scrub: the console shows a live picture, and a
 * control that looks like it rewinds time but does not would be worse than no
 * control at all.
 */

import { formatTime } from '../core/clock.js';
import { severityKey } from './format.js';

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const SEVERITY_FILL = {
  critical: '#ff5c5c',
  high: '#ff8c46',
  medium: '#f2b134',
  low: '#d7c94a',
  info: '#5c7080',
};
/** Target bar width in pixels; the bin duration is derived from it. */
const TARGET_BAR_PX = 7;

export class Timeline {
  constructor(canvas, deps) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    Object.assign(this, deps);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.bins = [];

    canvas.addEventListener('click', (e) => {
      const bin = this.bins[Math.floor((e.offsetX / this.width) * this.bins.length)];
      if (bin?.top) this.onSelect({ type: 'detection', id: bin.top.id });
    });
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  draw() {
    const { ctx } = this;
    const start = this.state.startEpochSec;
    const now = this.store.now;
    const span = Math.max(3600, now - start);
    // Bins are sized to the panel, not to the clock, so the strip keeps a
    // readable bar width whether the session is ten minutes or ten hours old.
    const binCount = Math.max(8, Math.round(this.width / TARGET_BAR_PX));
    const binSec = span / binCount;

    this.bins = Array.from({ length: binCount }, () => ({ counts: {}, total: 0, top: null }));
    for (const det of this.engine.all()) {
      if (!this.state.passesFilter(det)) continue;
      const idx = Math.min(binCount - 1, Math.floor((det.at - start) / binSec));
      if (idx < 0) continue;
      const bin = this.bins[idx];
      const key = severityKey(det.severity);
      bin.counts[key] = (bin.counts[key] ?? 0) + 1;
      bin.total++;
      if (!bin.top || det.severity > bin.top.severity) bin.top = det;
    }

    const maxTotal = Math.max(1, ...this.bins.map((b) => b.total));
    const padTop = 14;
    const padBottom = 11;
    const plotH = this.height - padTop - padBottom;
    const binW = this.width / binCount;

    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = '#10161a';
    ctx.fillRect(0, 0, this.width, this.height);

    // Baseline and hour ticks.
    ctx.strokeStyle = 'rgba(92,112,128,0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, padTop + plotH + 0.5);
    ctx.lineTo(this.width, padTop + plotH + 0.5);
    ctx.stroke();

    ctx.fillStyle = '#5c7080';
    ctx.font = '9px monospace';
    const hourStep = span > 6 * 3600 ? 2 : 1;
    for (let t = start; t <= start + span; t += hourStep * 3600) {
      const x = ((t - start) / span) * this.width;
      ctx.strokeStyle = 'rgba(92,112,128,0.18)';
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, padTop);
      ctx.lineTo(Math.round(x) + 0.5, padTop + plotH);
      ctx.stroke();
      if (x < this.width - 30) ctx.fillText(formatTime(t).slice(0, 5), x + 3, this.height - 2);
    }

    // Stacked bars.
    for (let i = 0; i < binCount; i++) {
      const bin = this.bins[i];
      if (!bin.total) continue;
      const x = i * binW;
      let y = padTop + plotH;
      for (const key of SEVERITY_ORDER) {
        const count = bin.counts[key];
        if (!count) continue;
        const h = (count / maxTotal) * plotH;
        ctx.fillStyle = SEVERITY_FILL[key];
        ctx.fillRect(x + 0.5, y - h, Math.max(1, binW - 1), h);
        y -= h;
      }
    }

    // Now marker.
    const nowX = ((now - start) / span) * this.width;
    ctx.strokeStyle = '#48aff0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(nowX) + 0.5, 2);
    ctx.lineTo(Math.round(nowX) + 0.5, padTop + plotH);
    ctx.stroke();
    ctx.fillStyle = '#48aff0';
    ctx.beginPath();
    ctx.moveTo(nowX, 2);
    ctx.lineTo(nowX - 3.5, 8);
    ctx.lineTo(nowX + 3.5, 8);
    ctx.closePath();
    ctx.fill();
  }
}
