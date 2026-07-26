/**
 * Dark-vessel detection.
 *
 * Two related findings:
 *
 *  1. **AIS gap** - a contact that was under way has stopped transmitting.
 *     While it is dark we can only bound where it might be, so the finding
 *     carries a reachable-set cone: dead reckoning along its last course for
 *     the likely position, and a sector sized by the hull's maximum speed for
 *     everywhere it could possibly have got to.
 *
 *  2. **Reacquisition** - the contact came back. The interesting number is not
 *     that it returned but how far it is from where it should have been. A
 *     vessel that reappears on its dead-reckoned position probably had a
 *     transponder fault; one that reappears 7 nm off track, having lost five
 *     knots, went somewhere and did something.
 *
 * Both are weighted by whether the blackout overlapped protected infrastructure
 * - a gap in open water is a maintenance issue, a gap over a cable is not.
 */

import { destination, distanceNm, pointToPolylineNm, bearingTo } from '../core/geo.js';
import { VESSEL_CLASSES, ELEVATED_RISK_FLAGS } from '../core/maritime.js';

/** Silence beyond this is treated as a gap rather than a sparse reporter. */
export const GAP_SEC = 900;
/** Below this speed a contact may simply be moored, where sparse reporting is normal. */
const GAP_MIN_SOG = 2;
/** How long a reacquisition finding stays on the board. */
const REACQ_WINDOW_SEC = 5400;
/** Displacement from dead reckoning that counts as unexplained. */
const REACQ_SIGNIFICANT_NM = 1.5;

const hullMaxSog = (track) => VESSEL_CLASSES[track.vesselClass]?.maxSogKn ?? 22;

/**
 * Closest approach of a dead-reckoned leg to any protected asset.
 * Sampling the leg is adequate at these lengths and far cheaper than a proper
 * segment-segment minimum distance against every corridor.
 */
function legNearestAsset(from, to, assets, samples = 12) {
  let best = null;
  const brg = bearingTo(from, to);
  const total = distanceNm(from, to);
  for (let i = 0; i <= samples; i++) {
    const p = destination(from, brg, (total * i) / samples);
    for (const asset of assets) {
      const r = pointToPolylineNm(p, asset.route);
      if (!best || r.distNm < best.distNm) best = { asset, distNm: r.distNm, at: p };
    }
  }
  return best;
}

/**
 * Uncertainty half-angle of the reachable sector. Starts near the course
 * keeping-error of a vessel on passage and opens up the longer we are blind.
 */
const coneHalfAngle = (silentHours) => Math.min(85, 14 + silentHours * 34);

