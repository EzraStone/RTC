/**
 * Live AIS adapter - aisstream.io.
 *
 * Implements the same {@link AisSource} contract as the simulator, so nothing
 * above this file changes when you switch to a live picture. Supply an API key
 * (free tier at https://aisstream.io) via the source selector in the status bar
 * or `?aisKey=` in the URL.
 *
 * Deliberate behaviours:
 *  - Reconnects with exponential backoff and jitter; a dropped feed degrades the
 *    status line rather than silently freezing the picture.
 *  - Buffers and flushes on an interval instead of per-message, because the
 *    detectors want ordered batches, and a busy bounding box will otherwise
 *    thrash the render loop.
 *  - Drops reports outside the AOR, so the store does not accumulate contacts
 *    the console will never draw.
 *
 * Writing another provider (Spire, MarineTraffic, a local AIS receiver over
 * NMEA 0183) means implementing `start`/`stop` and calling `onReports` with
 * normalised reports - see `source.js`.
 */

import { AisSource, normaliseReport } from './source.js';
import { AOR } from '../data/coastline.js';

const ENDPOINT = 'wss://stream.aisstream.io/v0/stream';
const FLUSH_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

/** AIS ship-and-cargo type code to our internal vessel class. */
function classFromAisType(code) {
  if (code == null) return null;
  if (code >= 30 && code <= 32) return 'fishing';
  if (code === 33) return 'dredger';
  if (code >= 35 && code <= 36) return 'naval';
  if (code >= 50 && code <= 53) return 'tug';
  if (code >= 60 && code <= 69) return 'ferry';
  if (code === 71) return 'container';
  if (code >= 70 && code <= 79) return 'cargo';
  if (code >= 80 && code <= 89) return 'tanker';
  if (code >= 90 && code <= 99) return 'research';
  return null;
}

export class AisStreamSource extends AisSource {
  /**
   * @param {object} opts
   * @param {string} opts.apiKey
   * @param {{west: number, south: number, east: number, north: number}} [opts.bbox]
   */
  constructor({ apiKey, bbox = AOR }) {
    super();
    this.apiKey = apiKey;
    this.bbox = bbox;
    this.ws = null;
    this.buffer = [];
    this.flushTimer = null;
    this.retryTimer = null;
    this.attempt = 0;
    this.stopped = false;
    this.recentTimestamps = [];
  }

  get name() { return 'aisstream.io'; }

  get isLive() { return true; }

  async start() {
    this.stopped = false;
    this.connect();
    this.flushTimer = setInterval(() => this.flush(), FLUSH_MS);
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.flushTimer);
    clearTimeout(this.retryTimer);
    this.ws?.close();
    this.ws = null;
    this.setStatus({ state: 'offline', label: 'Offline', detail: 'Feed stopped' });
  }

  connect() {
    if (this.stopped) return;
    this.setStatus({ state: 'connecting', label: 'CONNECTING', detail: ENDPOINT });

    let ws;
    try {
      ws = new WebSocket(ENDPOINT);
    } catch (err) {
      this.scheduleRetry(String(err));
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      ws.send(JSON.stringify({
        APIKey: this.apiKey,
        // aisstream takes [[[south, west], [north, east]]].
        BoundingBoxes: [[[this.bbox.south, this.bbox.west], [this.bbox.north, this.bbox.east]]],
        FilterMessageTypes: ['PositionReport', 'ShipStaticData'],
      }));
      this.setStatus({ state: 'live', label: 'LIVE', detail: 'Subscribed to AOR' });
    };

    ws.onmessage = (ev) => this.handleMessage(ev.data);

    ws.onerror = () => {
      // The close handler does the retry; onerror carries no useful detail
      // in browsers for security reasons.
      this.setStatus({ state: 'degraded', label: 'DEGRADED', detail: 'Socket error' });
    };

    ws.onclose = (ev) => {
      if (this.stopped) return;
      const reason = ev.code === 1008 || ev.code === 1003
        ? 'Rejected - check API key'
        : `Closed (${ev.code})`;
      this.scheduleRetry(reason);
    };
  }

  scheduleRetry(detail) {
    this.attempt++;
    const backoff = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (this.attempt - 1));
    const wait = Math.round(backoff * (0.7 + Math.random() * 0.6));
    this.setStatus({
      state: 'error',
      label: 'RECONNECTING',
      detail: `${detail} - retry in ${Math.round(wait / 1000)}s (attempt ${this.attempt})`,
    });
    this.retryTimer = setTimeout(() => this.connect(), wait);
  }

  handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    const meta = msg.MetaData ?? {};
    const mmsi = String(meta.MMSI ?? meta.MMSI_String ?? '');
    if (!mmsi) return;
    const t = meta.time_utc ? Date.parse(meta.time_utc) / 1000 : Date.now() / 1000;

    if (msg.MessageType === 'PositionReport') {
      const p = msg.Message?.PositionReport ?? {};
      const report = normaliseReport({
        mmsi,
        lon: p.Longitude ?? meta.longitude,
        lat: p.Latitude ?? meta.latitude,
        sog: p.Sog,
        cog: p.Cog,
        hdg: p.TrueHeading,
        navStatus: p.NavigationalStatus,
        t,
      });
      if (!report) return;
      if (report.lon < this.bbox.west || report.lon > this.bbox.east
        || report.lat < this.bbox.south || report.lat > this.bbox.north) return;
      if (meta.ShipName) {
        report.staticData = { name: String(meta.ShipName).trim() };
      }
      this.buffer.push(report);
      this.recentTimestamps.push(Date.now());
      return;
    }

    if (msg.MessageType === 'ShipStaticData') {
      const s = msg.Message?.ShipStaticData ?? {};
      const dim = s.Dimension ?? {};
      // Static-only updates ride along as a zero-motion report so the store can
      // attach them without inventing a position.
      this.staticPatches ??= new Map();
      this.staticPatches.set(mmsi, {
        name: (s.Name ?? meta.ShipName ?? '').trim() || undefined,
        callsign: (s.CallSign ?? '').trim() || undefined,
        imo: s.ImoNumber ? String(s.ImoNumber) : undefined,
        vesselClass: classFromAisType(s.Type),
        lengthM: dim.A != null && dim.B != null ? dim.A + dim.B : undefined,
        beamM: dim.C != null && dim.D != null ? dim.C + dim.D : undefined,
        draftM: s.MaximumStaticDraught,
        destination: (s.Destination ?? '').trim() || undefined,
      });
    }
  }

  flush() {
    if (!this.buffer.length) return;
    const batch = this.buffer;
    this.buffer = [];
    // Attach any static data that arrived since the last flush.
    if (this.staticPatches?.size) {
      for (const r of batch) {
        const patch = this.staticPatches.get(r.mmsi);
        if (patch) {
          r.staticData = { ...patch, ...r.staticData };
          this.staticPatches.delete(r.mmsi);
        }
      }
    }
    batch.sort((a, b) => a.t - b.t);

    const cutoff = Date.now() - 60_000;
    this.recentTimestamps = this.recentTimestamps.filter((ts) => ts > cutoff);
    this.setStatus({
      state: 'live',
      label: 'LIVE',
      detail: `${this.recentTimestamps.length} msg/min`,
      messageRate: this.recentTimestamps.length,
      lastMessageAt: batch[batch.length - 1].t,
    });

    this.onReports(batch, batch[batch.length - 1].t);
  }
}
