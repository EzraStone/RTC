/**
 * Contact risk scoring.
 *
 * A single number per contact for sorting and colouring, built so it is always
 * explainable: {@link riskFactors} returns the exact contributions behind the
 * score, and the inspector shows them. An unexplainable score is not usable as
 * evidence and analysts learn to ignore it.
 *
 * The dominant term is the worst active detection. Additional findings add
 * with diminishing returns rather than summing, so three medium findings never
 * outrank one critical.
 */

import { ELEVATED_RISK_FLAGS } from '../core/maritime.js';

/**
 * @typedef {object} RiskFactor
 * @property {string} label
 * @property {number} points
 * @property {string} [detail]
 */

/**
 * @param {import('../core/trackstore.js').Track} track
 * @param {number} tNow
 * @returns {RiskFactor[]}
 */
export function riskFactors(track, tNow) {
  /** @type {RiskFactor[]} */
  const factors = [];

  const dets = [...track.detections.values()].sort((a, b) => b.severity - a.severity);
  if (dets.length) {
    factors.push({
      label: 'Primary finding',
      points: dets[0].severity,
      detail: dets[0].title,
    });
    // Each further finding contributes half as much as the one before it.
    let weight = 0.28;
    for (const det of dets.slice(1, 5)) {
      factors.push({
        label: 'Corroborating finding',
        points: Math.round(det.severity * weight),
        detail: det.title,
      });
      weight *= 0.5;
    }
  }

  if (ELEVATED_RISK_FLAGS.has(track.flag)) {
    factors.push({
      label: 'Registry',
      points: 6,
      detail: `${track.flag} - registry associated with sanctions-evasion tonnage`,
    });
  }

  if (track.gapCount > 0) {
    factors.push({
      label: 'Transmission history',
      points: Math.min(12, track.gapCount * 5),
      detail: `${track.gapCount} AIS gap${track.gapCount > 1 ? 's' : ''} this session`,
    });
  }

  if (!track.name || !track.vesselClass) {
    factors.push({
      label: 'Incomplete static data',
      points: 5,
      detail: 'No ship-static message received',
    });
  }

  if (track.dark) {
    factors.push({
      label: 'Currently dark',
      points: 8,
      detail: `Silent for ${Math.round(track.silentFor(tNow) / 60)} min`,
    });
  }

  return factors;
}

/**
 * @param {import('../core/trackstore.js').Track} track
 * @param {number} tNow
 * @returns {number} 0-100
 */
export function scoreTrack(track, tNow) {
  const total = riskFactors(track, tNow).reduce((sum, f) => sum + f.points, 0);
  return Math.max(0, Math.min(100, Math.round(total)));
}
