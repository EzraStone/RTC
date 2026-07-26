/**
 * Canvas map.
 *
 * Deliberately self-contained: no tile server, no map library, no network. The
 * basemap is the clipped Natural Earth coastline drawn as vectors in Web
 * Mercator, which means the console works air-gapped and renders identically
 * every run.
 *
 * Draw order is layered the way an operator reads the picture: environment,
 * then protected assets, then history, then findings, then contacts on top.
 */

import { COASTLINE, AOR } from '../data/coastline.js';
import { LINEAR_ASSETS, POINT_ASSETS, ASSET_COLORS } from '../data/infrastructure.js';
import { destination, distanceNm, toRad } from '../core/geo.js';
import { contactColor, severityColor, CONTACT_NEUTRAL } from './format.js';

const TILE = 256;
const MIN_ZOOM = 4;
const MAX_ZOOM = 14;
/** Speed above which a trail segment is treated as a discontinuity, not a leg. */
const TRAIL_MAX_KN = 60;

/** Precomputed ring bounds so off-screen and sub-pixel islands can be skipped. */
const RING_META = COASTLINE.map((ring) => {
  let west = Infinity; let south = Infinity; let east = -Infinity; let north = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    if (ring[i] < west) west = ring[i];
    if (ring[i] > east) east = ring[i];
    if (ring[i + 1] < south) south = ring[i + 1];
    if (ring[i + 1] > north) north = ring[i + 1];
  }
  return { west, south, east, north };
});

const mercY = (lat) => {
  const clamped = Math.max(-85.05, Math.min(85.05, lat));
  return (1 - Math.log(Math.tan(Math.PI / 4 + toRad(clamped) / 2)) / Math.PI) / 2;
};
const invMercY = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

