/**
 * Behavioural detection.
 *
 * Pattern-of-life findings, all of which need a window of history rather than a
 * single fix:
 *
 *  - **Anchor drag** over a corridor: slow, heading swinging, but still making
 *    ground. This is the signature that matters most for cable and pipeline
 *    protection, and it is what separates a vessel dragging gear across an asset
 *    from one merely stopped near it.
 *  - **Loiter**: slow, heading swinging, and *not* making ground. Survey or
 *    station-keeping behaviour where none is declared.
 *  - **Rendezvous**: two contacts holding close station at matched speed.
 *  - **Repeat transits**: no single crossing is reportable; four in six hours is.
 *  - **Corridor incursion**: a slow contact inside the inner corridor that has
 *    not yet met the bar for any of the above.
 *
 * Detectors deliberately require asset proximity before raising most findings.
 * With a couple of hundred contacts in the AOR, un-anchored behavioural alerting
 * produces a board nobody reads.
 */

import { distanceNm, bearingStats, spreadNm } from '../core/geo.js';
import { ELEVATED_RISK_FLAGS } from '../core/maritime.js';

const LOITER_WINDOW_SEC = 2700;
const DRAG_WINDOW_SEC = 1800;
const RENDEZVOUS_RADIUS_NM = 0.6;
const RENDEZVOUS_MIN_DWELL_SEC = 1200;
const RENDEZVOUS_MAX_SOG = 3.5;
const REPEAT_WINDOW_SEC = 21600;
const REPEAT_MIN_CROSSINGS = 3;

/** Net displacement over path length: 1 is a straight line, 0 a closed loop. */
function straightness(fixes) {
  let path = 0;
  for (let i = 1; i < fixes.length; i++) {
    path += distanceNm([fixes[i - 1].lon, fixes[i - 1].lat], [fixes[i].lon, fixes[i].lat]);
  }
  if (path < 1e-6) return 0;
  const net = distanceNm(
    [fixes[0].lon, fixes[0].lat],
    [fixes[fixes.length - 1].lon, fixes[fixes.length - 1].lat],
  );
  return net / path;
}

const meanSog = (fixes) => fixes.reduce((s, f) => s + f.sog, 0) / fixes.length;