/** @param {*} ctx @returns {import('./engine.js').Detection[]} */
export function detectDarkVessels(ctx) {
  const { tNow, tracks, assets, nearestAsset } = ctx;
  const out = [];

  for (const track of tracks) {
    track.dark = false;
    const last = track.last;
    if (!last) continue;

    // --- Currently silent -------------------------------------------------
    const silent = tNow - track.lastSeenAt;
    if (silent >= GAP_SEC && last.sog >= GAP_MIN_SOG) {
      track.dark = true;
      const silentHours = silent / 3600;
      const maxSog = hullMaxSog(track);
      const reachNm = Math.min(maxSog * silentHours, 400);
      const likelyNm = last.sog * silentHours;
      const origin = [last.lon, last.lat];
      const likelyPos = destination(origin, last.cog, likelyNm);

      const near = legNearestAsset(origin, likelyPos, assets);
      const overAsset = near && near.distNm < near.asset.watchNm;

      let severity = 34 + Math.min(24, silentHours * 26);
      if (overAsset) severity += 22 * (1 - near.distNm / near.asset.watchNm) + near.asset.criticality * 2;
      if (ELEVATED_RISK_FLAGS.has(track.flag)) severity += 8;
      if (track.gapCount > 1) severity += 6;

      out.push({
        id: `dark:${track.mmsi}:${Math.floor(track.lastSeenAt)}`,
        kind: 'ais-gap',
        category: 'dark',
        severity: Math.min(100, Math.round(severity)),
        title: 'AIS transmission gap',
        summary: overAsset
          ? `Silent ${Math.round(silent / 60)} min; reachable set covers ${near.asset.name}`
          : `Silent ${Math.round(silent / 60)} min since last fix`,
        mmsi: track.mmsi,
        assetId: overAsset ? near.asset.id : undefined,
        pos: origin,
        evidence: [
          { label: 'Silent for', value: `${Math.round(silent / 60)} min` },
          { label: 'Last fix', value: `${last.lat.toFixed(3)}N ${last.lon.toFixed(3)}E` },
          { label: 'Last course', value: `${Math.round(last.cog)}° at ${last.sog.toFixed(1)} kn` },
          { label: 'Reachable radius', value: `${reachNm.toFixed(1)} nm` },
          { label: 'DR position', value: `${likelyPos[1].toFixed(3)}N ${likelyPos[0].toFixed(3)}E` },
          ...(overAsset ? [{ label: 'Asset at risk', value: `${near.asset.name} (${near.distNm.toFixed(1)} nm)` }] : []),
        ],
        geometry: {
          type: 'reachable-set',
          origin,
          bearing: last.cog,
          halfAngleDeg: coneHalfAngle(silentHours),
          radiusNm: reachNm,
          likelyNm,
        },
      });
    }

    // --- Recently reacquired ---------------------------------------------
    for (let i = track.history.length - 1; i >= 0; i--) {
      const fix = track.history[i];
      if (tNow - fix.t > REACQ_WINDOW_SEC) break;
      if (!fix.reacquired || fix.gapSec < GAP_SEC) continue;

      const gapHours = fix.gapSec / 3600;
      const from = fix.gapFrom;
      const actual = [fix.lon, fix.lat];
      const predicted = destination(from, fix.gapCog, fix.gapSog * gapHours);
      const displacementNm = distanceNm(predicted, actual);
      const madeGoodKn = distanceNm(from, actual) / gapHours;
      const near = legNearestAsset(from, actual, assets);
      const overAsset = near && near.distNm < near.asset.watchNm;

      let severity = 30 + Math.min(28, displacementNm * 3.2);
      if (overAsset) severity += 20 * (1 - near.distNm / near.asset.watchNm) + near.asset.criticality * 2;
      if (madeGoodKn < fix.gapSog * 0.65) severity += 8;
      if (ELEVATED_RISK_FLAGS.has(track.flag)) severity += 6;
      if (displacementNm < REACQ_SIGNIFICANT_NM && !overAsset) severity -= 18;

      out.push({
        id: `reacq:${track.mmsi}:${Math.floor(fix.t)}`,
        kind: 'reacquired',
        category: 'dark',
        severity: Math.max(5, Math.min(100, Math.round(severity))),
        title: 'Reacquired off dead reckoning',
        summary: `Returned after ${Math.round(fix.gapSec / 60)} min, ${displacementNm.toFixed(1)} nm from DR position`,
        mmsi: track.mmsi,
        assetId: overAsset ? near.asset.id : undefined,
        pos: actual,
        evidence: [
          { label: 'Gap duration', value: `${Math.round(fix.gapSec / 60)} min` },
          { label: 'Displacement from DR', value: `${displacementNm.toFixed(2)} nm` },
          { label: 'Speed made good', value: `${madeGoodKn.toFixed(1)} kn (was ${fix.gapSog.toFixed(1)} kn)` },
          { label: 'Went dark at', value: `${from[1].toFixed(3)}N ${from[0].toFixed(3)}E` },
          { label: 'Reappeared at', value: `${actual[1].toFixed(3)}N ${actual[0].toFixed(3)}E` },
          ...(overAsset ? [{ label: 'Blackout covers', value: `${near.asset.name} (${near.distNm.toFixed(1)} nm)` }] : []),
        ],
        geometry: { type: 'reacquisition', from, predicted, actual },
      });
    }
  }

  // Silence near an asset is worse than silence in open water; fold the
  // current proximity in as a final adjustment.
  for (const det of out) {
    const near = nearestAsset.get(det.mmsi);
    if (near && near.distNm < near.asset.alertNm) det.severity = Math.min(100, det.severity + 6);
  }

  return out;
}
