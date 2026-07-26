/**
 * Detection engine.
 *
 * Runs a set of independent detectors over the track store on a fixed
 * simulation cadence and reconciles their output into a stable set of
 * detections. Stability matters: an analyst should see one finding that
 * persists and updates, not a new alert every pass.
 *
 * Reconciliation rules:
 *  - A detection is identified by `id`. Re-emitting the same id updates the
 *    existing finding and keeps its original `at`.
 *  - A finding no longer emitted enters a grace period before it is retired,
 *    so a single missed report does not flap the alert list.
 *  - Retired findings stay in the log with `state: 'closed'` for review.
 */

import { pointToPolylineNm, distanceNm } from '../core/geo.js';
import { LINEAR_ASSETS, POINT_ASSETS } from '../data/infrastructure.js';
import { detectDarkVessels } from './darkvessel.js';
import { detectSpoofing } from './spoofing.js';
import { detectBehaviour } from './behaviour.js';
import { scoreTrack } from './scoring.js';

/**
 * @typedef {object} Evidence
 * @property {string} label
 * @property {string} value
 */

/**
 * @typedef {object} Detection
 * @property {string} id
 * @property {string} kind
 * @property {'dark'|'spoof'|'behaviour'} category
 * @property {number} severity  0-100.
 * @property {string} title
 * @property {string} summary
 * @property {string} mmsi          Primary contact.
 * @property {string[]} [mmsis]     All involved contacts.
 * @property {string} [assetId]
 * @property {[number, number]} pos Where to draw the finding.
 * @property {Evidence[]} evidence
 * @property {object} [geometry]    Optional overlay geometry for the map.
 * @property {number} at            First raised, epoch seconds.
 * @property {number} updatedAt
 * @property {'active'|'closed'} state
 * @property {boolean} [acknowledged]
 */

export const SEVERITY_LEVELS = [
  { min: 80, key: 'critical', label: 'CRITICAL' },
  { min: 60, key: 'high', label: 'HIGH' },
  { min: 40, key: 'medium', label: 'MEDIUM' },
  { min: 20, key: 'low', label: 'LOW' },
  { min: 0, key: 'info', label: 'INFO' },
];

export const severityLevel = (severity) => SEVERITY_LEVELS.find((l) => severity >= l.min);

/** Detections are dropped this many simulation seconds after they stop firing. */
const GRACE_SEC = 1800;
/** Closed detections older than this are removed from the log entirely. */
const RETAIN_SEC = 14400;

export class DetectionEngine {
  /**
   * @param {object} opts
   * @param {import('../core/trackstore.js').TrackStore} opts.store
   */
  constructor({ store }) {
    this.store = store;
    /** @type {Map<string, Detection>} */
    this.detections = new Map();
    /** Cross-run state the behavioural detectors need (pair dwell, crossings). */
    this.memory = { pairs: new Map(), crossings: new Map(), corridorState: new Map() };
    this.lastRunAt = 0;
    this.runCount = 0;
  }

  /**
   * Per-run context. The asset proximity index is computed once here rather
   * than inside each detector - it is the most expensive thing we do and three
   * detectors need it.
   */
  buildContext(tNow) {
    /** @type {Map<string, {asset: object, distNm: number, closest: [number, number]}>} */
    const nearestAsset = new Map();
    for (const track of this.store.all()) {
      const pos = track.pos;
      if (!pos) continue;
      let best = null;
      for (const asset of LINEAR_ASSETS) {
        const r = pointToPolylineNm(pos, asset.route);
        if (!best || r.distNm < best.distNm) best = { asset, distNm: r.distNm, closest: r.closest };
      }
      for (const asset of POINT_ASSETS) {
        const d = distanceNm(pos, asset.pos);
        if (!best || d < best.distNm) best = { asset, distNm: d, closest: asset.pos };
      }
      if (best) nearestAsset.set(track.mmsi, best);
    }

    return {
      tNow,
      store: this.store,
      tracks: this.store.all(),
      assets: LINEAR_ASSETS,
      nearestAsset,
      memory: this.memory,
    };
  }

  /**
   * Run one analytics pass.
   * @param {number} tNow epoch seconds
   * @returns {Detection[]} the currently active findings
   */
  run(tNow) {
    const ctx = this.buildContext(tNow);
    this.runCount++;
    this.lastRunAt = tNow;

    /** @type {Detection[]} */
    const emitted = [
      ...detectDarkVessels(ctx),
      ...detectSpoofing(ctx),
      ...detectBehaviour(ctx),
    ];

    const seen = new Set();
    for (const det of emitted) {
      seen.add(det.id);
      const existing = this.detections.get(det.id);
      if (existing) {
        // Keep provenance (`at`, acknowledgement) and refresh the rest.
        Object.assign(existing, det, {
          at: existing.at,
          acknowledged: existing.acknowledged,
          state: 'active',
        });
        existing.updatedAt = tNow;
      } else {
        this.detections.set(det.id, { ...det, at: tNow, updatedAt: tNow, state: 'active' });
      }
    }

    for (const det of this.detections.values()) {
      if (seen.has(det.id)) continue;
      if (det.state === 'active' && tNow - det.updatedAt > GRACE_SEC) det.state = 'closed';
      if (det.state === 'closed' && tNow - det.updatedAt > RETAIN_SEC) this.detections.delete(det.id);
    }

    this.attachToTracks(tNow);
    return this.active();
  }

  /** Hang active findings off their tracks and refresh the risk score. */
  attachToTracks(tNow) {
    for (const track of this.store.all()) track.detections.clear();
    for (const det of this.detections.values()) {
      if (det.state !== 'active') continue;
      for (const mmsi of det.mmsis ?? [det.mmsi]) {
        this.store.get(mmsi)?.detections.set(det.id, det);
      }
    }
    for (const track of this.store.all()) {
      track.risk = scoreTrack(track, tNow);
    }
  }

  active() {
    return [...this.detections.values()].filter((d) => d.state === 'active');
  }

  all() {
    return [...this.detections.values()];
  }

  /** Counts by severity level key, for the rail's facet display. */
  severityCounts() {
    const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const d of this.active()) counts[severityLevel(d.severity).key]++;
    return counts;
  }

  acknowledge(id) {
    const det = this.detections.get(id);
    if (det) det.acknowledged = true;
  }
}
