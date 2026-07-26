/**
 * Object inspector.
 *
 * One panel, four object types (contact, finding, asset, inject). Every object
 * shows its properties, why it scores the way it does, and what it links to -
 * and every link is clickable, so an analyst can pivot from a finding to the
 * contact to the asset it threatens without leaving the panel.
 */

import { el, render } from './dom.js';
import { formatZulu, formatDuration } from '../core/clock.js';
import { NAV_STATUS, VESSEL_CLASSES, ELEVATED_RISK_FLAGS } from '../core/maritime.js';
import { riskFactors } from '../analytics/scoring.js';
import { LINEAR_ASSETS, POINT_ASSETS, ASSET_COLORS } from '../data/infrastructure.js';
import { pointToPolylineNm, polylineLengthNm, distanceNm } from '../core/geo.js';
import { SCENARIOS, SCENARIO_BY_MMSI } from '../sources/scenarios.js';
import {
  severityKey, severityLabel, severityColor, kindLabel, latlon, CATEGORY_LABEL,
} from './format.js';

const ASSET_BY_ID = new Map([...LINEAR_ASSETS, ...POINT_ASSETS].map((a) => [a.id, a]));

export class Inspector {
  constructor(root, deps) {
    this.root = root;
    Object.assign(this, deps);
  }

  update() {
    const sel = this.state.selection;
    if (!sel) return this.renderEmpty();
    switch (sel.type) {
      case 'vessel': return this.renderVessel(this.store.get(sel.id));
      case 'detection': return this.renderDetection(this.engine.detections.get(sel.id));
      case 'asset': return this.renderAsset(ASSET_BY_ID.get(sel.id));
      case 'scenario': return this.renderScenario(SCENARIOS.find((s) => s.id === sel.id));
      default: return this.renderEmpty();
    }
  }

  renderEmpty() {
    render(this.root, el('div.insp-empty', {},
      el('div.ie-mark', { text: '◎' }),
      el('div', { text: 'No object selected' }),
      el('div', {
        style: { marginTop: '8px', fontSize: '10px' },
        text: 'Select a contact, finding, asset or inject to inspect it.',
      })));
  }

  // ── Shared fragments ───────────────────────────────────────────────────

  head(kicker, title, chips) {
    return el('div.insp-head', {},
      el('div.insp-kicker', { text: kicker }),
      el('div.insp-title', { text: title }),
      el('div.insp-chips', {}, ...chips.filter(Boolean)));
  }

  chip(text, cls = 'ghost') {
    return el('span', { class: `chip ${cls}`, text });
  }

  props(entries) {
    const dl = el('dl.props');
    for (const [label, value, muted] of entries) {
      if (value == null || value === '') continue;
      dl.appendChild(el('dt', { text: label }));
      dl.appendChild(el('dd', { class: muted ? 'muted' : '', text: String(value) }));
    }
    return dl;
  }

  sectionHead(title, count) {
    return el('div.section-head', {}, title, count != null ? el('span.count', { text: String(count) }) : null);
  }

  linkRow(icon, name, sub, target) {
    return el('div.link-row', { on: { click: () => this.onSelect(target) } },
      el('span.lk-icon', { text: icon }),
      el('span.lk-main', {}, el('div.lk-name', { text: name }), sub ? el('div.lk-sub', { text: sub }) : null),
      el('span.lk-go', { text: '›' }));
  }

  actions(...buttons) {
    return el('div.btn-row', {}, ...buttons.filter(Boolean));
  }

  // ── Contact ────────────────────────────────────────────────────────────

