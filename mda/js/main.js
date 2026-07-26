/**
 * Console bootstrap and frame loop.
 *
 * Wires a source, the track store, the detection engine and the panels
 * together, then runs one loop: advance time, ingest, analyse, draw.
 *
 * URL parameters
 *   ?source=aisstream&aisKey=KEY   run against a live feed instead of the simulator
 *   ?seed=12345                    reseed the simulator
 *   ?rate=60                       initial time compression
 *   ?contacts=220                  background traffic volume
 */

import { TrackStore } from './core/trackstore.js';
import { SimClock, formatZulu } from './core/clock.js';
import { SimulatedAisSource } from './sources/simulator.js';
import { AisStreamSource } from './sources/aisstream.js';
import { DetectionEngine, severityLevel } from './analytics/engine.js';
import { AOR } from './data/coastline.js';
import { SCENARIOS } from './sources/scenarios.js';

import { MapView } from './ui/map.js';
import { Rail } from './ui/rail.js';
import { Dock } from './ui/dock.js';
import { Inspector } from './ui/inspector.js';
import { Timeline } from './ui/timeline.js';
import { Omnibox } from './ui/omnibox.js';
import { latlon } from './ui/format.js';
import { $ } from './ui/dom.js';

const params = new URLSearchParams(location.search);

/** Fixed simulation epoch so a walkthrough always reads the same clock. */
const START_EPOCH = Date.UTC(2026, 2, 14, 6, 0, 0) / 1000;
/** Simulation seconds between analytics passes. */
const ANALYTICS_INTERVAL_SEC = 30;
/** Real milliseconds between DOM panel refreshes - the map redraws every frame. */
const PANEL_INTERVAL_MS = 250;

// ── Application state ────────────────────────────────────────────────────

const state = {
  startEpochSec: START_EPOCH,
  layers: {
    coastline: true, graticule: true, corridors: true, assets: true,
    contacts: true, trails: true, findings: true, reachable: true,
    labels: true, truth: false,
  },
  filters: {
    severity: { critical: true, high: true, medium: true, low: true, info: true },
    category: { dark: true, spoof: true, behaviour: true },
  },
  filterActive: false,
  selection: null,
  followMmsi: null,

  /** True when any facet is switched off, which dims unmatched contacts. */
  syncFilterActive() {
    this.filterActive = Object.values(this.filters.severity).some((v) => !v)
      || Object.values(this.filters.category).some((v) => !v);
  },

  passesFilter(det) {
    return this.filters.severity[severityLevel(det.severity).key]
      && this.filters.category[det.category];
  },
};

// ── Core services ────────────────────────────────────────────────────────

const store = new TrackStore();
const engine = new DetectionEngine({ store });

const useLive = params.get('source') === 'aisstream' && params.get('aisKey');
const source = useLive
  ? new AisStreamSource({ apiKey: params.get('aisKey') })
  : new SimulatedAisSource({
    startEpochSec: START_EPOCH,
    seed: Number(params.get('seed')) || undefined,
    backgroundVessels: Number(params.get('contacts')) || undefined,
  });

const clock = new SimClock({
  startEpochSec: useLive ? Date.now() / 1000 : START_EPOCH,
  stepSec: 10,
  rate: Number(params.get('rate')) || (useLive ? 1 : 60),
});
if (useLive) state.startEpochSec = clock.startEpochSec;

source.onReports = (reports) => {
  for (const report of reports) store.ingest(report);
};

// ── Panels ───────────────────────────────────────────────────────────────

const select = (selection) => {
  state.selection = selection;
  inspector.update();
  rail.update();
  dock.update();
};

const focusOn = (pos, widthNm) => {
  if (!pos) return;
  map.focus(pos, widthNm);
};

const deps = { store, engine, state, source };

const map = new MapView($('#map'), deps);
map.onSelect = (hit) => select(hit ? { type: 'vessel', id: hit.mmsi } : null);
map.onHover = (hit, x, y) => paintTooltip(hit, x, y);
map.resetView();