export class MapView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} deps  { store, engine, state, bus, source }
   */
  constructor(canvas, deps) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    Object.assign(this, deps);

    this.zoom = 6;
    this.center = [19.5, 58.2];
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = 0;
    this.height = 0;
    this.hover = null;
    this.cursor = null;
    /** Screen-space index rebuilt each frame, used for hit testing. */
    this.hitIndex = [];

    this.bindEvents();
    this.resize();
  }

  // ── Projection ─────────────────────────────────────────────────────────

  get worldSize() { return TILE * 2 ** this.zoom; }

  project(lon, lat) {
    const w = this.worldSize;
    const cx = ((this.center[0] + 180) / 360) * w;
    const cy = mercY(this.center[1]) * w;
    return [
      ((lon + 180) / 360) * w - cx + this.width / 2,
      mercY(lat) * w - cy + this.height / 2,
    ];
  }

  unproject(px, py) {
    const w = this.worldSize;
    const cx = ((this.center[0] + 180) / 360) * w;
    const cy = mercY(this.center[1]) * w;
    return [
      ((px - this.width / 2 + cx) / w) * 360 - 180,
      invMercY((py - this.height / 2 + cy) / w),
    ];
  }

  /** Pixels per nautical mile at the current centre latitude. */
  get pxPerNm() {
    const w = this.worldSize;
    return (w / 360) / (60 * Math.cos(toRad(this.center[1])));
  }

  /** Visible lon/lat bounds, padded so contacts entering the view are drawn. */
  viewBounds(padPx = 60) {
    const [west, north] = this.unproject(-padPx, -padPx);
    const [east, south] = this.unproject(this.width + padPx, this.height + padPx);
    return { west, south, east, north };
  }

  // ── Camera ─────────────────────────────────────────────────────────────

  fitBounds(b, padding = 0.12) {
    const lonSpan = (b.east - b.west) * (1 + padding);
    const latSpan = (mercY(b.south) - mercY(b.north)) * (1 + padding);
    const zoomX = Math.log2(this.width / (TILE * (lonSpan / 360)));
    const zoomY = Math.log2(this.height / (TILE * latSpan));
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min(zoomX, zoomY)));
    this.center = [(b.west + b.east) / 2, invMercY((mercY(b.north) + mercY(b.south)) / 2)];
  }

  /** Centre on a position with an approximate view width in nautical miles. */
  focus(pos, widthNm = 60) {
    const half = widthNm / 2;
    this.fitBounds({
      west: destination(pos, 270, half)[0],
      east: destination(pos, 90, half)[0],
      north: destination(pos, 0, half)[1],
      south: destination(pos, 180, half)[1],
    });
    this.center = [...pos];
  }

  resetView() {
    this.fitBounds(AOR);
  }

  zoomBy(delta, anchorPx) {
    const anchor = anchorPx ?? [this.width / 2, this.height / 2];
    const before = this.unproject(anchor[0], anchor[1]);
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom + delta));
    const after = this.unproject(anchor[0], anchor[1]);
    this.center = [
      this.center[0] + (before[0] - after[0]),
      this.center[1] + (before[1] - after[1]),
    ];
  }

  // ── Events ─────────────────────────────────────────────────────────────

  bindEvents() {
    const c = this.canvas;
    let dragging = false;
    let moved = 0;
    let last = null;

    c.addEventListener('pointerdown', (e) => {
      dragging = true;
      moved = 0;
      last = [e.offsetX, e.offsetY];
      c.setPointerCapture(e.pointerId);
      c.classList.add('panning');
    });

    c.addEventListener('pointermove', (e) => {
      this.cursor = this.unproject(e.offsetX, e.offsetY);
      if (dragging) {
        const dx = e.offsetX - last[0];
        const dy = e.offsetY - last[1];
        moved += Math.abs(dx) + Math.abs(dy);
        const a = this.unproject(this.width / 2, this.height / 2);
        const b = this.unproject(this.width / 2 - dx, this.height / 2 - dy);
        this.center = [this.center[0] + (b[0] - a[0]), this.center[1] + (b[1] - a[1])];
        last = [e.offsetX, e.offsetY];
      } else {
        const hit = this.hitTest(e.offsetX, e.offsetY);
        if (hit?.mmsi !== this.hover?.mmsi) this.hover = hit;
        this.onHover?.(hit, e.offsetX, e.offsetY);
      }
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      c.classList.remove('panning');
      // A drag that barely moved is a click, not a pan.
      if (moved < 4) {
        const hit = this.hitTest(e.offsetX, e.offsetY);
        this.onSelect?.(hit);
      }
    };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', () => { dragging = false; c.classList.remove('panning'); });
    c.addEventListener('pointerleave', () => { this.cursor = null; this.hover = null; this.onHover?.(null); });

    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomBy(-e.deltaY * 0.0022, [e.offsetX, e.offsetY]);
    }, { passive: false });

    c.addEventListener('dblclick', (e) => this.zoomBy(1, [e.offsetX, e.offsetY]));
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  /** Nearest drawn contact within a few pixels of the cursor. */
  hitTest(px, py) {
    let best = null;
    let bestDist = 11;
    for (const item of this.hitIndex) {
      const d = Math.hypot(item.x - px, item.y - py);
      if (d < bestDist) { bestDist = d; best = item; }
    }
    return best ? { mmsi: best.mmsi, track: best.track } : null;
  }

  // ── Render ─────────────────────────────────────────────────────────────

  draw() {
    const { ctx } = this;
    const layers = this.state.layers;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg-sea').trim() || '#0d1a24';
    ctx.fillRect(0, 0, this.width, this.height);

    if (layers.graticule) this.drawGraticule();
    if (layers.coastline) this.drawCoastline();
    if (layers.corridors) this.drawCorridors();
    if (layers.assets) this.drawAssets();
    if (layers.trails) this.drawTrails();
    this.drawFindings();
    if (layers.truth) this.drawGroundTruth();
    if (layers.contacts) this.drawContacts();
    this.drawSelectionOverlay();
  }

  drawGraticule() {
    const { ctx } = this;
    const b = this.viewBounds(0);
    const span = b.east - b.west;
    const step = span > 16 ? 5 : span > 6 ? 2 : span > 2 ? 1 : 0.5;
    ctx.strokeStyle = 'rgba(92,112,128,0.16)';
    ctx.fillStyle = 'rgba(92,112,128,0.55)';
    ctx.lineWidth = 1;
    ctx.font = '9px var(--font-mono), monospace';

    for (let lon = Math.ceil(b.west / step) * step; lon <= b.east; lon += step) {
      const [x] = this.project(lon, 0);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, this.height);
      ctx.stroke();
      ctx.fillText(`${lon.toFixed(step < 1 ? 1 : 0)}E`, x + 3, this.height - 4);
    }
    for (let lat = Math.ceil(b.south / step) * step; lat <= b.north; lat += step) {
      const [, y] = this.project(0, lat);
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(this.width, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillText(`${lat.toFixed(step < 1 ? 1 : 0)}N`, 4, y - 3);
    }
  }

  drawCoastline() {
    const { ctx } = this;
    const b = this.viewBounds(20);
    const pxPerDeg = (this.worldSize / 360);
    ctx.fillStyle = '#18222a';

    ctx.beginPath();
    for (let r = 0; r < COASTLINE.length; r++) {
      const m = RING_META[r];
      if (m.east < b.west || m.west > b.east || m.north < b.south || m.south > b.north) continue;
      // Level of detail: drop islands that would not survive rasterisation.
      // The Baltic archipelagos have thousands of them and at low zoom their
      // outlines otherwise merge into a solid pale mass.
      if ((m.east - m.west) * pxPerDeg < 3 && (m.north - m.south) * pxPerDeg < 3) continue;

      const ring = COASTLINE[r];
      const [sx, sy] = this.project(ring[0], ring[1]);
      ctx.moveTo(sx, sy);
      for (let i = 2; i < ring.length; i += 2) {
        const [x, y] = this.project(ring[i], ring[i + 1]);
        ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fill();
    // The coastline stroke is a hairline: at AOR scale the simplified geometry
    // has enough vertices that a full-weight outline reads as fill, not edge.
    ctx.strokeStyle = '#3d5c70';
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /**
   * Corridor buffers are drawn by stroking the centreline at the buffer width,
   * which gives a true rounded buffer without computing offset polygons.
   */
  drawCorridors() {
    const { ctx } = this;
    const ppn = this.pxPerNm;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (const asset of LINEAR_ASSETS) {
      const color = ASSET_COLORS[asset.kind];
      const path = new Path2D();
      const [sx, sy] = this.project(...asset.route[0]);
      path.moveTo(sx, sy);
      for (let i = 1; i < asset.route.length; i++) {
        const [x, y] = this.project(...asset.route[i]);
        path.lineTo(x, y);
      }
      ctx.globalAlpha = 0.075;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, asset.watchNm * 2 * ppn);
      ctx.stroke(path);
      ctx.globalAlpha = 0.13;
      ctx.lineWidth = Math.max(1.5, asset.alertNm * 2 * ppn);
      ctx.stroke(path);
      ctx.globalAlpha = 1;
    }
  }

  drawAssets() {
    const { ctx } = this;
    const selectedAsset = this.state.selection?.type === 'asset' ? this.state.selection.id : null;

    for (const asset of LINEAR_ASSETS) {
      const color = ASSET_COLORS[asset.kind];
      ctx.strokeStyle = color;
      ctx.globalAlpha = asset.id === selectedAsset ? 1 : 0.72;
      ctx.lineWidth = asset.id === selectedAsset ? 2.2 : 1.3;
      ctx.setLineDash(asset.name.includes('damaged') ? [5, 4] : []);
      ctx.beginPath();
      const [sx, sy] = this.project(...asset.route[0]);
      ctx.moveTo(sx, sy);
      for (let i = 1; i < asset.route.length; i++) {
        const [x, y] = this.project(...asset.route[i]);
        ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // Label at the midpoint of the longest visible leg.
      if (this.zoom > 5.4) {
        const mid = asset.route[Math.floor(asset.route.length / 2)];
        const [lx, ly] = this.project(...mid);
        if (lx > 0 && lx < this.width && ly > 0 && ly < this.height) {
          ctx.font = '9px system-ui, sans-serif';
          ctx.globalAlpha = 0.85;
          this.haloText(asset.name.toUpperCase(), lx + 5, ly - 4, color);
          ctx.globalAlpha = 1;
        }
      }
    }

    for (const asset of POINT_ASSETS) {
      const [x, y] = this.project(...asset.pos);
      ctx.strokeStyle = '#8a9ba8';
      ctx.fillStyle = '#10161a';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.rect(x - 3, y - 3, 6, 6);
      ctx.fill();
      ctx.stroke();
    }
  }

  drawTrails() {
    const { ctx } = this;
    const b = this.viewBounds();
    const selected = this.state.selection?.type === 'vessel' ? this.state.selection.id : null;

    for (const track of this.store.all()) {
      if (track.history.length < 2) continue;
      const flagged = track.detections.size > 0 || track.dark;
      const isSelected = track.mmsi === selected;
      // Drawing every trail at 200+ contacts is noise; show flagged and selected.
      if (!flagged && !isSelected) continue;
      const p = track.pos;
      if (!p || p[0] < b.west || p[0] > b.east || p[1] < b.south || p[1] > b.north) continue;

      ctx.strokeStyle = isSelected ? '#48aff0' : contactColor(track);
      ctx.globalAlpha = isSelected ? 0.8 : 0.4;
      ctx.lineWidth = isSelected ? 1.6 : 1;
      ctx.beginPath();
      let started = false;
      let prev = null;
      for (const fix of track.history) {
        const [x, y] = this.project(fix.lon, fix.lat);
        // Break the trail wherever the data does not support a continuous
        // track: across an AIS gap, and across any leg the hull could not
        // physically have run. Without the second test a duplicate-MMSI
        // contact draws hundreds of legs zigzagging between its two clusters,
        // which hatches into a solid wedge and asserts a voyage that never
        // happened. The break is information; the line would be a lie.
        const legSec = prev ? fix.t - prev.t : 0;
        const legNm = prev ? distanceNm([prev.lon, prev.lat], [fix.lon, fix.lat]) : 0;
        const impossible = prev && (legSec <= 0
          // Two fixes at the same instant from different places are not one
          // vessel moving - they are two transmitters sharing an identity.
          ? legNm > 0.05
          : legNm / (legSec / 3600) > TRAIL_MAX_KN);
        if (fix.reacquired || impossible) { ctx.stroke(); ctx.beginPath(); started = false; }
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        prev = fix;
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  /** Overlay geometry attached to findings: reachable sets, spoof rings, links. */
  drawFindings() {
    const { ctx } = this;
    if (!this.state.layers.findings) return;

    for (const det of this.engine.active()) {
      if (!this.state.passesFilter(det)) continue;
      const g = det.geometry;
      if (!g) continue;
      const color = severityColor(det.severity);
      const selected = this.state.selection?.type === 'detection' && this.state.selection.id === det.id;
      ctx.globalAlpha = selected ? 1 : 0.75;

      switch (g.type) {
        case 'reachable-set': {
          if (!this.state.layers.reachable) break;
          this.drawReachableSet(g, color, selected);
          break;
        }
        case 'reacquisition': {
          const [fx, fy] = this.project(...g.from);
          const [px, py] = this.project(...g.predicted);
          const [ax, ay] = this.project(...g.actual);
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = '#8a9ba8';
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(px, py); ctx.stroke();
          ctx.setLineDash([]);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(ax, ay); ctx.stroke();
          this.marker(px, py, '#8a9ba8', 'x');
          break;
        }
        case 'circle': {
          const [cx, cy] = this.project(...g.center);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.4;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(cx, cy, g.radiusNm * this.pxPerNm, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          break;
        }
        case 'loiter-area': {
          const [cx, cy] = this.project(...g.center);
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.1;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(6, g.radiusNm * this.pxPerNm), 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = selected ? 0.9 : 0.6;
          ctx.setLineDash([2, 2]);
          ctx.stroke();
          ctx.setLineDash([]);
          break;
        }
        case 'identity-conflict':
        case 'pair-link': {
          const a = g.a ?? g.from;
          const bb = g.b ?? g.to;
          const [ax, ay] = this.project(...a);
          const [bx, by] = this.project(...bb);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
          ctx.setLineDash([]);
          this.marker(ax, ay, color, 'ring');
          this.marker(bx, by, color, 'ring');
          break;
        }
        case 'jump': {
          const [fx, fy] = this.project(...g.from);
          const [tx, ty] = this.project(...g.to);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.3;
          ctx.setLineDash([2, 4]);
          ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty); ctx.stroke();
          ctx.setLineDash([]);
          this.marker(fx, fy, color, 'x');
          break;
        }
        case 'asset-link': {
          const [fx, fy] = this.project(...g.from);
          const [tx, ty] = this.project(...g.to);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty); ctx.stroke();
          this.marker(tx, ty, color, 'ring');
          break;
        }
        default: break;
      }
      ctx.globalAlpha = 1;
    }
  }

  /**
   * The reachable set for a dark contact: an outer sector bounding everywhere
   * the hull could have got to, and a dead-reckoned most-likely position.
   */
  drawReachableSet(g, color, selected) {
    const { ctx } = this;
    const ppn = this.pxPerNm;
    const [ox, oy] = this.project(...g.origin);
    const radius = g.radiusNm * ppn;
    if (radius < 3) return;
    const start = toRad(g.bearing - g.halfAngleDeg - 90);
    const end = toRad(g.bearing + g.halfAngleDeg - 90);

    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.arc(ox, oy, radius, start, end);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.globalAlpha = selected ? 0.16 : 0.09;
    ctx.fill();
    ctx.globalAlpha = selected ? 0.85 : 0.5;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    const likely = destination(g.origin, g.bearing, g.likelyNm);
    const [lx, ly] = this.project(...likely);
    ctx.globalAlpha = 0.9;
    this.marker(lx, ly, color, 'x');
    this.marker(ox, oy, color, 'ring');
    ctx.globalAlpha = 1;
  }

  /**
   * Map labels sit over coastline, corridors and each other. A dark halo keeps
   * them readable without resorting to opaque label boxes, which would hide
   * more of the picture than they reveal.
   */
  haloText(text, x, y, color) {
    const { ctx } = this;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(8,13,18,0.9)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  marker(x, y, color, shape) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    if (shape === 'x') {
      ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4);
      ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4);
    } else {
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    }
    ctx.stroke();
  }

  /** Simulator-only overlay: where vessels actually are, versus what they broadcast. */
  drawGroundTruth() {
    const { ctx } = this;
    if (!this.source?.groundTruth) return;
    for (const t of this.source.groundTruth()) {
      if (!t.spoofed && !t.dark) continue;
      const [x, y] = this.project(...t.pos);
      if (x < -20 || x > this.width + 20 || y < -20 || y > this.height + 20) continue;
      ctx.strokeStyle = '#3dcc91';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x - 2, y); ctx.lineTo(x + 2, y);
      ctx.moveTo(x, y - 2); ctx.lineTo(x, y + 2);
      ctx.stroke();

      // Tie the truth marker to the broadcast position when they disagree.
      const track = this.store.get(t.mmsi);
      if (t.spoofed && track?.pos) {
        const [bx, by] = this.project(...track.pos);
        if (Math.hypot(bx - x, by - y) > 8) {
          ctx.strokeStyle = 'rgba(61,204,145,0.4)';
          ctx.setLineDash([3, 5]);
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(bx, by); ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }
  }

  drawContacts() {
    const { ctx } = this;
    const b = this.viewBounds();
    const selected = this.state.selection?.type === 'vessel' ? this.state.selection.id : null;
    const showLabels = this.state.layers.labels;
    this.hitIndex = [];

    // Flagged contacts draw last so they are never hidden under routine traffic.
    const tracks = this.store.all().filter((t) => {
      const p = t.pos;
      return p && p[0] >= b.west && p[0] <= b.east && p[1] >= b.south && p[1] <= b.north;
    });
    tracks.sort((a, z) => (a.risk || 0) - (z.risk || 0));

    for (const track of tracks) {
      const [x, y] = this.project(...track.pos);
      const flagged = track.detections.size > 0;
      const dimmed = this.state.filterActive && !flagged;
      const color = contactColor(track);

      this.hitIndex.push({ x, y, mmsi: track.mmsi, track });

      ctx.globalAlpha = dimmed ? 0.28 : 1;
      if (track.dark) {
        // A dark contact is drawn hollow at its last known position - it is a
        // memory of a contact, not an observation.
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (track.sog < 0.6) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, y - 3.4); ctx.lineTo(x + 3.4, y); ctx.lineTo(x, y + 3.4); ctx.lineTo(x - 3.4, y);
        ctx.closePath();
        ctx.fill();
      } else {
        const size = flagged ? 5.4 : 4.2;
        const a = toRad(track.cog);
        const sin = Math.sin(a);
        const cos = Math.cos(a);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x + sin * size * 1.5, y - cos * size * 1.5);
        ctx.lineTo(x + (-cos * 0.85 - sin * 0.75) * size, y + (-sin * 0.85 + cos * 0.75) * size);
        ctx.lineTo(x + (cos * 0.85 - sin * 0.75) * size, y + (sin * 0.85 + cos * 0.75) * size);
        ctx.closePath();
        ctx.fill();
        if (flagged) {
          ctx.strokeStyle = 'rgba(16,22,26,0.85)';
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
      }

      if (flagged && !dimmed) {
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      const labelWorthy = showLabels && (flagged || track.mmsi === selected || this.zoom > 8.6);
      if (labelWorthy && !dimmed) {
        ctx.font = '9px system-ui, sans-serif';
        this.haloText(track.displayName, x + 9, y + 3, flagged ? color : 'rgba(191,204,214,0.8)');
      }
      ctx.globalAlpha = 1;
    }
  }

  drawSelectionOverlay() {
    const { ctx } = this;
    const sel = this.state.selection;
    if (!sel) return;

    let pos = null;
    if (sel.type === 'vessel') pos = this.store.get(sel.id)?.pos;
    else if (sel.type === 'detection') pos = this.engine.detections.get(sel.id)?.pos;
    else if (sel.type === 'asset') {
      const asset = LINEAR_ASSETS.find((a) => a.id === sel.id) ?? POINT_ASSETS.find((a) => a.id === sel.id);
      pos = asset?.pos ?? asset?.route?.[Math.floor(asset.route.length / 2)];
    }
    if (!pos) return;

    const [x, y] = this.project(...pos);
    ctx.strokeStyle = '#48aff0';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.stroke();
    // Corner ticks - reads as a reticle rather than another contact ring.
    ctx.beginPath();
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(x + dx * 13, y + dy * 18);
      ctx.lineTo(x + dx * 13, y + dy * 13);
      ctx.lineTo(x + dx * 18, y + dy * 13);
    }
    ctx.stroke();
  }

  /** Scale bar geometry for the overlay - a round number of nm near 90 px. */
  scaleBar() {
    const ppn = this.pxPerNm;
    const targets = [1, 2, 5, 10, 20, 50, 100, 200, 500];
    const nmValue = targets.find((t) => t * ppn > 70) ?? 500;
    return { nm: nmValue, px: Math.round(nmValue * ppn) };
  }
}

export { distanceNm };
