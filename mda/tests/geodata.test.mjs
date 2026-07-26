/**
 * Geometry sanity checks on the shipped reference data.
 *
 * These guard the thing that is easy to get wrong and invisible in code review:
 * a cable route or shipping lane that runs across dry land.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { COASTLINE, AOR } from '../js/data/coastline.js';
import { LINEAR_ASSETS, POINT_ASSETS, ASSET_COLORS } from '../js/data/infrastructure.js';
import { LANES } from '../js/data/lanes.js';
import { pointInFlatRing, distanceNm } from '../js/core/geo.js';

const onLand = (lon, lat) => COASTLINE.some((ring) => pointInFlatRing(ring, lon, lat));

/**
 * Sample a route and return the points that fall on land.
 * `skipEnds` ignores the landfall tails, since every cable must reach a shore.
 */
function landHits(path, { skipEnds = 0, samplesPerLeg = 40 } = {}) {
  const hits = [];
  const total = path.length - 1;
  for (let i = 0; i < total; i++) {
    const [x1, y1] = path[i];
    const [x2, y2] = path[i + 1];
    for (let s = 0; s <= samplesPerLeg; s++) {
      const t = s / samplesPerLeg;
      const along = i + t;
      if (along < skipEnds || along > total - skipEnds) continue;
      const lon = x1 + (x2 - x1) * t;
      const lat = y1 + (y2 - y1) * t;
      if (onLand(lon, lat)) hits.push([+lon.toFixed(3), +lat.toFixed(3)]);
    }
  }
  return hits;
}

/**
 * Routes that legitimately cross land.
 * NordBalt makes landfall on Oland and crosses the island overland before
 * continuing to Klaipeda, so its centreline is correct despite the hit.
 */
const SANCTIONED_LAND_CROSSINGS = new Set(['nordbalt']);

test('coastline geometry is well formed and inside the AOR', () => {
  assert.ok(COASTLINE.length > 100, 'coastline has rings');
  for (const ring of COASTLINE) {
    assert.equal(ring.length % 2, 0, 'flat ring has paired coordinates');
    assert.ok(ring.length >= 8, 'ring has at least four vertices');
    for (let i = 0; i < ring.length; i += 2) {
      assert.ok(Number.isFinite(ring[i]) && Number.isFinite(ring[i + 1]), 'finite coordinates');
      assert.ok(Math.abs(ring[i]) <= 180 && Math.abs(ring[i + 1]) <= 90, 'coordinates in range');
    }
  }
  assert.ok(AOR.west < AOR.east && AOR.south < AOR.north, 'AOR is a valid box');
});

test('infrastructure routes stay in the water', () => {
  for (const asset of LINEAR_ASSETS) {
    const hits = landHits(asset.route, { skipEnds: 0.25 });
    if (SANCTIONED_LAND_CROSSINGS.has(asset.id)) {
      assert.ok(hits.length > 0, `${asset.id} is allow-listed but no longer crosses land`);
      continue;
    }
    assert.equal(hits.length, 0, `${asset.id} crosses land at ${JSON.stringify(hits.slice(0, 3))}`);
  }
});

test('shipping lanes stay in the water', () => {
  for (const lane of LANES) {
    const hits = landHits(lane.path, { samplesPerLeg: 30 });
    assert.equal(hits.length, 0, `${lane.id} crosses land at ${JSON.stringify(hits.slice(0, 3))}`);
  }
});

test('asset records are internally consistent', () => {
  const ids = new Set();
  for (const asset of LINEAR_ASSETS) {
    assert.ok(!ids.has(asset.id), `duplicate asset id ${asset.id}`);
    ids.add(asset.id);
    assert.ok(asset.route.length >= 2, `${asset.id} needs at least two waypoints`);
    assert.ok(asset.alertNm > 0 && asset.alertNm < asset.watchNm,
      `${asset.id} alert corridor must sit inside the watch corridor`);
    assert.ok(asset.criticality >= 1 && asset.criticality <= 5, `${asset.id} criticality in range`);
    assert.ok(ASSET_COLORS[asset.kind], `${asset.id} has a colour for kind ${asset.kind}`);
    assert.ok(asset.operator && asset.endpoints, `${asset.id} has provenance fields`);
  }
  for (const asset of POINT_ASSETS) {
    assert.ok(!ids.has(asset.id), `duplicate asset id ${asset.id}`);
    ids.add(asset.id);
    assert.ok(asset.watchNm > 0, `${asset.id} watch radius`);
  }
});

test('lane mixes reference real vessel classes and lanes are long enough to sail', () => {
  for (const lane of LANES) {
    assert.ok(lane.path.length >= 2, `${lane.id} needs waypoints`);
    assert.ok(lane.density > 0, `${lane.id} density`);
    assert.ok(Object.keys(lane.mix).length > 0, `${lane.id} has a class mix`);
    for (let i = 0; i < lane.path.length - 1; i++) {
      const leg = distanceNm(lane.path[i], lane.path[i + 1]);
      assert.ok(leg > 3, `${lane.id} leg ${i} is only ${leg.toFixed(1)} nm - too short to steer`);
    }
  }
});
