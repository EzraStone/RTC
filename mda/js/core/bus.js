/**
 * Minimal synchronous pub/sub.
 *
 * The panels never reach into each other - they publish and subscribe here,
 * so the map, inspector, table and timeline stay independently replaceable.
 */
export class Bus {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this.handlers = new Map();
  }

  /**
   * @param {string} topic
   * @param {Function} fn
   * @returns {() => void} unsubscribe
   */
  on(topic, fn) {
    if (!this.handlers.has(topic)) this.handlers.set(topic, new Set());
    this.handlers.get(topic).add(fn);
    return () => this.handlers.get(topic)?.delete(fn);
  }

  emit(topic, payload) {
    const set = this.handlers.get(topic);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (err) {
        // A broken panel must not take down the ingest loop.
        console.error(`[bus] handler failed for "${topic}"`, err);
      }
    }
  }
}

export const TOPIC = {
  TICK: 'sim:tick',
  REPORTS: 'sim:reports',
  DETECTIONS: 'analytics:detections',
  SELECT: 'ui:select',
  HOVER: 'ui:hover',
  FILTER: 'ui:filter',
  FOCUS: 'ui:focus',
  VIEWPORT: 'ui:viewport',
  STATUS: 'ui:status',
};