  renderVessel(track) {
    if (!track) return this.renderEmpty();
    const now = this.store.now;
    const factors = riskFactors(track, now);
    const nearest = this.nearestAsset(track);
    const scenario = SCENARIO_BY_MMSI.get(track.mmsi);
    const klass = VESSEL_CLASSES[track.vesselClass];

    const findings = [...track.detections.values()].sort((a, b) => b.severity - a.severity);
    const partners = new Set();
    for (const det of findings) {
      for (const m of det.mmsis ?? []) if (m !== track.mmsi) partners.add(m);
    }

    render(this.root,
      this.head('Contact · Vessel', track.displayName, [
        this.chip(track.flag, ELEVATED_RISK_FLAGS.has(track.flag) ? 'sev-high' : 'ghost'),
        this.chip(track.classLabel),
        track.dark ? this.chip('Dark', 'cat-dark') : null,
        scenario ? this.chip(scenario.id, 'cat-behaviour') : null,
      ]),

      this.riskBlock(track.risk ?? 0, factors),

      this.sectionHead('Identity'),
      this.props([
        ['MMSI', track.mmsi],
        ['IMO', track.imo ?? 'not reported', !track.imo],
        ['Call sign', track.callsign ?? 'not reported', !track.callsign],
        ['Flag state', track.flag],
        ['Type', track.classLabel],
        ['Length', track.lengthM ? `${track.lengthM} m` : null],
        ['Beam', track.beamM ? `${track.beamM} m` : null],
        ['Draught', track.draftM ? `${track.draftM} m` : null],
        ['Destination', track.destination || 'not reported', !track.destination],
      ]),

      this.sectionHead('Kinematics'),
      this.props([
        ['Position', latlon(track.pos[0], track.pos[1])],
        ['Speed', `${track.sog.toFixed(1)} kn`],
        ['Course', `${String(Math.round(track.cog)).padStart(3, '0')}°`],
        ['Heading', track.heading != null ? `${String(Math.round(track.heading)).padStart(3, '0')}°` : null],
        ['Nav status', NAV_STATUS[track.navStatus] ?? 'Undefined'],
        ['Service max', klass ? `${klass.maxSogKn} kn` : null],
      ]),

      this.sectionHead('Track quality'),
      this.props([
        ['First seen', formatZulu(track.firstSeenAt)],
        ['Last fix', `${formatZulu(track.lastSeenAt)} (${formatDuration(track.silentFor(now))} ago)`],
        ['Reports', String(track.reportCount)],
        ['AIS gaps', String(track.gapCount), track.gapCount === 0],
        ['Distance run', `${track.distanceRunNm.toFixed(1)} nm`],
      ]),

      this.sectionHead('Findings', findings.length),
      findings.length
        ? el('div', {}, ...findings.map((det) => this.linkRow(
          '⚑', det.title, `${severityLabel(det.severity)} · ${det.summary}`,
          { type: 'detection', id: det.id },
        )))
        : el('div.empty-note', { text: 'No active findings' }),

      this.sectionHead('Linked objects'),
      el('div', {},
        nearest ? this.linkRow('▬', nearest.asset.name,
          `Nearest asset · ${nearest.distNm.toFixed(2)} nm`,
          { type: 'asset', id: nearest.asset.id }) : null,
        ...[...partners].map((m) => {
          const other = this.store.get(m);
          return other ? this.linkRow('◈', other.displayName, `Associated contact · ${other.flag}`,
            { type: 'vessel', id: m }) : null;
        }),
        scenario ? this.linkRow('◇', scenario.title, `Inject ${scenario.id}`,
          { type: 'scenario', id: scenario.id }) : null),

      this.actions(
        el('button.btn.primary', { text: 'Centre on map', on: { click: () => this.onFocus(track.pos, 40) } }),
        el('button.btn', {
          text: this.state.followMmsi === track.mmsi ? 'Following' : 'Follow',
          class: this.state.followMmsi === track.mmsi ? 'primary' : '',
          on: {
            click: () => {
              this.state.followMmsi = this.state.followMmsi === track.mmsi ? null : track.mmsi;
              this.update();
            },
          },
        })));
  }

  riskBlock(risk, factors) {
    const color = severityColor(risk);
    return el('div.risk', {},
      el('div.risk-top', {},
        el('span.risk-val', { text: String(risk), style: { color } }),
        el('span.risk-max', { text: '/ 100' }),
        el('span.risk-label', { text: `${severityLabel(risk)} risk`, style: { color } })),
      el('div.risk-track', {}, el('div.risk-fill', { style: { width: `${risk}%`, background: color } })),
      factors.length
        ? el('div.risk-factors', {}, ...factors.map((f) => el('div.risk-factor', {},
          el('span.rf-label', { text: f.label }),
          el('span.rf-pts', { text: `+${f.points}` }),
          f.detail ? el('span.rf-detail', { text: f.detail }) : null)))
        : el('div.risk-factors', {}, el('span.rf-label', { text: 'No contributing factors' })));
  }

