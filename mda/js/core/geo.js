/**
 * Spherical geodesy helpers.
 *
 * Positions are `[lon, lat]` in degrees throughout the app. Distances are in
 * nautical miles, speeds in knots, bearings in degrees true. A sphere is
 * accurate enough at Baltic scale - worst case error against WGS84 over a
 * 600 nm leg is well under the AIS position noise we are modelling.
 */

export const EARTH_RADIUS_NM = 3440.065;
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export const toRad = (deg) => deg * D2R;
export const toDeg = (rad) => rad * R2D;

/** Wrap to [0, 360). */
export function normalizeBearing(deg) {
  const d = deg % 360;
  return d < 0 ? d + 360 : d;
}

/** Smallest signed difference b - a, in (-180, 180]. */
export function bearingDelta(a, b) {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Great-circle distance in nautical miles. */
export function distanceNm(a, b) {
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const dLat = lat2 - lat1;
  const dLon = toRad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_NM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial great-circle bearing from a to b, degrees true. */
export function bearingTo(a, b) {
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const dLon = toRad(b[0] - a[0]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return normalizeBearing(toDeg(Math.atan2(y, x)));
}

/** Point reached from `origin` on `bearing` after `distNm`. */
export function destination(origin, bearing, distNm) {
  const d = distNm / EARTH_RADIUS_NM;
  const brg = toRad(bearing);
  const lat1 = toRad(origin[1]);
  const lon1 = toRad(origin[0]);
  const sinLat = Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg);
  const lat2 = Math.asin(Math.min(1, Math.max(-1, sinLat)));
  const lon2 = lon1 + Math.atan2(
    Math.sin(brg) * Math.sin(d) * Math.cos(lat1),
    Math.cos(d) - Math.sin(lat1) * sinLat,
  );
  return [((toDeg(lon2) + 540) % 360) - 180, toDeg(lat2)];
}

/**
 * Local equirectangular projection about `ref`, in nautical miles.
 * Cheap and accurate over the tens-of-miles spans the detectors work at.
 */
export function toLocalNm(p, ref) {
  const kx = 60 * Math.cos(toRad(ref[1]));
  return [(p[0] - ref[0]) * kx, (p[1] - ref[1]) * 60];
}

/** Inverse of {@link toLocalNm}. */
export function fromLocalNm(xy, ref) {
  const kx = 60 * Math.cos(toRad(ref[1]));
  return [ref[0] + xy[0] / kx, ref[1] + xy[1] / 60];
}

/**
 * Distance from p to segment a-b.
 * @returns {{distNm: number, t: number, closest: [number, number]}}
 *   `t` is the normalised position of the foot of the perpendicular on a-b.
 */
export function pointToSegmentNm(p, a, b) {
  // The local frame is anchored on `p`, not on the segment. Anchoring on an
  // endpoint applies that endpoint's longitude scale to the whole calculation,
  // which over a one-degree leg biases the result by a bit over 1% - and this
  // is the function every corridor-proximity decision runs through.
  const ref = p;
  const [ax, ay] = toLocalNm(a, ref);
  const [bx, by] = toLocalNm(b, ref);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + dx * t;
  const cy = ay + dy * t;
  return { distNm: Math.hypot(cx, cy), t, closest: fromLocalNm([cx, cy], ref) };
}

/**
 * Distance from p to the nearest point on a polyline.
 * @returns {{distNm: number, segment: number, closest: [number, number]}}
 */
export function pointToPolylineNm(p, route) {
  let best = { distNm: Infinity, segment: -1, closest: route[0] };
  for (let i = 0; i < route.length - 1; i++) {
    const r = pointToSegmentNm(p, route[i], route[i + 1]);
    if (r.distNm < best.distNm) best = { distNm: r.distNm, segment: i, closest: r.closest };
  }
  return best;
}

/** Total length of a polyline in nautical miles. */
export function polylineLengthNm(route) {
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) total += distanceNm(route[i], route[i + 1]);
  return total;
}

/**
 * Closest point of approach between two contacts holding course and speed.
 * @returns {{timeSec: number, distNm: number}} `timeSec` is 0 if they are
 *   already diverging, i.e. CPA is in the past.
 */
export function cpa(a, b) {
  const ref = a.pos;
  const [ax, ay] = [0, 0];
  const [bx, by] = toLocalNm(b.pos, ref);
  // Velocity in nm/hour, x = east, y = north.
  const av = [a.sog * Math.sin(toRad(a.cog)), a.sog * Math.cos(toRad(a.cog))];
  const bv = [b.sog * Math.sin(toRad(b.cog)), b.sog * Math.cos(toRad(b.cog))];
  const rx = bx - ax;
  const ry = by - ay;
  const vx = bv[0] - av[0];
  const vy = bv[1] - av[1];
  const vv = vx * vx + vy * vy;
  if (vv < 1e-9) return { timeSec: 0, distNm: Math.hypot(rx, ry) };
  const tHours = Math.max(0, -(rx * vx + ry * vy) / vv);
  const dx = rx + vx * tHours;
  const dy = ry + vy * tHours;
  return { timeSec: tHours * 3600, distNm: Math.hypot(dx, dy) };
}

/**
 * Circular mean and dispersion of a set of bearings.
 * @returns {{mean: number, dispersion: number}} `dispersion` is 0 for a
 *   perfectly steady course and approaches 1 for uniformly scattered headings.
 */
export function bearingStats(bearings) {
  if (!bearings.length) return { mean: 0, dispersion: 0 };
  let sx = 0;
  let sy = 0;
  for (const b of bearings) {
    sx += Math.cos(toRad(b));
    sy += Math.sin(toRad(b));
  }
  const r = Math.hypot(sx, sy) / bearings.length;
  return { mean: normalizeBearing(toDeg(Math.atan2(sy, sx))), dispersion: 1 - r };
}

/**
 * Least-squares circle fit (Kasa) over positions, in the local nm frame.
 *
 * A GPS spoof that walks a victim around a synthetic circle produces a very
 * low `rmse` relative to `radiusNm`; genuine manoeuvring does not.
 *
 * @returns {{center: [number, number], radiusNm: number, rmse: number} | null}
 */
export function fitCircle(points) {
  if (points.length < 6) return null;
  const ref = points[0];
  const pts = points.map((p) => toLocalNm(p, ref));
  let sx = 0;
  let sy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; }
  const mx = sx / pts.length;
  const my = sy / pts.length;

  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx;
    const v = y - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v;
    suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const c1 = (suuu + suvv) / 2;
  const c2 = (svvv + svuu) / 2;
  const uc = (c1 * svv - c2 * suv) / det;
  const vc = (c2 * suu - c1 * suv) / det;
  const cx = uc + mx;
  const cy = vc + my;
  const radiusNm = Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length);

  let sse = 0;
  for (const [x, y] of pts) sse += (Math.hypot(x - cx, y - cy) - radiusNm) ** 2;
  return {
    center: fromLocalNm([cx, cy], ref),
    radiusNm,
    rmse: Math.sqrt(sse / pts.length),
  };
}

/** Axis-aligned bounds of a set of positions. */
export function bounds(points) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [x, y] of points) {
    if (x < west) west = x;
    if (x > east) east = x;
    if (y < south) south = y;
    if (y > north) north = y;
  }
  return { west, south, east, north };
}

/** Radius in nm of the smallest circle about the centroid covering `points`. */
export function spreadNm(points) {
  if (points.length < 2) return 0;
  const ref = points[0];
  const local = points.map((p) => toLocalNm(p, ref));
  const cx = local.reduce((s, p) => s + p[0], 0) / local.length;
  const cy = local.reduce((s, p) => s + p[1], 0) / local.length;
  return Math.max(...local.map(([x, y]) => Math.hypot(x - cx, y - cy)));
}

/** Even-odd containment test against a flat [lon, lat, ...] ring. */
export function pointInFlatRing(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i];
    const yi = ring[i + 1];
    const xj = ring[j];
    const yj = ring[j + 1];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