/** @param {*} ctx @returns {import('./engine.js').Detection[]} */
export function detectBehaviour(ctx) {
  const { tNow, tracks, store, nearestAsset, memory } = ctx;
  const out = [];
  const claimed = new Set();

  for (const track of tracks) {
    if (!track.last) continue;
    const near = nearestAsset.get(track.mmsi);
    if (!near) continue;
    const { asset, distNm } = near;
    const inWatch = distNm < asset.watchNm;
    const inAlert = distNm < asset.alertNm;
    const flagBoost = ELEVATED_RISK_FLAGS.has(track.flag) ? 7 : 0;
    const proximity = inWatch ? 1 - distNm / asset.watchNm : 0;

    // --- Anchor drag -------------------------------------------------------
    // Drag and loiter share a speed band, so straightness is what separates
    // them: a dragging vessel keeps making ground down-weather while yawing,
    // a loitering one does not. Heading dispersion is only a weak gate - a real
    // drag yaws through roughly 50 degrees, which is a dispersion near 0.12,
    // not the much larger figure an intuition about "wandering" suggests.
    const dragFixes = track.recent(tNow, DRAG_WINDOW_SEC);
    if (inWatch && dragFixes.length >= 8) {
      const avg = meanSog(dragFixes);
      const disp = bearingStats(dragFixes.map((f) => f.cog)).dispersion;
      const str = straightness(dragFixes);
      const span = dragFixes[dragFixes.length - 1].t - dragFixes[0].t;
      // Every fix must be slow: a window straddling a deceleration from
      // passage speed is a vessel slowing down, not one dragging.
      const sustainedSlow = dragFixes.every((f) => f.sog < 5.5);
      if (sustainedSlow && avg >= 0.8 && avg <= 4.5 && disp > 0.06 && str > 0.5 && span > 1200) {
        claimed.add(track.mmsi);
        const severity = 50 + proximity * 22 + asset.criticality * 3 + flagBoost + (inAlert ? 8 : 0);
        out.push({
          id: `drag:${track.mmsi}:${asset.id}`,
          kind: 'anchor-drag',
          category: 'behaviour',
          severity: Math.min(100, Math.round(severity)),
          title: 'Anchor-drag profile over asset',
          summary: `${avg.toFixed(1)} kn with ${Math.round(disp * 100)}% heading dispersion across ${asset.name}`,
          mmsi: track.mmsi,
          assetId: asset.id,
          pos: track.pos,
          evidence: [
            { label: 'Mean speed', value: `${avg.toFixed(2)} kn over ${Math.round(span / 60)} min` },
            { label: 'Heading dispersion', value: `${Math.round(disp * 100)}%` },
            { label: 'Track straightness', value: str.toFixed(2) },
            { label: 'Distance to asset', value: `${distNm.toFixed(2)} nm (${inAlert ? 'inside' : 'outside'} alert corridor)` },
            { label: 'Asset', value: `${asset.name} - ${asset.endpoints}` },
            { label: 'Declared draft', value: track.draftM ? `${track.draftM} m` : 'not reported' },
          ],
          geometry: { type: 'asset-link', from: track.pos, to: near.closest },
        });
      }
    }

    // --- Loiter ------------------------------------------------------------
    const loiterFixes = track.recent(tNow, LOITER_WINDOW_SEC);
    if (!claimed.has(track.mmsi) && distNm < asset.watchNm * 1.5 && loiterFixes.length >= 8) {
      const avg = meanSog(loiterFixes);
      const disp = bearingStats(loiterFixes.map((f) => f.cog)).dispersion;
      const spread = spreadNm(loiterFixes.map((f) => [f.lon, f.lat]));
      const str = straightness(loiterFixes);
      const span = loiterFixes[loiterFixes.length - 1].t - loiterFixes[0].t;
      if (avg < 4 && spread < 3 && disp > 0.3 && str < 0.3 && span > 1500) {
        claimed.add(track.mmsi);
        // Fishing vessels loiter for a living; the finding stands but it is not
        // the same alarm as a research hull sitting on an interconnector.
        const fishingDiscount = track.vesselClass === 'fishing' ? 22 : 0;
        const severity = 46 + proximity * 24 + asset.criticality * 2.5 + flagBoost - fishingDiscount;
        out.push({
          id: `loiter:${track.mmsi}:${asset.id}`,
          kind: 'loiter',
          category: 'behaviour',
          severity: Math.max(8, Math.min(100, Math.round(severity))),
          title: 'Loitering near asset',
          summary: `Held within ${spread.toFixed(1)} nm for ${Math.round(span / 60)} min at ${avg.toFixed(1)} kn`,
          mmsi: track.mmsi,
          assetId: asset.id,
          pos: track.pos,
          evidence: [
            { label: 'Duration', value: `${Math.round(span / 60)} min` },
            { label: 'Containing radius', value: `${spread.toFixed(2)} nm` },
            { label: 'Mean speed', value: `${avg.toFixed(2)} kn` },
            { label: 'Heading dispersion', value: `${Math.round(disp * 100)}%` },
            { label: 'Distance to asset', value: `${distNm.toFixed(2)} nm` },
            { label: 'Asset', value: asset.name },
          ],
          geometry: { type: 'loiter-area', center: track.pos, radiusNm: Math.max(spread, 0.3) },
        });
      }
    }

    // --- Repeat corridor transits -----------------------------------------
    const key = `${track.mmsi}:${asset.id}`;
    const state = memory.corridorState.get(key) ?? { inside: false, crossings: [] };
    if (inAlert && !state.inside) {
      state.inside = true;
      state.crossings.push(tNow);
    } else if (!inWatch && state.inside) {
      state.inside = false;
    }
    state.crossings = state.crossings.filter((t) => tNow - t < REPEAT_WINDOW_SEC);
    memory.corridorState.set(key, state);

    if (state.crossings.length >= REPEAT_MIN_CROSSINGS) {
      const spanHours = (tNow - state.crossings[0]) / 3600;
      out.push({
        id: `repeat:${track.mmsi}:${asset.id}`,
        kind: 'repeat-transit',
        category: 'behaviour',
        severity: Math.min(100, Math.round(40 + state.crossings.length * 6 + asset.criticality * 2 + flagBoost)),
        title: 'Repeated corridor transits',
        summary: `${state.crossings.length} crossings of ${asset.name} in ${spanHours.toFixed(1)} h`,
        mmsi: track.mmsi,
        assetId: asset.id,
        pos: track.pos,
        evidence: [
          { label: 'Crossings', value: `${state.crossings.length}` },
          { label: 'Observation window', value: `${spanHours.toFixed(1)} h` },
          { label: 'Asset', value: `${asset.name} (${asset.kind})` },
          { label: 'Vessel type', value: track.classLabel },
          { label: 'Declared destination', value: track.destination || 'none reported' },
        ],
      });
    }

    // --- Bare incursion ----------------------------------------------------
    if (inAlert && !claimed.has(track.mmsi) && track.sog < 5) {
      out.push({
        id: `incursion:${track.mmsi}:${asset.id}`,
        kind: 'corridor-incursion',
        category: 'behaviour',
        severity: Math.round(22 + proximity * 10 + asset.criticality),
        title: 'Slow contact in alert corridor',
        summary: `${track.sog.toFixed(1)} kn inside the ${asset.alertNm} nm corridor of ${asset.name}`,
        mmsi: track.mmsi,
        assetId: asset.id,
        pos: track.pos,
        evidence: [
          { label: 'Speed', value: `${track.sog.toFixed(1)} kn` },
          { label: 'Distance to asset', value: `${distNm.toFixed(2)} nm` },
          { label: 'Asset', value: asset.name },
        ],
      });
    }
  }

  out.push(...detectRendezvous(tNow, tracks, store, memory, nearestAsset));
  return out;
}

