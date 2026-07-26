/** Presentation formatting. Keeps units and precision consistent across panels. */

import { severityLevel } from '../analytics/engine.js';

export const nm = (v, digits = 1) => `${v.toFixed(digits)} nm`;
export const kn = (v, digits = 1) => `${v.toFixed(digits)} kn`;
export const deg = (v) => `${String(Math.round(v)).padStart(3, '0')}°`;

/** `56.348N 019.860E` - the fixed-width form used in dense tables. */
export function latlon(lon, lat) {
  const la = `${Math.abs(lat).toFixed(3).padStart(6, '0')}${lat >= 0 ? 'N' : 'S'}`;
  const lo = `${Math.abs(lon).toFixed(3).padStart(7, '0')}${lon >= 0 ? 'E' : 'W'}`;
  return `${la} ${lo}`;
}

export const severityKey = (severity) => severityLevel(severity).key;
export const severityLabel = (severity) => severityLevel(severity).label;

const SEVERITY_COLORS = {
  critical: '#ff5c5c',
  high: '#ff8c46',
  medium: '#f2b134',
  low: '#d7c94a',
  info: '#8a9ba8',
};

export const severityColor = (severity) => SEVERITY_COLORS[severityKey(severity)];

export const CATEGORY_LABEL = {
  dark: 'Dark vessel',
  spoof: 'Spoofing',
  behaviour: 'Behavioural',
};

/** Neutral contact colour - unflagged traffic stays deliberately quiet. */
export const CONTACT_NEUTRAL = '#67818f';

/** Contact colour on the map: flagged contacts take their severity colour. */
export function contactColor(track) {
  const top = track.topDetection();
  if (top) return severityColor(top.severity);
  if (track.dark) return '#ad99ff';
  return CONTACT_NEUTRAL;
}

/** Short kind label for chips and table cells. */
export const KIND_LABEL = {
  'ais-gap': 'AIS gap',
  reacquired: 'Reacquired',
  'duplicate-mmsi': 'Duplicate MMSI',
  'impossible-jump': 'Position jump',
  'gnss-circle': 'GNSS spoof',
  'implausible-sog': 'Implausible SOG',
  'status-inconsistency': 'Status conflict',
  'anchor-drag': 'Anchor drag',
  loiter: 'Loiter',
  rendezvous: 'Rendezvous',
  'repeat-transit': 'Repeat transit',
  'corridor-incursion': 'Incursion',
};

export const kindLabel = (kind) => KIND_LABEL[kind] ?? kind;