  // ── Finding ────────────────────────────────────────────────────────────

  renderDetection(det) {
    if (!det) return this.renderEmpty();
    const track = this.store.get(det.mmsi);
    const asset = ASSET_BY_ID.get(det.assetId);
    const scenario = track ? SCENARIO_BY_MMSI.get(track.mmsi) : null;

    render(this.root,
      this.head(`Finding · ${CATEGORY_LABEL[det.category]}`, det.title, [
        this.chip(`${severityLabel(det.severity)} ${det.severity}`, `sev-${severityKey(det.severity)}`),
        this.chip(kindLabel(det.kind), `cat-${det.category}`),
        det.state === 'closed' ? this.chip('Closed', 'closed') : null,
        det.acknowledged ? this.chip('Ack', 'ghost') : null,
      ]),

      el('div.narrative', { text: det.summary }),

      this.sectionHead('Evidence', det.evidence.length),
      el('div.evidence', {}, ...det.evidence.map((ev) => el('div.ev-row', {},
        el('div.ev-label', { text: ev.label }),
        el('div.ev-value', { text: ev.value })))),

      this.sectionHead('Provenance'),
      this.props([
        ['Raised', formatZulu(det.at)],
        ['Last updated', formatZulu(det.updatedAt)],
        ['Open for', formatDuration(det.updatedAt - det.at)],
        ['Detector', det.kind],
        ['Status', det.state === 'active' ? 'Active' : 'Closed'],
        ['Finding ID', det.id],
      ]),

      this.sectionHead('Linked objects'),
      el('div', {},
        ...(det.mmsis ?? [det.mmsi]).map((m) => {
          const t = this.store.get(m);
          return t ? this.linkRow('◈', t.displayName,
            `${t.flag} · ${t.classLabel} · MMSI ${m}`, { type: 'vessel', id: m }) : null;
        }),
        asset ? this.linkRow('▬', asset.name,
          asset.endpoints ?? asset.kind, { type: 'asset', id: asset.id }) : null,
        scenario ? this.linkRow('◇', scenario.title, `Inject ${scenario.id}`,
          { type: 'scenario', id: scenario.id }) : null),

      this.actions(
        el('button.btn.primary', { text: 'Centre on map', on: { click: () => this.onFocus(det.pos, 50) } }),
        el('button.btn', {
          text: det.acknowledged ? 'Acknowledged' : 'Acknowledge',
          disabled: det.acknowledged,
          on: { click: () => { this.engine.acknowledge(det.id); this.update(); } },
        })));
  }

  // ── Asset ──────────────────────────────────────────────────────────────

  renderAsset(asset) {
    if (!asset) return this.renderEmpty();
    const isLinear = !!asset.route;
    const findings = this.engine.active()
      .filter((d) => d.assetId === asset.id)
      .sort((a, b) => b.severity - a.severity);

    const inCorridor = isLinear ? this.store.all().filter((t) => {
      if (!t.pos) return false;
      return pointToPolylineNm(t.pos, asset.route).distNm < asset.watchNm;
    }).sort((a, b) => (b.risk ?? 0) - (a.risk ?? 0)) : [];

    render(this.root,
      this.head(`Asset · ${asset.kind}`, asset.name, [
        this.chip(asset.kind, 'ghost'),
        isLinear ? this.chip(`Criticality ${asset.criticality}`, asset.criticality >= 5 ? 'sev-high' : 'ghost') : null,
        findings.length ? this.chip(`${findings.length} finding${findings.length > 1 ? 's' : ''}`, 'sev-medium') : null,
      ]),

      this.sectionHead('Asset record'),
      this.props(isLinear ? [
        ['Operator', asset.operator],
        ['Endpoints', asset.endpoints],
        ['Route length', `${polylineLengthNm(asset.route).toFixed(0)} nm`],
        ['Alert corridor', `± ${asset.alertNm} nm`],
        ['Watch corridor', `± ${asset.watchNm} nm`],
        ['Criticality', `${asset.criticality} of 5`],
        ['Waypoints', String(asset.route.length)],
      ] : [
        ['Type', asset.kind],
        ['Position', latlon(asset.pos[0], asset.pos[1])],
        ['Watch radius', `${asset.watchNm} nm`],
      ]),

      this.sectionHead('Active findings', findings.length),
      findings.length
        ? el('div', {}, ...findings.map((det) => this.linkRow('⚑', det.title,
          `${severityLabel(det.severity)} · ${this.store.get(det.mmsi)?.displayName ?? det.mmsi}`,
          { type: 'detection', id: det.id })))
        : el('div.empty-note', { text: 'No active findings on this asset' }),

      isLinear ? this.sectionHead('Contacts in watch corridor', inCorridor.length) : null,
      isLinear ? (inCorridor.length
        ? el('div', {}, ...inCorridor.slice(0, 12).map((t) => this.linkRow('◈', t.displayName,
          `${t.flag} · ${t.sog.toFixed(1)} kn · ${pointToPolylineNm(t.pos, asset.route).distNm.toFixed(2)} nm off`,
          { type: 'vessel', id: t.mmsi })))
        : el('div.empty-note', { text: 'Corridor clear' })) : null,

      this.actions(el('button.btn.primary', {
        text: 'Frame asset',
        on: {
          click: () => {
            const pos = isLinear ? asset.route[Math.floor(asset.route.length / 2)] : asset.pos;
            const width = isLinear ? Math.max(40, polylineLengthNm(asset.route) * 1.4) : 20;
            this.onFocus(pos, width);
          },
        },
      })));
  }

