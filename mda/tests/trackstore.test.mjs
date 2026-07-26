import test from 'node:test';
import assert from 'node:assert/strict';

import { TrackStore } from '../js/core/trackstore.js';
import { flagFromMmsi, flagAbbr } from '../js/core/maritime.js';
import { normaliseReport } from '../js/sources/source.js';

const T0 = Date.UTC(2026, 2, 14, 6, 0, 0) / 1000;

const report = (over = {}) => ({
  mmsi: '265123456', lon: 19, lat: 57, sog: 12, cog: 180, navStatus: 0, t: T0, ...over,
});

test('ingest creates a track and folds in static data when it arrives', () => {
  const store = new TrackStore();
  const { track, isNew } = store.ingest(report());
  assert.ok(isNew);
  assert.equal(track.name, null, 'nameless until a static message arrives');
  assert.equal(track.displayName, 'MMSI 265123456');
  assert.equal(track.flag, 'Sweden');

  store.ingest(report({ t: T0 + 20, staticData: { name: 'SVEA STAR', vesselClass: 'cargo' } }));
  assert.equal(track.name, 'SVEA STAR');
  assert.equal(track.displayName, 'SVEA STAR');
  assert.equal(track.classLabel, 'Cargo');
  assert.equal(track.reportCount, 2);
});

test('a wide reporting gap is marked with the kinematics needed to dead reckon it', () => {
  const store = new TrackStore();
  store.ingest(report({ t: T0, sog: 12, cog: 200 }));
  store.ingest(report({ t: T0 + 30, lat: 56.9, sog: 12, cog: 200 }));
  const { track } = store.ingest(report({ t: T0 + 3000, lat: 56.2, lon: 18.8 }));

  const last = track.last;
  assert.ok(last.reacquired, 'gap flagged');
  assert.equal(last.gapSec, 2970);
  assert.equal(last.gapSog, 12, 'speed at loss retained');
  assert.equal(last.gapCog, 200, 'course at loss retained');
  assert.deepEqual(last.gapFrom, [19, 56.9]);
  assert.equal(track.gapCount, 1);
});

test('normal reporting intervals are not treated as gaps', () => {
  const store = new TrackStore();
  store.ingest(report({ t: T0 }));
  const { track } = store.ingest(report({ t: T0 + 170, lat: 56.95 }));
  assert.ok(!track.last.reacquired, '170 s is a slow reporter, not a gap');
  assert.equal(track.gapCount, 0);
});

test('history is capped and silence is measured from the last fix', () => {
  const store = new TrackStore({ maxHistory: 10 });
  for (let i = 0; i < 40; i++) store.ingest(report({ t: T0 + i * 20, lat: 57 - i * 0.001 }));
  const track = store.get('265123456');
  assert.equal(track.history.length, 10, 'ring buffer capped');
  assert.equal(track.reportCount, 40, 'count still reflects everything received');

  store.now = T0 + 40 * 20 + 600;
  assert.equal(track.silentFor(store.now), 620);
  assert.equal(store.silent(300).length, 1);
  assert.equal(store.silent(900).length, 0);
});

test('recent() windows history by time', () => {
  const store = new TrackStore();
  for (let i = 0; i < 100; i++) store.ingest(report({ t: T0 + i * 30 }));
  const track = store.get('265123456');
  const now = T0 + 99 * 30;
  assert.equal(track.recent(now, 300).length, 11, '300 s at 30 s cadence');
  assert.ok(track.recent(now, 1e9).length === 100, 'a wide window returns everything');
});

test('spatial queries respect bounds and radius', () => {
  const store = new TrackStore();
  store.ingest(report({ mmsi: '265111111', lon: 19, lat: 57 }));
  store.ingest(report({ mmsi: '265222222', lon: 19.01, lat: 57.001 }));
  store.ingest(report({ mmsi: '265333333', lon: 25, lat: 60 }));

  assert.equal(store.inBounds({ west: 18, east: 20, south: 56, north: 58 }).length, 2);
  const near = store.near([19, 57], 1, store.get('265111111'));
  assert.equal(near.length, 1);
  assert.equal(near[0].track.mmsi, '265222222');
});

test('prune drops contacts that have been silent too long', () => {
  const store = new TrackStore();
  store.ingest(report({ mmsi: '265111111', t: T0 }));
  store.ingest(report({ mmsi: '265222222', t: T0 + 7200 }));
  store.now = T0 + 7200;
  store.prune(3600);
  assert.equal(store.size, 1);
  assert.ok(store.get('265222222'));
});

test('flag resolution from MMSI', () => {
  assert.equal(flagFromMmsi('265123456'), 'Sweden');
  assert.equal(flagFromMmsi('636022847'), 'Liberia');
  assert.equal(flagFromMmsi('620419887'), 'Comoros');
  assert.equal(flagFromMmsi('999999999'), 'Unknown');
  assert.equal(flagAbbr('Comoros'), 'COM');
});

test('report normalisation rejects AIS not-available sentinels', () => {
  assert.equal(normaliseReport({ mmsi: '1', lon: 181, lat: 91, t: T0 }), null);
  assert.equal(normaliseReport({ mmsi: '1', lon: 'x', lat: 57, t: T0 }), null);
  assert.equal(normaliseReport({ mmsi: '1', lon: 19, lat: 200, t: T0 }), null);

  // 102.3 kn is the "speed not available" sentinel and must not become a speed.
  const r = normaliseReport({ mmsi: '1', lon: 19, lat: 57, sog: 102.3, cog: 400, t: T0 });
  assert.equal(r.sog, 0);
  assert.equal(r.cog, 40, 'course wraps into range');
  assert.equal(r.navStatus, 15, 'missing status becomes undefined');
});
