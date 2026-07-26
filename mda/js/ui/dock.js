/**
 * Bottom dock: the tabular view of the same objects the map shows.
 *
 * Two tabs over one selection model - clicking a row anywhere in the console
 * selects the object everywhere, which is the whole point of an object-centric
 * workspace.
 */

import { el, render, clear } from './dom.js';
import { formatTime, formatDuration } from '../core/clock.js';
import { flagAbbr } from '../core/maritime.js';
import { severityKey, severityLabel, kindLabel, latlon } from './format.js';
import { LINEAR_ASSETS } from '../data/infrastructure.js';

const ASSET_NAME = new Map(LINEAR_ASSETS.map((a) => [a.id, a.name]));

/** @type {Record<string, {key: string, label: string, cls?: string, width?: string}[]>} */
const COLUMNS = {
  detections: [
    { key: 'severity', label: 'Sev', width: '58px' },
    { key: 'at', label: 'Raised', width: '62px' },
    { key: 'kind', label: 'Finding', width: '116px' },
    { key: 'contact', label: 'Contact', width: '150px' },
    { key: 'flag', label: 'Flag', width: '44px' },
    { key: 'asset', label: 'Asset', width: '130px' },
    { key: 'summary', label: 'Assessment' },
  ],
  contacts: [
    { key: 'risk', label: 'Risk', width: '52px' },
    { key: 'name', label: 'Contact', width: '160px' },
    { key: 'mmsi', label: 'MMSI', width: '84px' },
    { key: 'flag', label: 'Flag', width: '46px' },
    { key: 'class', label: 'Type', width: '96px' },
    { key: 'sog', label: 'SOG', width: '56px' },
    { key: 'cog', label: 'COG', width: '48px' },
    { key: 'pos', label: 'Position', width: '150px' },
    { key: 'age', label: 'Last fix', width: '64px' },
    { key: 'findings', label: 'Findings' },
  ],
};

export class Dock {
  constructor(root, deps) {
    this.root = root;
    Object.assign(this, deps);
    this.tab = 'detections';
    this.sort = { detections: { key: 'severity', dir: -1 }, contacts: { key: 'risk', dir: -1 } };
    this.build();
  }

  build() {
    this.tabsEl = el('div.dock-tabs');
    this.bodyEl = el('div.dock-body');
    this.counts = {};

    for (const [id, label] of [['detections', 'Findings'], ['contacts', 'Contacts']]) {
      const count = el('span.tab-count', { text: '0' });
      this.counts[id] = count;
      const tab = el('button.dock-tab', {
        data: { tab: id },
        on: { click: () => { this.tab = id; this.update(true); } },
      }, label, count);
      this.tabsEl.appendChild(tab);
    }

    this.showClosed = false;
    const closedToggle = el('button.btn', {
      style: { flex: 'none', padding: '0 8px' },
      text: 'Show closed',
      on: {
        click: () => {
          this.showClosed = !this.showClosed;
          closedToggle.classList.toggle('primary', this.showClosed);
          this.update(true);
        },
      },
    });
    this.tabsEl.appendChild(el('div.dock-actions', {}, closedToggle));

    render(this.root, this.tabsEl, this.bodyEl);
    this.update(true);
  }

  header(tab) {
    const sort = this.sort[tab];
    return el('thead', {}, el('tr', {}, ...COLUMNS[tab].map((col) => el('th', {
      style: col.width ? { width: col.width } : {},
      class: sort.key === col.key ? 'sorted' : '',
      on: {
        click: () => {
          if (sort.key === col.key) sort.dir *= -1;
          else { sort.key = col.key; sort.dir = -1; }
          this.update(true);
        },
      },
    }, col.label, sort.key === col.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''))));
  }

  update(rebuild = false) {
    const active = this.engine.active();
    this.counts.detections.textContent = String(active.length);
    this.counts.contacts.textContent = String(this.store.size);
    for (const tab of this.tabsEl.querySelectorAll('.dock-tab')) {
      tab.classList.toggle('active', tab.dataset.tab === this.tab);
    }
    // The tables are rebuilt wholesale rather than diffed: at these row counts
    // it is well under a millisecond and keeps the code honest.
    if (this.tab === 'detections') this.renderDetections();
    else this.renderContacts();
  }