  // ── Inject ─────────────────────────────────────────────────────────────

  renderScenario(scenario) {
    if (!scenario) return this.renderEmpty();
    const vessels = scenario.vessels.map((v) => this.store.get(v.mmsi)).filter(Boolean);
    const mmsis = new Set(scenario.vessels.map((v) => v.mmsi));
    const findings = this.engine.all()
      .filter((d) => (d.mmsis ?? [d.mmsi]).some((m) => mmsis.has(m)))
      .sort((a, b) => b.severity - a.severity);
    const elapsed = this.store.now - this.state.startEpochSec;

    render(this.root,
      this.head('Inject · Scripted scenario', scenario.title, [
        this.chip(scenario.id, 'cat-behaviour'),
        this.chip(elapsed >= scenario.startsAt ? 'Running' : 'Pending',
          elapsed >= scenario.startsAt ? 'sev-medium' : 'ghost'),
      ]),

      el('div.narrative', { text: scenario.narrative }),

      this.sectionHead('Inject parameters'),
      this.props([
        ['Exercises', scenario.detects],
        ['Begins at', `T+${Math.round(scenario.startsAt / 60)} min`],
        ['Status', elapsed >= scenario.startsAt
          ? `Running for ${formatDuration(elapsed - scenario.startsAt)}`
          : `Starts in ${formatDuration(scenario.startsAt - elapsed)}`],
        ['Contacts', String(scenario.vessels.length)],
      ]),

      this.sectionHead('Contacts', vessels.length),
      el('div', {}, ...vessels.map((t) => this.linkRow('◈', t.displayName,
        `${t.flag} · ${t.classLabel} · risk ${t.risk ?? 0}`, { type: 'vessel', id: t.mmsi }))),

      this.sectionHead('Findings raised', findings.length),
      findings.length
        ? el('div', {}, ...findings.map((det) => this.linkRow('⚑', det.title,
          `${severityLabel(det.severity)} · ${det.state}`, { type: 'detection', id: det.id })))
        : el('div.empty-note', { text: 'No findings raised yet' }),

      this.actions(el('button.btn.primary', {
        text: 'Jump to inject',
        on: { click: () => this.onFocus(scenario.focus, scenario.focusZoomNm) },
      })));
  }

  nearestAsset(track) {
    if (!track.pos) return null;
    let best = null;
    for (const asset of LINEAR_ASSETS) {
      const r = pointToPolylineNm(track.pos, asset.route);
      if (!best || r.distNm < best.distNm) best = { asset, distNm: r.distNm };
    }
    for (const asset of POINT_ASSETS) {
      const d = distanceNm(track.pos, asset.pos);
      if (!best || d < best.distNm) best = { asset, distNm: d };
    }
    return best;
  }
}

export { ASSET_COLORS };
