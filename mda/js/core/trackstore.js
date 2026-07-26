/**
 * Track store: the single source of truth for contact state.
 *
 * Everything downstream - map, tables, detectors - reads tracks from here.
 * Position history is a capped ring so a long-running session has bounded
 * memory regardless of report rate.
 */

import { distanceNm, bearingTo } from './geo.js';
import { flagFromMmsi, VESSEL_CLASSES } from './maritime.js';

/**
 * @typedef {object} PositionReport
 * @property {string} mmsi
 * @property {number} lon
 * @property {number} lat
 * @property {number} sog     Speed over ground, knots.
 * @property {number} cog     Course over ground, degrees true.
 * @property {number} [hdg]   True heading if reported.
 * @property {number} navStatus
 * @property {number} t       Report time, epoch seconds.
 * @property {object} [staticData] Name/class/dimensions, sent on message 5.
 */

/**
 * @typedef {object} Fix
 * @property {number} lon
 * @property {number} lat
 * @property {number} sog
 * @property {number} cog
 * @property {number} t
 * @property {boolean} [reacquired] Set on the first fix after an AIS gap.
 */

const MAX_HISTORY = 720;

export class Track {
  /** @param {PositionReport} report */
  constructor(report) {
    this.mmsi = report.mmsi;
    this.flag = flagFromMmsi(report.mmsi);
    /** @type {Fix[]} */
    this.history = [];
    this.firstSeenAt = report.t;
    this.lastSeenAt = report.t;
    this.reportCount = 0;

    // Static data arrives on a different AIS message than position, so a
    // freshly-acquired contact is legitimately nameless for a while.
    this.name = null;
    this.callsign = null;
    this.imo = null;
    this.vesselClass = null;
    this.lengthM = null;
    this.beamM = null;
    this.draftM = null;
    this.destination = null;

    /** Detector output keyed by detection id, refreshed each analytics pass. */
    this.detections = new Map();
    this.risk = 0;
    /** Set while the contact is silent past the gap threshold. */
    this.dark = false;
    this.gapCount = 0;
    /** Total nm travelled, from fix to fix - cheap odometer for the inspector. */
    this.distanceRunNm = 0;
  }

  get last() {
    return this.history[this.history.length - 1] ?? null;
  }

  get pos() {
    const l = this.last;
    return l ? [l.lon, l.lat] : null;
  }

  get sog() { return this.last?.sog ?? 0; }
  get cog() { return this.last?.cog ?? 0; }

  get displayName() {
    return this.name ?? `MMSI ${this.mmsi}`;
  }

  get classLabel() {
    return VESSEL_CLASSES[this.vesselClass]?.label ?? 'Unknown';
  }

  /** Seconds since the last position report. */
  silentFor(now) {
    return now - this.lastSeenAt;
  }

  /** Fixes within the last `seconds`, oldest first. */
  recent(now, seconds) {
    const cutoff = now - seconds;
    let i = this.history.length - 1;
    while (i > 0 && this.history[i - 1].t >= cutoff) i--;
    return this.history.slice(i);
  }

  /**
   * Highest-severity live detection, used to colour the contact everywhere.
   * @returns {import('../analytics/engine.js').Detection | null}
   */
  topDetection() {
    let best = null;
    for (const d of this.detections.values()) {
      if (!best || d.severity > best.severity) best = d;
    }
    return best;
  }
}

export class TrackStore {
  constructor({ maxHistory = MAX_HISTORY } = {}) {
    /** @type {Map<string, Track>} */
    this.tracks = new Map();
    this.maxHistory = maxHistory;
    this.now = 0;
  }

  /**
   * Fold a position report into the store.
   * @param {PositionReport} report
   * @returns {{track: Track, isNew: boolean, gapSec: number}}
   */
  ingest(report) {
    let track = this.tracks.get(report.mmsi);
    const isNew = !track;
    if (!track) {
      track = new Track(report);
      this.tracks.set(report.mmsi, track);
    }

    const prev = track.last;
    const gapSec = prev ? report.t - prev.t : 0;

    /** @type {Fix} */
    const fix = {
      lon: report.lon,
      lat: report.lat,
      sog: report.sog,
      cog: report.cog,
      t: report.t,
    };
    // A gap wide enough to have lost the contact is worth marking on the fix
    // itself; the dark-vessel detector keys re-association off this flag.
    if (prev && gapSec > 180) {
      fix.reacquired = true;
      fix.gapSec = gapSec;
      fix.gapFrom = [prev.lon, prev.lat];
      // Kinematics at the moment of loss, so the gap can be dead-reckoned
      // forward and the reappearance compared against the prediction.
      fix.gapCog = prev.cog;
      fix.gapSog = prev.sog;
      fix.gapAt = prev.t;
      track.gapCount++;
    }

    if (prev) track.distanceRunNm += distanceNm([prev.lon, prev.lat], [fix.lon, fix.lat]);

    track.history.push(fix);
    if (track.history.length > this.maxHistory) track.history.shift();

    track.lastSeenAt = report.t;
    track.reportCount++;
    track.navStatus = report.navStatus;
    if (report.hdg != null) track.heading = report.hdg;

    if (report.staticData) Object.assign(track, report.staticData);
    if (report.t > this.now) this.now = report.t;

    return { track, isNew, gapSec };
  }

  get(mmsi) {
    return this.tracks.get(mmsi);
  }

  all() {
    return [...this.tracks.values()];
  }

  get size() {
    return this.tracks.size;
  }

  /** Contacts with no report for longer than `thresholdSec`. */
  silent(thresholdSec) {
    return this.all().filter((t) => t.silentFor(this.now) > thresholdSec);
  }

  /** Drop contacts that have been silent long enough to be unrecoverable. */
  prune(maxSilentSec) {
    for (const [mmsi, track] of this.tracks) {
      if (track.silentFor(this.now) > maxSilentSec) this.tracks.delete(mmsi);
    }
  }

  /** Contacts whose latest fix falls inside a lon/lat box. */
  inBounds(b) {
    return this.all().filter((t) => {
      const p = t.pos;
      return p && p[0] >= b.west && p[0] <= b.east && p[1] >= b.south && p[1] <= b.north;
    });
  }

  /**
   * Contacts within `radiusNm` of a position, nearest first.
   * @returns {{track: Track, distNm: number, bearing: number}[]}
   */
  near(pos, radiusNm, exclude = null) {
    const out = [];
    for (const track of this.tracks.values()) {
      if (track === exclude || !track.pos) continue;
      const distNm = distanceNm(pos, track.pos);
      if (distNm <= radiusNm) out.push({ track, distNm, bearing: bearingTo(pos, track.pos) });
    }
    return out.sort((a, b) => a.distNm - b.distNm);
  }
}
