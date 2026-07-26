/**
 * Search across every object type in the workspace.
 *
 * Contacts match on name, MMSI, call sign, IMO and flag; assets on name and
 * operator; findings on title and summary. Results are typed, so hitting
 * Enter on any of them selects the right kind of object.
 */

import { el, render, clear } from './dom.js';
import { LINEAR_ASSETS, POINT_ASSETS } from '../data/infrastructure.js';
import { SCENARIOS } from '../sources/scenarios.js';
import { kindLabel, severityLabel } from './format.js';

const MAX_RESULTS = 9;

export class Omnibox {
  constructor(input, results, deps) {
    this.input = input;
    this.results = results;
    Object.assign(this, deps);
    this.items = [];
    this.cursor = 0;

    input.addEventListener('input', () => this.search());
    input.addEventListener('focus', () => this.search());
    input.addEventListener('blur', () => setTimeout(() => clear(this.results), 140));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { this.input.value = ''; clear(this.results); this.input.blur(); }
      if (!this.items.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); this.cursor = (this.cursor + 1) % this.items.length; this.paint(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); this.cursor = (this.cursor - 1 + this.items.length) % this.items.length; this.paint(); }
      if (e.key === 'Enter') { e.preventDefault(); this.choose(this.items[this.cursor]); }
    });
  }

  search() {
    const q = this.input.value.trim().toLowerCase();
    this.cursor = 0;
    if (q.length < 2) { this.items = []; clear(this.results); return; }

    const found = [];

    for (const track of this.store.all()) {
      const haystack = [track.name, track.mmsi, track.callsign, track.imo, track.flag]
        .filter(Boolean).join(' ').toLowerCase();
      if (haystack.includes(q)) {
        found.push({
          type: 'vessel',
          id: track.mmsi,
          name: track.displayName,
          meta: `${track.flag} · ${track.mmsi}`,
          rank: (track.risk ?? 0) + (track.name?.toLowerCase().startsWith(q) ? 50 : 0),
        });
      }
    }

    for (const asset of [...LINEAR_ASSETS, ...POINT_ASSETS]) {
      if (`${asset.name} ${asset.operator ?? ''}`.toLowerCase().includes(q)) {
        found.push({ type: 'asset', id: asset.id, name: asset.name, meta: `Asset · ${asset.kind}`, rank: 40 });
      }
    }

    for (const det of this.engine.active()) {
      if (`${det.title} ${det.summary}`.toLowerCase().includes(q)) {
        found.push({
          type: 'detection',
          id: det.id,
          name: det.title,
          meta: `${severityLabel(det.severity)} · ${kindLabel(det.kind)}`,
          rank: det.severity,
        });
      }
    }

    for (const scenario of SCENARIOS) {
      if (`${scenario.id} ${scenario.title} ${scenario.detects}`.toLowerCase().includes(q)) {
        found.push({ type: 'scenario', id: scenario.id, name: scenario.title, meta: `Inject · ${scenario.id}`, rank: 45 });
      }
    }

    this.items = found.sort((a, b) => b.rank - a.rank).slice(0, MAX_RESULTS);
    this.paint();
  }

  paint() {
    render(this.results, ...this.items.map((item, i) => el('div.omnibox-item', {
      class: i === this.cursor ? 'active' : '',
      on: { mousedown: (e) => { e.preventDefault(); this.choose(item); } },
    },
    el('span.oi-name', { text: item.name }),
    el('span.oi-meta', { text: item.meta }))));
  }

  choose(item) {
    if (!item) return;
    this.onSelect({ type: item.type, id: item.id });
    this.input.value = '';
    clear(this.results);
    this.input.blur();
  }
}