  renderDetections() {
    const rows = this.engine.all()
      .filter((d) => (this.showClosed || d.state === 'active') && this.state.passesFilter(d))
      .sort(this.comparator('detections', (d, key) => {
        switch (key) {
          case 'severity': return d.severity;
          case 'at': return d.at;
          case 'kind': return kindLabel(d.kind);
          case 'contact': return this.store.get(d.mmsi)?.displayName ?? d.mmsi;
          case 'flag': return this.store.get(d.mmsi)?.flag ?? '';
          case 'asset': return ASSET_NAME.get(d.assetId) ?? '';
          default: return d.summary;
        }
      }));

    if (!rows.length) {
      render(this.bodyEl, el('div.empty-note', { text: 'No findings match the current filter.' }));
      return;
    }

    const sel = this.state.selection;
    const tbody = el('tbody');
    for (const det of rows) {
      const track = this.store.get(det.mmsi);
      const tr = el('tr', {
        class: sel?.type === 'detection' && sel.id === det.id ? 'selected' : '',
        on: { click: () => this.onSelect({ type: 'detection', id: det.id }) },
      },
      el('td', {}, el('span', {
        class: `chip sev-${severityKey(det.severity)}`,
        text: `${severityLabel(det.severity).slice(0, 4)} ${det.severity}`,
      })),
      el('td.mono', { text: formatTime(det.at) }),
      el('td', {}, el('span', { class: `chip cat-${det.category}`, text: kindLabel(det.kind) })),
      el('td.name', { text: track?.displayName ?? det.mmsi, title: det.mmsi }),
      el('td.mono', { text: track ? flagAbbr(track.flag) : '' }),
      el('td.mono', { text: ASSET_NAME.get(det.assetId) ?? '—' }),
      el('td.muted', { text: det.summary, title: det.summary }));
      if (det.state === 'closed') tr.style.opacity = '0.5';
      tbody.appendChild(tr);
    }
    render(this.bodyEl, el('table.grid', {}, this.header('detections'), tbody));
  }

  renderContacts() {
    const now = this.store.now;
    const tracks = this.store.all().filter((t) => {
      if (!t.pos) return false;
      if (!this.state.filterActive) return true;
      // When a facet filter is on, the contact list narrows to contacts that
      // still carry a matching finding.
      return [...t.detections.values()].some((d) => this.state.passesFilter(d));
    });

    const rows = tracks.sort(this.comparator('contacts', (t, key) => {
      switch (key) {
        case 'risk': return t.risk ?? 0;
        case 'name': return t.displayName;
        case 'mmsi': return t.mmsi;
        case 'flag': return t.flag;
        case 'class': return t.classLabel;
        case 'sog': return t.sog;
        case 'cog': return t.cog;
        case 'age': return -t.lastSeenAt;
        case 'findings': return t.detections.size;
        default: return t.pos?.[1] ?? 0;
      }
    })).slice(0, 400);

    if (!rows.length) {
      render(this.bodyEl, el('div.empty-note', { text: 'No contacts match the current filter.' }));
      return;
    }

    const sel = this.state.selection;
    const tbody = el('tbody');
    for (const t of rows) {
      const top = t.topDetection();
      tbody.appendChild(el('tr', {
        class: sel?.type === 'vessel' && sel.id === t.mmsi ? 'selected' : '',
        on: { click: () => this.onSelect({ type: 'vessel', id: t.mmsi }) },
      },
      el('td', {}, el('span', {
        class: `chip sev-${severityKey(t.risk ?? 0)}`,
        text: String(t.risk ?? 0),
      })),
      el('td.name', { text: t.displayName }),
      el('td.mono', { text: t.mmsi }),
      el('td.mono', { text: flagAbbr(t.flag), title: t.flag }),
      el('td.muted', { text: t.classLabel }),
      el('td.num', { text: t.sog.toFixed(1) }),
      el('td.num', { text: String(Math.round(t.cog)).padStart(3, '0') }),
      el('td.mono', { text: latlon(t.pos[0], t.pos[1]) }),
      el('td.mono', {
        text: t.dark ? `DARK ${formatDuration(t.silentFor(now))}` : formatDuration(t.silentFor(now)),
        style: t.dark ? { color: 'var(--cat-dark)' } : {},
      }),
      el('td.muted', { text: top ? `${kindLabel(top.kind)}${t.detections.size > 1 ? ` +${t.detections.size - 1}` : ''}` : '—' })));
    }
    render(this.bodyEl, el('table.grid', {}, this.header('contacts'), tbody));
  }

  comparator(tab, accessor) {
    const { key, dir } = this.sort[tab];
    return (a, b) => {
      const va = accessor(a, key);
      const vb = accessor(b, key);
      if (va === vb) return 0;
      if (typeof va === 'string' || typeof vb === 'string') {
        return String(va).localeCompare(String(vb)) * dir;
      }
      return (va < vb ? -1 : 1) * dir;
    };
  }

  focusTab(tab) {
    this.tab = tab;
    this.update(true);
  }
}

export { clear };
