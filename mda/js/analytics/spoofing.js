/**
 * AIS spoofing and identity-fraud detection.
 *
 * Everything here works from the broadcast alone - we never assume access to
 * ground truth, radar, or imagery. The findings are:
 *
 *  - **Duplicate MMSI**: one identity reporting from two places at once. Tested
 *    first, because it also produces impossible-speed artefacts and would
 *    otherwise be reported as a stream of position jumps.
 *  - **Impossible position jump**: a single discontinuity no hull could make.
 *  - **GNSS circle**: broadcast position walking a synthetic circle at a
 *    constant angular rate - the signature left by a spoofer that has captured
 *    the receiver rather than one editing the message.
 *  - **Implausible speed**: sustained speed over ground the hull cannot make.
 *  - **Status inconsistency**: navigational status contradicting kinematics.
 */

import { distanceNm, fitCircle, bearingTo, bearingDelta, spreadNm } from '../core/geo.js';
import { VESSEL_CLASSES, ELEVATED_RISK_FLAGS, NAV_STATUS } from '../core/maritime.js';

const DUP_WINDOW_SEC = 2700;
const DUP_MIN_SEPARATION_NM = 20;
const JUMP_WINDOW_SEC = 1800;
/**
 * The circle window has to be long enough to see more than one full lap.
 * A vessel reversing course at the end of a route traces a constant-rate arc
 * that fits a circle just as well as a spoof does over a short window - what
 * it never does is keep going round. Requiring a sweep past a full revolution
 * is what separates a manoeuvre from a synthesised track.
 */
const CIRCLE_WINDOW_SEC = 3600;
const CIRCLE_MIN_SWEEP_DEG = 400;

const hullMaxSog = (track) => VESSEL_CLASSES[track.vesselClass]?.maxSogKn ?? 22;

/**
 * Split recent fixes into two spatial clusters and decide whether they look
 * like one identity being broadcast from two hulls.
 *
 * The discriminator is *interleaving*: a vessel that genuinely moved from A to
 * B produces one transition. Two transmitters sharing an MMSI produce fixes
 * that alternate between the clusters over and over.
 */
function findDuplicateIdentity(track, tNow) {
  const fixes = track.recent(tNow, DUP_WINDOW_SEC);
  if (fixes.length < 8) return null;

  const pts = fixes.map((f) => [f.lon, f.lat]);
  // Farthest pair from the first fix outwards is a good enough seed pair here.
  let seedA = pts[0];
  let seedB = pts[0];
  let maxDist = 0;
  for (const p of pts) {
    const d = distanceNm(pts[0], p);
    if (d > maxDist) { maxDist = d; seedB = p; }
  }
  maxDist = 0;
  for (const p of pts) {
    const d = distanceNm(seedB, p);
    if (d > maxDist) { maxDist = d; seedA = p; }
  }
  if (maxDist < DUP_MIN_SEPARATION_NM) return null;

  const assign = pts.map((p) => (distanceNm(p, seedA) <= distanceNm(p, seedB) ? 0 : 1));
  const groupA = pts.filter((_, i) => assign[i] === 0);
  const groupB = pts.filter((_, i) => assign[i] === 1);
  if (groupA.length < 3 || groupB.length < 3) return null;

  let alternations = 0;
  for (let i = 1; i < assign.length; i++) if (assign[i] !== assign[i - 1]) alternations++;
  if (alternations < 3) return null;

  // Each cluster must be tight relative to their separation, otherwise this is
  // just a fast contact crossing a large area.
  const spreadA = spreadNm(groupA);
  const spreadB = spreadNm(groupB);
  const separation = distanceNm(centroid(groupA), centroid(groupB));
  if (Math.max(spreadA, spreadB) > separation * 0.3) return null;

  return {
    a: centroid(groupA),
    b: centroid(groupB),
    separation,
    alternations,
    countA: groupA.length,
    countB: groupB.length,
  };
}

function centroid(points) {
  const lon = points.reduce((s, p) => s + p[0], 0) / points.length;
  const lat = points.reduce((s, p) => s + p[1], 0) / points.length;
  return [lon, lat];
}

