/**
 * Left rail: layer control, severity/category facets, asset register,
 * and the scenario inject library.
 *
 * Facets are click-to-filter and show live counts, so the rail doubles as the
 * summary of what the picture currently contains.
 */

import { el, render } from './dom.js';
import { LINEAR_ASSETS, ASSET_COLORS } from '../data/infrastructure.js';
import { SCENARIOS } from '../sources/scenarios.js';
import { SEVERITY_LEVELS, severityLevel } from '../analytics/engine.js';
import { CATEGORY_LABEL } from './format.js';

const LAYER_DEFS = [
  { key: 'coastline', label: 'Coastline' },
  { key: 'graticule', label: 'Graticule' },
  { key: 'corridors', label: 'Asset corridors', swatch: 'var(--asset-telecom)' },
  { key: 'assets', label: 'Asset centrelines', swatch: 'var(--asset-power)' },
  { key: 'contacts', label: 'AIS contacts' },
  { key: 'trails', label: 'Track history' },
  { key: 'findings', label: 'Finding overlays', swatch: 'var(--sev-high)' },
  { key: 'reachable', label: 'Reachable sets', swatch: 'var(--cat-dark)' },
  { key: 'labels', label: 'Contact labels' },
  { key: 'truth', label: 'Simulator ground truth', swatch: 'var(--ok)', hint: 'SIM' },
];

const CATEGORIES = ['dark', 'spoof', 'behaviour'];

export class Rail {
  constructor(root, deps) {
    this.root = root;
    Object.assign(this, deps);
    this.collapsed = new Set();
    this.build();
  }

  section(id, title, bodyNode, countNode) {
    const body = el('div.section-body', {}, bodyNode);
    const section = el('div.section', {},
      el('div.section-head.collapsible', {
        on: {
          click: () => {
            section.classList.toggle('collapsed');
            if (this.collapsed.has(id)) this.collapsed.delete(id);
            else this.collapsed.add(id);
          },
        },
      },
      el('span.chevron', { text: '▾' }),
      el('span', { text: title }),
      countNode ?? null),
      body);
    return section;
  }

  build() {
    // --- Layers ---
    const layerBody = el('div');
    for (const def of LAYER_DEFS) {
      const row = el('div.check', {
        on: {
          click: () => {
            this.state.layers[def.key] = !this.state.layers[def.key];
            row.classList.toggle('on', this.state.layers[def.key]);
          },
        },
      },
      el('span.box'),
      def.swatch ? el('span.swatch', { style: { background: def.swatch } }) : null,
      el('span', { text: def.label }),
      def.hint ? el('span.hint', { text: def.hint }) : null);
      row.classList.toggle('on', !!this.state.layers[def.key]);
      layerBody.appendChild(row);
    }

    // --- Severity facets ---
    this.severityBody = el('div');
    // --- Category facets ---
    this.categoryBody = el('div');
    // --- Assets ---
    this.assetBody = el('div');
    for (const asset of LINEAR_ASSETS) {
      this.assetBody.appendChild(el('div.listrow', {
        data: { assetId: asset.id },
        on: { click: () => this.onSelectAsset(asset) },
      },
      el('span.dot', { style: { background: ASSET_COLORS[asset.kind] } }),
      el('span.lr-main', { text: asset.name }),
      el('span.lr-meta', { text: `C${asset.criticality}` })));
    }

    // --- Scenarios ---
    const scenarioBody = el('div');
    for (const scenario of SCENARIOS) {
      scenarioBody.appendChild(el('div.scenario-row', {
        data: { scenarioId: scenario.id },
        on: { click: () => this.onSelectScenario(scenario) },
      },
      el('div.sr-top', {},
        el('span.sr-id', { text: scenario.id }),
        el('span.sr-title', { text: scenario.title })),
      el('div.sr-detects', { text: scenario.detects })));
    }

    this.assetCount = el('span.count');
    this.detCount = el('span.count');

    render(this.root,
      this.section('layers', 'Operating picture', layerBody),
      this.section('severity', 'Severity', this.severityBody, this.detCount),
      this.section('category', 'Finding type', this.categoryBody),
      this.section('assets', 'Protected assets', this.assetBody, this.assetCount),
      this.section('scenarios', 'Inject library', scenarioBody));

    this.assetCount.textContent = String(LINEAR_ASSETS.length);
  }

  /** Rebuild the facet bars from live detection counts. */
  update() {
    const active = this.engine.active();
    this.detCount.textContent = String(active.length);

    const sevCounts = Object.fromEntries(SEVERITY_LEVELS.map((l) => [l.key, 0]));
    const catCounts = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    for (const det of active) {
      sevCounts[severityLevel(det.severity).key]++;
      catCounts[det.category]++;
    }
    const maxSev = Math.max(1, ...Object.values(sevCounts));
    const maxCat = Math.max(1, ...Object.values(catCounts));

    render(this.severityBody, ...SEVERITY_LEVELS.map((level) => this.facet({
      key: level.key,
      label: level.label,
      count: sevCounts[level.key],
      max: maxSev,
      color: `var(--sev-${level.key})`,
      on: this.state.filters.severity[level.key],
      toggle: () => {
        this.state.filters.severity[level.key] = !this.state.filters.severity[level.key];
        this.state.syncFilterActive();
        this.update();
        this.onFilterChange?.();
      },
    })));

    render(this.categoryBody, ...CATEGORIES.map((cat) => this.facet({
      key: cat,
      label: CATEGORY_LABEL[cat],
      count: catCounts[cat],
      max: maxCat,
      color: `var(--cat-${cat})`,
      on: this.state.filters.category[cat],
      toggle: () => {
        this.state.filters.category[cat] = !this.state.filters.category[cat];
        this.state.syncFilterActive();
        this.update();
        this.onFilterChange?.();
      },
    })));

    // Reflect current selection in the asset and scenario lists.
    const sel = this.state.selection;
    for (const row of this.root.querySelectorAll('[data-asset-id]')) {
      row.classList.toggle('active', sel?.type === 'asset' && sel.id === row.dataset.assetId);
    }
    for (const row of this.root.querySelectorAll('[data-scenario-id]')) {
      row.classList.toggle('active', sel?.type === 'scenario' && sel.id === row.dataset.scenarioId);
    }
  }

  facet({ label, count, max, color, on, toggle }) {
    const node = el('div.facet', { on: { click: toggle } },
      el('span.fl', { text: label, style: { color } }),
      el('span.ftrack', {}, el('span.fbar', {
        style: { width: `${(count / max) * 100}%`, background: color },
      })),
      el('span.fn', { text: String(count) }));
    if (!on) node.classList.add('off');
    return node;
  }
}