/**
 * Pairs of contacts holding close station at matched speed.
 * Dwell is accumulated across runs in engine memory - a rendezvous is defined
 * by how long it lasts, which no single pass can see.
 */
function detectRendezvous(tNow, tracks, store, memory, nearestAsset) {
  const out = [];
  const seen = new Set();

  for (const track of tracks) {
    if (!track.pos || track.sog > RENDEZVOUS_MAX_SOG) continue;
    for (const { track: other, distNm } of store.near(track.pos, RENDEZVOUS_RADIUS_NM, track)) {
      if (other.sog > RENDEZVOUS_MAX_SOG) continue;
      const key = [track.mmsi, other.mmsi].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);

      const state = memory.pairs.get(key) ?? { since: tNow, minDistNm: distNm };
      state.lastSeen = tNow;
      state.minDistNm = Math.min(state.minDistNm, distNm);
      memory.pairs.set(key, state);

      const dwell = tNow - state.since;
      if (dwell < RENDEZVOUS_MIN_DWELL_SEC) continue;

      const near = nearestAsset.get(track.mmsi);
      const speedDelta = Math.abs(track.sog - other.sog);
      const flagBoost = (ELEVATED_RISK_FLAGS.has(track.flag) ? 5 : 0)
        + (ELEVATED_RISK_FLAGS.has(other.flag) ? 5 : 0);

      out.push({
        id: `rdv:${key}`,
        kind: 'rendezvous',
        category: 'behaviour',
        severity: Math.min(100, Math.round(52 + Math.min(16, dwell / 600) + flagBoost)),
        title: 'Ship-to-ship rendezvous',
        summary: `${track.displayName} and ${other.displayName} holding ${state.minDistNm.toFixed(2)} nm for ${Math.round(dwell / 60)} min`,
        mmsi: track.mmsi,
        mmsis: [track.mmsi, other.mmsi],
        assetId: near && near.distNm < near.asset.watchNm ? near.asset.id : undefined,
        pos: track.pos,
        evidence: [
          { label: 'Dwell', value: `${Math.round(dwell / 60)} min` },
          { label: 'Closest approach', value: `${state.minDistNm.toFixed(2)} nm` },
          { label: 'Speed difference', value: `${speedDelta.toFixed(2)} kn` },
          { label: 'Contact A', value: `${track.displayName} (${track.flag}, ${track.classLabel})` },
          { label: 'Contact B', value: `${other.displayName} (${other.flag}, ${other.classLabel})` },
        ],
        geometry: { type: 'pair-link', a: track.pos, b: other.pos },
      });
    }
  }

  // Forget pairs that have separated, so a later meeting starts a fresh dwell.
  for (const [key, state] of memory.pairs) {
    if (tNow - state.lastSeen > 600) memory.pairs.delete(key);
  }
  return out;
}