/** The worst single position discontinuity in the recent window. */
function findJump(track, tNow) {
  const fixes = track.recent(tNow, JUMP_WINDOW_SEC);
  if (fixes.length < 2) return null;
  const ceiling = Math.max(hullMaxSog(track) * 1.8, 45);
  let worst = null;
  for (let i = 1; i < fixes.length; i++) {
    const dt = (fixes[i].t - fixes[i - 1].t) / 3600;
    if (dt <= 0) continue;
    const dist = distanceNm([fixes[i - 1].lon, fixes[i - 1].lat], [fixes[i].lon, fixes[i].lat]);
    const implied = dist / dt;
    if (implied > ceiling && (!worst || implied > worst.implied)) {
      worst = {
        implied,
        distNm: dist,
        dtSec: fixes[i].t - fixes[i - 1].t,
        from: [fixes[i - 1].lon, fixes[i - 1].lat],
        to: [fixes[i].lon, fixes[i].lat],
        at: fixes[i].t,
        ceiling,
      };
    }
  }
  return worst;
}

/**
 * Circle-fit test for a captured GNSS receiver.
 * A real vessel turning in a circle has a noisy radius and a varying rate;
 * a synthesised track does not.
 */
function findSyntheticCircle(track, tNow) {
  const fixes = track.recent(tNow, CIRCLE_WINDOW_SEC);
  if (fixes.length < 12) return null;
  const pts = fixes.map((f) => [f.lon, f.lat]);
  const fit = fitCircle(pts);
  if (!fit) return null;
  if (fit.radiusNm < 0.15 || fit.radiusNm > 15) return null;
  const roundness = fit.rmse / fit.radiusNm;
  if (roundness > 0.08) return null;

  // Angular sweep and rate consistency.
  const angles = pts.map((p) => bearingTo(fit.center, p));
  let sweep = 0;
  const steps = [];
  for (let i = 1; i < angles.length; i++) {
    const d = bearingDelta(angles[i - 1], angles[i]);
    sweep += d;
    const dt = (fixes[i].t - fixes[i - 1].t) / 60;
    if (dt > 0) steps.push(d / dt);
  }
  if (Math.abs(sweep) < CIRCLE_MIN_SWEEP_DEG || steps.length < 6) return null;
  const meanRate = steps.reduce((s, v) => s + v, 0) / steps.length;
  if (Math.abs(meanRate) < 0.2) return null;
  const sd = Math.sqrt(steps.reduce((s, v) => s + (v - meanRate) ** 2, 0) / steps.length);
  if (Math.abs(sd / meanRate) > 0.35) return null;

  return { fit, roundness, sweep, ratePerMin: meanRate, spanSec: fixes[fixes.length - 1].t - fixes[0].t };
}

