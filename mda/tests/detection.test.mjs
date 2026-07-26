/**
 * End-to-end detector tests.
 *
 * Each scripted inject exists to exercise one detector, so the contract is:
 * run the simulation, and every inject must produce the finding it was built
 * to produce - without burying it in false positives from routine traffic.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { SCENARIOS } from '../js/sources/scenarios.js';
import { runSimulation, findingsFor } from './harness.mjs';

/** The finding each inject must raise. */
const EXPECTED = {
  'DARK-01': ['ais-gap', 'reacquired'],
  'DRAG-01': ['anchor-drag'],
  'LOIT-01': ['loiter'],
  'SPOOF-01': ['impossible-jump'],
  'SPOOF-02': ['duplicate-mmsi'],
  'SPOOF-03': ['gnss-circle'],
  'RDV-01': ['rendezvous'],
  'REPEAT-01': ['repeat-transit'],
};

/** Findings a background vessel should essentially never produce. */
const HIGH_CONFIDENCE_KINDS = new Set(['gnss-circle', 'duplicate-mmsi', 'anchor-drag']);

const run = await runSimulation({ hours: 3 });
const scenarioMmsis = new Set(SCENARIOS.flatMap((s) => s.vessels.map((v) => v.mmsi)));

test('simulation produces a populated picture', () => {
  assert.ok(run.store.size > 180, `only ${run.store.size} contacts`);
  assert.ok(run.source.messageCount > 50_000, `only ${run.source.messageCount} messages`);
  assert.ok(run.raised.size > 0, 'no findings at all');
});

for (const scenario of SCENARIOS) {
  test(`${scenario.id} raises ${EXPECTED[scenario.id].join(' + ')}`, () => {
    const mmsis = scenario.vessels.map((v) => v.mmsi);
    const found = findingsFor(run.raised, mmsis);
    const kinds = new Set(found.map((d) => d.kind));
    for (const expected of EXPECTED[scenario.id]) {
      assert.ok(kinds.has(expected),
        `${scenario.id} did not raise "${expected}"; raised [${[...kinds].join(', ') || 'nothing'}]`);
    }
    const peak = Math.max(...found.map((d) => d.peakSeverity));
    assert.ok(peak >= 55, `${scenario.id} peaked at severity ${peak}, too low to surface`);
  });
}

test('every inject is anchored to the asset it threatens where one applies', () => {
  // The two injects that are purely about identity are not asset-specific.
  const assetless = new Set(['SPOOF-02']);
  for (const scenario of SCENARIOS) {
    if (assetless.has(scenario.id)) continue;
    const found = findingsFor(run.raised, scenario.vessels.map((v) => v.mmsi));
    assert.ok(found.some((d) => d.assetId), `${scenario.id} raised no asset-linked finding`);
  }
});

test('routine traffic does not generate high-confidence findings', () => {
  const falsePositives = [...run.raised.values()].filter((d) => {
    const involved = d.mmsis ?? [d.mmsi];
    if (involved.some((m) => scenarioMmsis.has(m))) return false;
    return HIGH_CONFIDENCE_KINDS.has(d.kind);
  });
  assert.equal(falsePositives.length, 0,
    `background traffic produced ${falsePositives.length} high-confidence findings: `
    + JSON.stringify(falsePositives.map((d) => `${d.kind}/${d.mmsi}`)));
});

test('total alert volume stays reviewable', () => {
  // A board an analyst cannot read is a failed detector, however correct.
  assert.ok(run.raised.size < 40,
    `${run.raised.size} findings over 3 hours is more than a watch can triage`);
});

test('the simulation is deterministic for a given seed', async () => {
  const a = await runSimulation({ hours: 1, seed: 4242, backgroundVessels: 60 });
  const b = await runSimulation({ hours: 1, seed: 4242, backgroundVessels: 60 });
  assert.deepEqual([...a.raised.keys()].sort(), [...b.raised.keys()].sort());
  assert.deepEqual(
    a.store.all().map((t) => `${t.mmsi}:${t.pos.map((n) => n.toFixed(5)).join(',')}`).sort(),
    b.store.all().map((t) => `${t.mmsi}:${t.pos.map((n) => n.toFixed(5)).join(',')}`).sort(),
  );
});

test('MMSIs are unique across the simulated fleet', () => {
  const seen = new Set();
  for (const vessel of run.source.vessels) {
    // The duplicate-MMSI inject shares one identity on purpose.
    if (vessel.mmsi === '273811450') continue;
    assert.ok(!seen.has(vessel.mmsi), `duplicate MMSI ${vessel.mmsi} generated for background traffic`);
    seen.add(vessel.mmsi);
  }
});
