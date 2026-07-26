/** Headless simulation harness shared by the detection tests. */

import { TrackStore } from '../js/core/trackstore.js';
import { SimulatedAisSource } from '../js/sources/simulator.js';
import { DetectionEngine } from '../js/analytics/engine.js';

export const START_EPOCH = Date.UTC(2026, 2, 14, 6, 0, 0) / 1000;
const STEP_SEC = 10;
const ANALYTICS_INTERVAL_SEC = 30;

/**
 * Run the simulator for `hours` and collect every finding raised at any point,
 * not merely those still open at the end - a detector that fires correctly and
 * then closes has still done its job.
 *
 * @returns {{store: TrackStore, engine: DetectionEngine, source: SimulatedAisSource,
 *            raised: Map<string, object>, endsAt: number}}
 */
export async function runSimulation({ hours = 3, seed, backgroundVessels } = {}) {
  const store = new TrackStore();
  const engine = new DetectionEngine({ store });
  const source = new SimulatedAisSource({ startEpochSec: START_EPOCH, seed, backgroundVessels });
  source.onReports = (reports) => {
    for (const report of reports) store.ingest(report);
  };
  await source.start();

  const raised = new Map();
  let lastAnalytics = START_EPOCH;
  const endsAt = START_EPOCH + hours * 3600;

  for (let t = START_EPOCH + STEP_SEC; t <= endsAt; t += STEP_SEC) {
    source.step(t);
    store.now = t;
    if (t - lastAnalytics >= ANALYTICS_INTERVAL_SEC) {
      engine.run(t);
      for (const det of engine.all()) {
        const prev = raised.get(det.id);
        raised.set(det.id, {
          id: det.id,
          kind: det.kind,
          category: det.category,
          mmsi: det.mmsi,
          mmsis: det.mmsis,
          assetId: det.assetId,
          peakSeverity: Math.max(prev?.peakSeverity ?? 0, det.severity),
        });
      }
      lastAnalytics = t;
    }
  }

  return { store, engine, source, raised, endsAt };
}

/** Findings involving any of the given MMSIs. */
export function findingsFor(raised, mmsis) {
  const set = new Set(mmsis);
  return [...raised.values()].filter((d) => (d.mmsis ?? [d.mmsi]).some((m) => set.has(m)));
}