/** @param {*} ctx @returns {import('./engine.js').Detection[]} */
export function detectSpoofing(ctx) {
  const { tNow, tracks, nearestAsset } = ctx;
  const out = [];

  for (const track of tracks) {
    if (!track.last) continue;
    const near = nearestAsset.get(track.mmsi);
    const assetBoost = near && near.distNm < near.asset.watchNm
      ? 10 * (1 - near.distNm / near.asset.watchNm) + near.asset.criticality
      : 0;
    const flagBoost = ELEVATED_RISK_FLAGS.has(track.flag) ? 6 : 0;

    // --- Duplicate identity ----------------------------------------------
    const dup = findDuplicateIdentity(track, tNow);
    if (dup) {
      out.push({
        id: `dup:${track.mmsi}`,
        kind: 'duplicate-mmsi',
        category: 'spoof',
        severity: Math.min(100, Math.round(72 + Math.min(14, dup.separation / 20) + flagBoost)),
        title: 'Duplicate MMSI - identity conflict',
        summary: `MMSI broadcast from two positions ${dup.separation.toFixed(0)} nm apart`,
        mmsi: track.mmsi,
        pos: dup.a,
        evidence: [
          { label: 'Cluster separation', value: `${dup.separation.toFixed(1)} nm` },
          { label: 'Alternations', value: `${dup.alternations} in ${Math.round(DUP_WINDOW_SEC / 60)} min` },
          { label: 'Cluster A', value: `${dup.a[1].toFixed(3)}N ${dup.a[0].toFixed(3)}E (${dup.countA} fixes)` },
          { label: 'Cluster B', value: `${dup.b[1].toFixed(3)}N ${dup.b[0].toFixed(3)}E (${dup.countB} fixes)` },
          { label: 'Attribution', value: 'Unreliable - at least one contact is fraudulent' },
        ],
        geometry: { type: 'identity-conflict', a: dup.a, b: dup.b },
      });
      // A duplicate identity manufactures position jumps by construction;
      // reporting those separately would just be the same finding twice.
      continue;
    }

    // --- Impossible jump --------------------------------------------------
    const jump = findJump(track, tNow);
    if (jump) {
      out.push({
        id: `jump:${track.mmsi}:${Math.floor(jump.at)}`,
        kind: 'impossible-jump',
        category: 'spoof',
        severity: Math.min(100, Math.round(64 + Math.min(20, jump.distNm / 3) + assetBoost + flagBoost)),
        title: 'Impossible position jump',
        summary: `${jump.distNm.toFixed(1)} nm discontinuity implying ${Math.round(jump.implied)} kn`,
        mmsi: track.mmsi,
        assetId: near?.asset.id,
        pos: jump.to,
        evidence: [
          { label: 'Jump distance', value: `${jump.distNm.toFixed(2)} nm` },
          { label: 'Reporting interval', value: `${Math.round(jump.dtSec)} s` },
          { label: 'Implied speed', value: `${Math.round(jump.implied)} kn` },
          { label: 'Hull ceiling', value: `${jump.ceiling.toFixed(0)} kn (${track.classLabel})` },
          { label: 'Assessment', value: 'Broadcast position cannot be trusted' },
        ],
        geometry: { type: 'jump', from: jump.from, to: jump.to },
      });
    }

    // --- Synthetic circle -------------------------------------------------
    const circle = findSyntheticCircle(track, tNow);
    if (circle) {
      out.push({
        id: `gnss:${track.mmsi}`,
        kind: 'gnss-circle',
        category: 'spoof',
        severity: Math.min(100, Math.round(76 + assetBoost + flagBoost)),
        title: 'GNSS spoofing - synthetic circle',
        summary: `Track fits a ${circle.fit.radiusNm.toFixed(2)} nm circle at ${Math.abs(circle.ratePerMin).toFixed(1)}°/min`,
        mmsi: track.mmsi,
        assetId: near?.asset.id,
        pos: circle.fit.center,
        evidence: [
          { label: 'Fitted radius', value: `${circle.fit.radiusNm.toFixed(2)} nm` },
          { label: 'Fit residual', value: `${(circle.roundness * 100).toFixed(1)}% of radius` },
          { label: 'Angular sweep', value: `${Math.abs(circle.sweep).toFixed(0)}° (${(Math.abs(circle.sweep) / 360).toFixed(1)} laps)` },
          { label: 'Angular rate', value: `${circle.ratePerMin.toFixed(2)}°/min, sd < 35%` },
          { label: 'Observed over', value: `${Math.round(circle.spanSec / 60)} min` },
        ],
        geometry: { type: 'circle', center: circle.fit.center, radiusNm: circle.fit.radiusNm },
      });
    }

    // --- Sustained speed beyond the hull ----------------------------------
    const recent = track.recent(tNow, 900);
    if (recent.length >= 4) {
      const ceiling = hullMaxSog(track) * 1.25;
      const over = recent.filter((f) => f.sog > ceiling);
      if (over.length >= 4 && track.vesselClass) {
        const peak = Math.max(...over.map((f) => f.sog));
        out.push({
          id: `sog:${track.mmsi}`,
          kind: 'implausible-sog',
          category: 'spoof',
          severity: Math.min(100, Math.round(48 + Math.min(18, (peak - ceiling) * 2) + flagBoost)),
          title: 'Speed inconsistent with declared type',
          summary: `${peak.toFixed(1)} kn sustained; ${track.classLabel} ceiling is ${hullMaxSog(track)} kn`,
          mmsi: track.mmsi,
          pos: track.pos,
          evidence: [
            { label: 'Peak SOG', value: `${peak.toFixed(1)} kn` },
            { label: 'Declared type', value: track.classLabel },
            { label: 'Service ceiling', value: `${hullMaxSog(track)} kn` },
            { label: 'Fixes over ceiling', value: `${over.length} of ${recent.length}` },
          ],
        });
      }
    }

    // --- Navigational status contradicting motion -------------------------
    const last3 = recent.slice(-3);
    if (last3.length === 3 && (track.navStatus === 1 || track.navStatus === 5)
      && last3.every((f) => f.sog > 4)) {
      out.push({
        id: `navstat:${track.mmsi}`,
        kind: 'status-inconsistency',
        category: 'spoof',
        severity: Math.round(26 + assetBoost),
        title: 'Navigational status contradicts kinematics',
        summary: `Reports "${NAV_STATUS[track.navStatus]}" while making ${track.sog.toFixed(1)} kn`,
        mmsi: track.mmsi,
        pos: track.pos,
        evidence: [
          { label: 'Reported status', value: NAV_STATUS[track.navStatus] ?? 'Unknown' },
          { label: 'Speed over ground', value: `${track.sog.toFixed(1)} kn` },
          { label: 'Sustained for', value: `${Math.round((last3[2].t - last3[0].t) / 60)} min` },
        ],
      });
    }
  }

  return out;
}
