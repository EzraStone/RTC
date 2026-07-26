import test from 'node:test';
import assert from 'node:assert/strict';

import {
  distanceNm, bearingTo, destination, pointToSegmentNm, pointToPolylineNm,
  polylineLengthNm, cpa, bearingStats, fitCircle, spreadNm, bearingDelta,
  normalizeBearing, toLocalNm, fromLocalNm,
} from '../js/core/geo.js';

const close = (actual, expected, tol, msg) => assert.ok(
  Math.abs(actual - expected) <= tol,
  `${msg ?? 'value'}: expected ${expected} ± ${tol}, got ${actual}`,
);

test('one degree of latitude is one degree of arc', () => {
  close(distanceNm([0, 0], [0, 1]), 60.04, 0.05, 'equatorial degree');
  close(distanceNm([20, 56], [20, 57]), 60.04, 0.05, 'Baltic degree');
});

test('longitude compresses with latitude', () => {
  const atEquator = distanceNm([0, 0], [1, 0]);
  const atSixty = distanceNm([20, 60], [21, 60]);
  close(atSixty / atEquator, Math.cos((60 * Math.PI) / 180), 0.002, 'cosine ratio');
});

test('destination and distance are inverses', () => {
  const origin = [19.5, 57.2];
  for (const bearing of [0, 45, 137, 219, 305, 359]) {
    for (const dist of [0.5, 12, 240]) {
      const there = destination(origin, bearing, dist);
      close(distanceNm(origin, there), dist, dist * 1e-6 + 1e-6, `distance on ${bearing}°`);
      close(bearingDelta(bearingTo(origin, there), bearing), 0, 1e-6, `bearing on ${bearing}°`);
    }
  }
});

test('bearings normalise and subtract on the shortest arc', () => {
  assert.equal(normalizeBearing(-90), 270);
  assert.equal(normalizeBearing(450), 90);
  close(bearingDelta(350, 10), 20, 1e-9, 'wrap forward');
  close(bearingDelta(10, 350), -20, 1e-9, 'wrap backward');
  close(bearingDelta(0, 180), 180, 1e-9, 'antipodal');
});

test('local frame round-trips', () => {
  const ref = [24, 59.5];
  const p = [24.31, 59.62];
  const back = fromLocalNm(toLocalNm(p, ref), ref);
  close(back[0], p[0], 1e-9, 'lon');
  close(back[1], p[1], 1e-9, 'lat');
});

test('point-to-segment finds the perpendicular foot and clamps to the ends', () => {
  const a = [20, 56];
  const b = [20, 57];
  // 3 nm due east of the midpoint.
  const mid = [20, 56.5];
  const off = destination(mid, 90, 3);
  const r = pointToSegmentNm(off, a, b);
  close(r.distNm, 3, 0.01, 'perpendicular distance');
  close(r.t, 0.5, 0.01, 'foot at the midpoint');

  // Beyond the far end, the nearest point is the endpoint itself.
  const past = destination(b, 0, 10);
  const clamped = pointToSegmentNm(past, a, b);
  close(clamped.distNm, 10, 0.02, 'clamped distance');
  assert.equal(clamped.t, 1);
});

test('point-to-polyline picks the nearest leg', () => {
  const route = [[20, 56], [20, 57], [21, 57]];
  const near = destination([20.5, 57], 180, 2);
  const r = pointToPolylineNm(near, route);
  close(r.distNm, 2, 0.02, 'distance to second leg');
  assert.equal(r.segment, 1);
  close(polylineLengthNm(route), 60.04 + distanceNm([20, 57], [21, 57]), 0.05, 'total length');
});

test('closest point of approach', () => {
  // A steams north; B is 10 nm east steaming west. They converge.
  const a = { pos: [20, 56], cog: 0, sog: 10 };
  const b = { pos: destination([20, 56], 90, 10), cog: 270, sog: 10 };
  const r = cpa(a, b);
  assert.ok(r.timeSec > 0, 'CPA is in the future');
  assert.ok(r.distNm < 10, `CPA ${r.distNm} closer than current separation`);

  // Parallel courses never converge; CPA distance is the current separation.
  const parallel = cpa(
    { pos: [20, 56], cog: 0, sog: 10 },
    { pos: destination([20, 56], 90, 5), cog: 0, sog: 10 },
  );
  close(parallel.distNm, 5, 0.05, 'parallel separation');
});

test('bearing dispersion separates steady courses from scattered ones', () => {
  close(bearingStats([90, 90, 90]).dispersion, 0, 1e-9, 'steady');
  close(bearingStats([90, 90, 90]).mean, 90, 1e-9, 'mean course');
  assert.ok(bearingStats([0, 90, 180, 270]).dispersion > 0.99, 'uniformly scattered');
  // A 50 degree yaw - the anchor-drag regime - is a small dispersion, which is
  // why the drag detector must not gate on a large one.
  const yaw = [];
  for (let d = -25; d <= 25; d += 2) yaw.push(normalizeBearing(180 + d));
  const dispersion = bearingStats(yaw).dispersion;
  assert.ok(dispersion > 0.02 && dispersion < 0.2, `50° yaw dispersion was ${dispersion}`);
});

test('circle fit recovers a synthetic circle and rejects a straight line', () => {
  const centre = [15, 55.5];
  const points = [];
  for (let a = 0; a < 360; a += 12) points.push(destination(centre, a, 1.8));
  const fit = fitCircle(points);
  assert.ok(fit, 'fit returned');
  close(fit.radiusNm, 1.8, 0.01, 'radius');
  close(distanceNm(fit.center, centre), 0, 0.01, 'centre');
  assert.ok(fit.rmse / fit.radiusNm < 0.01, `residual ${fit.rmse}`);

  const line = [];
  for (let i = 0; i < 20; i++) line.push(destination(centre, 45, i));
  const lineFit = fitCircle(line);
  // A straight line either fails to fit or fits a huge, badly-conditioned circle.
  assert.ok(!lineFit || lineFit.radiusNm > 100, 'straight line is not a circle');
});

test('spread measures the containing radius', () => {
  const centre = [19, 57];
  const points = [0, 90, 180, 270].map((b) => destination(centre, b, 0.5));
  close(spreadNm(points), 0.5, 0.01, 'containing radius');
  assert.equal(spreadNm([[19, 57]]), 0);
});
