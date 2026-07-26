/**
 * AIS source contract.
 *
 * The console never talks to a feed directly - it talks to an `AisSource`.
 * That seam is what lets the same detection engine and UI run against the
 * built-in simulator during a demo and a live commercial feed in the field,
 * with no changes above this line.
 *
 * ## Implementing a source
 *
 * A source must:
 *  1. emit normalised {@link import('../core/trackstore.js').PositionReport}
 *     objects through `onReports`, and
 *  2. report its own health through `status`, so the console can show the
 *     operator whether the picture is live, degraded, or stale.
 *
 * Timestamps must be epoch **seconds**, monotonically non-decreasing per
 * contact. Sources that receive out-of-order messages should buffer and sort
 * before emitting - the detectors assume ordered history.
 *
 * ```js
 * const source = new MySource(config);
 * source.onReports = (reports, tNow) => engine.ingest(reports, tNow);
 * source.onStatus  = (status) => ui.setSourceStatus(status);
 * await source.start();
 * ```
 */

/**
 * @typedef {'offline'|'connecting'|'live'|'degraded'|'error'} SourceState
 */

/**
 * @typedef {object} SourceStatus
 * @property {SourceState} state
 * @property {string} label        Human-readable, shown in the status bar.
 * @property {string} [detail]     Failure reason, retry countdown, etc.
 * @property {number} [messageRate] Messages per minute, smoothed.
 * @property {number} [lastMessageAt] Epoch seconds of the most recent message.
 */

export class AisSource {
  constructor() {
    /** @type {(reports: import('../core/trackstore.js').PositionReport[], tNow: number) => void} */
    this.onReports = () => {};
    /** @type {(status: SourceStatus) => void} */
    this.onStatus = () => {};
    /** @type {SourceStatus} */
    this.status = { state: 'offline', label: 'Offline' };
  }

  /** Human-readable source name for the status bar. */
  get name() {
    return 'unnamed source';
  }

  /** True if this source drives its own clock (a live feed does; a sim does not). */
  get isLive() {
    return false;
  }

  /** Begin producing reports. */
  async start() {
    throw new Error('AisSource.start() not implemented');
  }

  /** Stop producing reports and release any transport. */
  async stop() {}

  /**
   * Advance a non-live source to simulation time `tNow`.
   * Live sources ignore this - their data arrives when it arrives.
   * @param {number} _tNow epoch seconds
   */
  step(_tNow) {}

  /** @protected */
  setStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.onStatus(this.status);
  }
}

/** Clamp and normalise a raw report so downstream code can trust its fields. */
export function normaliseReport(raw) {
  const lon = Number(raw.lon);
  const lat = Number(raw.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // AIS uses 91/181 for "position not available" and 102.3 for "speed unavailable".
  if (Math.abs(lat - 91) < 0.001 || Math.abs(lon - 181) < 0.001) return null;
  const sog = Number(raw.sog);
  return {
    mmsi: String(raw.mmsi),
    lon,
    lat,
    sog: Number.isFinite(sog) && sog < 102 ? sog : 0,
    cog: Number.isFinite(Number(raw.cog)) ? Number(raw.cog) % 360 : 0,
    hdg: Number.isFinite(Number(raw.hdg)) && Number(raw.hdg) < 360 ? Number(raw.hdg) : undefined,
    navStatus: Number.isFinite(Number(raw.navStatus)) ? Number(raw.navStatus) : 15,
    t: Number(raw.t),
    staticData: raw.staticData,
  };
}