const rail = new Rail($('#rail'), deps);
rail.onSelectAsset = (asset) => { select({ type: 'asset', id: asset.id }); };
rail.onSelectScenario = (scenario) => {
  select({ type: 'scenario', id: scenario.id });
  // Frame where the inject's vessel actually is now, falling back to the
  // scripted focus point before it has been acquired. A scenario an hour into
  // its run is nowhere near where it started.
  const live = scenario.vessels.map((v) => store.get(v.mmsi)?.pos).find(Boolean);
  focusOn(live ?? scenario.focus, scenario.focusZoomNm);
};
rail.onFilterChange = () => dock.update();

const dock = new Dock($('#dock'), deps);
dock.onSelect = select;

const inspector = new Inspector($('#inspector'), deps);
inspector.onSelect = select;
inspector.onFocus = focusOn;

const timeline = new Timeline($('#timeline-canvas'), deps);
timeline.onSelect = select;

// eslint-disable-next-line no-new -- the omnibox owns its own listeners
new Omnibox($('#search'), $('#search-results'), { ...deps, onSelect: select });

inspector.update();

// ── Map tooltip ──────────────────────────────────────────────────────────

const tip = $('#map-tip');

function paintTooltip(hit, x, y) {
  if (!hit) { tip.style.display = 'none'; return; }
  const t = hit.track;
  const top = t.topDetection();
  tip.innerHTML = '';
  const name = document.createElement('div');
  name.className = 'tt-name';
  name.textContent = t.displayName;
  tip.appendChild(name);
  const rows = [
    `${t.flag} · ${t.classLabel}`,
    `${t.sog.toFixed(1)} kn / ${String(Math.round(t.cog)).padStart(3, '0')}°`,
    latlon(t.pos[0], t.pos[1]),
    top ? `⚑ ${top.title}` : null,
  ].filter(Boolean);
  for (const text of rows) {
    const row = document.createElement('div');
    row.className = 'tt-row';
    row.textContent = text;
    tip.appendChild(row);
  }
  tip.style.display = 'block';
  // Flip the tooltip when it would run off the right or bottom edge.
  const wrap = $('#map-wrap').getBoundingClientRect();
  const box = tip.getBoundingClientRect();
  tip.style.left = `${x + 14 + box.width > wrap.width ? x - box.width - 12 : x + 14}px`;
  tip.style.top = `${y + 12 + box.height > wrap.height ? y - box.height - 10 : y + 12}px`;
}

// ── Transport ────────────────────────────────────────────────────────────

const transport = $('#transport');

function paintTransport() {
  for (const btn of transport.querySelectorAll('button')) {
    if (btn.dataset.rate) btn.classList.toggle('active', Number(btn.dataset.rate) === clock.rate);
    else btn.textContent = clock.running ? '❚❚' : '▶';
  }
}

transport.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.dataset.action === 'playpause') clock.toggle();
  else clock.setRate(Number(btn.dataset.rate));
  paintTransport();
});

$('.map-tools').addEventListener('click', (e) => {
  const action = e.target.closest('button')?.dataset.action;
  if (action === 'zoom-in') map.zoomBy(0.6);
  if (action === 'zoom-out') map.zoomBy(-0.6);
  if (action === 'fit') map.resetView();
});

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === ' ') { e.preventDefault(); clock.toggle(); paintTransport(); }
  if (e.key === 'f' || e.key === 'F') map.resetView();
  if (e.key === 'Escape') select(null);
  if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
  if (e.key === 'g' || e.key === 'G') {
    state.layers.truth = !state.layers.truth;
    rail.build();
    rail.update();
  }
});

window.addEventListener('resize', () => {
  map.resize();
  timeline.resize();
});

// ── Status bar ───────────────────────────────────────────────────────────

const els = {
  clock: $('#clock'),
  srcLed: $('#src-led'),
  srcLabel: $('#src-label'),
  srcDetail: $('#src-detail'),
  contacts: $('#st-contacts'),
  messages: $('#st-messages'),
  findings: $('#st-findings'),
  analytics: $('#st-analytics'),
  cursor: $('#st-cursor'),
  readout: $('#map-readout'),
  scaleText: $('#scale-text'),
  scaleBar: $('#scale-bar'),
};

source.onStatus = (status) => {
  els.srcLed.className = `led ${status.state}`;
  els.srcLabel.textContent = `${source.name} · ${status.label}`;
  els.srcDetail.textContent = status.detail ?? '—';
};

function paintStatus() {
  const active = engine.active();
  const counts = engine.severityCounts();
  els.clock.textContent = formatZulu(clock.now);
  els.contacts.textContent = String(store.size);
  els.messages.textContent = (source.messageCount ?? 0).toLocaleString('en-GB');
  els.findings.textContent = `${active.length} (${counts.critical} crit / ${counts.high} high)`;
  els.analytics.textContent = `pass ${engine.runCount} · ${ANALYTICS_INTERVAL_SEC}s cadence`;

  const c = map.cursor;
  const cursorText = c ? latlon(c[0], c[1]) : '—';
  els.cursor.textContent = cursorText;
  els.readout.textContent = `${cursorText}   ZOOM ${map.zoom.toFixed(1)}`;

  const scale = map.scaleBar();
  els.scaleText.textContent = `${scale.nm} nm`;
  els.scaleBar.style.width = `${scale.px}px`;
}

// ── Frame loop ───────────────────────────────────────────────────────────

let lastFrame = performance.now();
let lastAnalytics = clock.now;
let lastPanel = 0;

function frame(now) {
  const dt = now - lastFrame;
  lastFrame = now;

  const steps = clock.advance(dt);
  if (source.isLive) {
    // A live feed owns the clock; the sim clock just follows wall time.
    clock.now = Date.now() / 1000;
  } else {
    for (const t of steps) source.step(t);
  }
  store.now = clock.now;

  if (clock.now - lastAnalytics >= ANALYTICS_INTERVAL_SEC) {
    engine.run(clock.now);
    lastAnalytics = clock.now;
  }

  if (state.followMmsi) {
    const followed = store.get(state.followMmsi);
    if (followed?.pos) map.center = [...followed.pos];
  }

  map.draw();

  if (now - lastPanel > PANEL_INTERVAL_MS) {
    lastPanel = now;
    timeline.draw();
    rail.update();
    dock.update();
    inspector.update();
    paintStatus();
  }

  requestAnimationFrame(frame);
}

// ── Start ────────────────────────────────────────────────────────────────

await source.start();
state.syncFilterActive();
paintTransport();

// Warm the picture up so the console opens on an established plot rather than
// an empty sea: run the first stretch of simulation before the first paint.
if (!source.isLive) {
  const warmupSec = Number(params.get('warmup') ?? 1800);
  for (let t = clock.now + clock.stepSec; t <= START_EPOCH + warmupSec; t += clock.stepSec) {
    source.step(t);
    clock.now = t;
    store.now = t;
    if (t - lastAnalytics >= ANALYTICS_INTERVAL_SEC) {
      engine.run(t);
      lastAnalytics = t;
    }
  }
}

// Open on the most serious thing on the board rather than an empty inspector,
// so the console starts a walkthrough already pointing at something.
// Prefer a finding the detectors are still re-emitting, so the console does not
// open on something that closes seconds later.
const opening = engine.active()
  .filter((d) => clock.now - d.updatedAt < ANALYTICS_INTERVAL_SEC * 3)
  .sort((a, b) => b.severity - a.severity)[0]
  ?? engine.active().sort((a, b) => b.severity - a.severity)[0];
if (opening) select({ type: 'detection', id: opening.id });

rail.update();
dock.update();
paintStatus();
requestAnimationFrame(frame);

// Expose the running services for console-driven inspection during a demo.
Object.assign(window, { store, engine, clock, source, map, state, SCENARIOS, AOR });
