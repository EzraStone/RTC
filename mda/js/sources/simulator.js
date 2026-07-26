/**
 * Baltic traffic simulator.
 *
 * Generates a plausible AIS picture for the AOR: background merchant traffic on
 * real-ish lanes, plus the scripted anomalies in `scenarios.js`.
 *
 * The important modelling decision is that every vessel has a **true** state and
 * a **reported** state. Normal vessels report where they are. Spoofing scenarios
 * break that link, so the console sees exactly what a real operator would see -
 * a broadcast that lies - and the detectors have to earn the finding from the
 * broadcast alone.
 */

import { AisSource } from './source.js';
import { Rng } from '../core/rng.js';
import { destination, bearingTo, distanceNm, bearingDelta, normalizeBearing, toRad } from '../core/geo.js';
import { VESSEL_CLASSES, MID } from '../core/maritime.js';
import { LANES } from '../data/lanes.js';
import { SCENARIOS } from './scenarios.js';

const NAME_HEADS = [
  'NORDIC', 'BALTIC', 'AURORA', 'POLAR', 'ATLANTIC', 'NEPTUNE', 'ORION',
  'SIRIUS', 'GRAN', 'FINN', 'VIKING', 'SAGA', 'HANSA', 'AMBER', 'VEGA',
  'CORAL', 'FALCON', 'ISOLDE', 'MERCUR', 'THETIS', 'ODIN', 'FREYA',
  'LUMEN', 'SVEA', 'KAROLA', 'BOREAS', 'PETRA', 'ANTARES',
];
const NAME_TAILS = [
  'TRADER', 'SPIRIT', 'STAR', 'PIONEER', 'VOYAGER', 'EXPRESS', 'CARRIER',
  'HORIZON', 'MARINER', 'BRIDGE', 'ENDEAVOUR', 'STRAIT', 'HARRIER',
  'SOVEREIGN', 'MERIDIAN', 'PROVIDER', 'LEADER', 'CHALLENGER', 'ARROW',
];
const PORTS = [
  'GDANSK', 'KLAIPEDA', 'RIGA', 'TALLINN', 'HELSINKI', 'KOTKA', 'STOCKHOLM',
  'GAVLE', 'LULEA', 'ROSTOCK', 'GDYNIA', 'VENTSPILS', 'TURKU', 'SZCZECIN',
  'KALMAR', 'AARHUS', 'LUBECK', 'PRIMORSK', 'SKAW', 'KIEL',
];

/** Flags weighted towards what actually moves through the Baltic. */
const BACKGROUND_FLAGS = [
  'Panama', 'Panama', 'Liberia', 'Liberia', 'Malta', 'Malta', 'Cyprus',
  'Marshall Islands', 'Netherlands', 'Germany', 'Denmark', 'Sweden', 'Finland',
  'Estonia', 'Latvia', 'Lithuania', 'Poland', 'Russia', 'Norway',
  'Antigua & Barbuda', 'Bahamas', 'Gibraltar', 'St Vincent',
];

/** Reverse index so a chosen flag can be given a valid MMSI prefix. */
const MID_BY_FLAG = (() => {
  const m = new Map();
  for (const [mid, flag] of Object.entries(MID)) {
    if (!m.has(flag)) m.set(flag, []);
    m.get(flag).push(Number(mid));
  }
  return m;
})();

/** Rate of turn a hull can sustain, degrees per second. */
function maxRotDegPerSec(cls) {
  const len = VESSEL_CLASSES[cls]?.lengthM[1] ?? 150;
  return len > 200 ? 0.35 : len > 120 ? 0.6 : len > 60 ? 1.1 : 2.0;
}

class SimVessel {
  constructor(spec, rng) {
    Object.assign(this, spec);
    this.rng = rng;
    this.mode = spec.mode ?? 'transit';
    this.txOn = true;
    this.divertDeg = 0;
    this.spoof = null;
    this.scriptIdx = 0;
    this.script = (spec.script ?? []).slice().sort((a, b) => a.at - b.at);

    const klass = VESSEL_CLASSES[this.cls];
    this.targetSog = spec.speedKn ?? klass.cruiseKn;
    this.sog = this.targetSog;
    this.maxRot = maxRotDegPerSec(this.cls);

    // Progress along the assigned path.
    this.legIdx = spec.legIdx ?? 0;
    this.dir = spec.dir ?? 1;
    this.offsetNm = spec.offsetNm ?? 0;

    this.truePos = spec.startPos ?? [...this.path[this.legIdx]];
    this.cog = bearingTo(this.truePos, this.path[this.nextIdx()] ?? this.path[this.legIdx]);
    this.heading = this.cog;
    this.navStatus = 0;

    this.nextReportAt = 0;
    this.nextStaticAt = 0;

    // Mode state.
    this.modeStartedAt = 0;
    this.modeAnchor = null;
    this.phase = rng.range(0, 360);
    this.boxIdx = 0;
  }

  nextIdx() {
    return this.legIdx + this.dir;
  }

  /** Radius of the vessel's own turning circle at its current speed, in nm. */
  turnRadiusNm() {
    const secondsPerCircle = 360 / this.maxRot;
    return (this.sog * (secondsPerCircle / 3600)) / (2 * Math.PI);
  }

  /** Distance from a mark at which the vessel begins its turn onto the next leg. */
  arrivalNm() {
    return Math.max(1.2, this.turnRadiusNm() * 1.8);
  }

  /** Waypoint being steered to, with the lane offset applied. */
  currentTarget() {
    const i = this.nextIdx();
    const wp = this.path[i];
    if (!wp) return null;
    if (!this.offsetNm) return wp;
    const from = this.path[this.legIdx];
    const along = bearingTo(from, wp);
    return destination(wp, along + 90, this.offsetNm);
  }

  applyEvent(ev) {
    switch (ev.do) {
      case 'ais-off': this.txOn = false; break;
      case 'ais-on': this.txOn = true; break;
      case 'speed': this.targetSog = ev.value; break;
      case 'divert': this.divertDeg = ev.value; break;
      case 'mode':
        this.mode = ev.value;
        this.modeAnchor = [...this.truePos];
        this.modeStartedAt = this.simTime;
        break;
      case 'rendezvous':
        // Steer to an exact point and hold there. Staging a meeting by arrival
        // rather than by clock keeps the pair together regardless of how the
        // approach legs actually run.
        this.mode = 'approach';
        this.rvPoint = ev.value;
        break;
      case 'spoof':
        this.spoof = { ...ev.value, anchor: [...this.truePos], phase: 0, startedAt: this.simTime };
        break;
      default: break;
    }
  }

  /** @param {number} tNow @param {number} dt seconds */
  update(tNow, dt) {
    this.simTime = tNow;
    while (this.scriptIdx < this.script.length && this.script[this.scriptIdx].at <= tNow - this.epoch) {
      this.applyEvent(this.script[this.scriptIdx++]);
    }

    switch (this.mode) {
      case 'drag': this.updateDrag(dt); break;
      case 'loiter': this.updateLoiter(dt); break;
      case 'station': this.updateStation(dt); break;
      case 'approach': this.updateApproach(dt); break;
      default: this.updateTransit(dt); break;
    }

    this.heading = normalizeBearing(this.cog + this.rng.normal(0, 1.5));
    if (this.spoof?.kind === 'circle') this.spoof.phase += this.spoof.ratePerMin * (dt / 60);
  }

  /** Steer toward the next waypoint, reversing at either end of the path. */
  updateTransit(dt) {
    const target = this.currentTarget();
    if (!target) {
      this.dir *= -1;
      this.legIdx = Math.max(0, Math.min(this.path.length - 1, this.legIdx + this.dir));
      return;
    }
    // Start the turn early enough that the hull can actually make it. A fast
    // ship with a big turning circle that waits until it is on top of the mark
    // has to loop right round to get back on track.
    if (distanceNm(this.truePos, target) < this.arrivalNm()) {
      this.legIdx += this.dir;
      if (this.legIdx <= 0 || this.legIdx >= this.path.length - 1) {
        this.dir *= -1;
        this.legIdx = Math.max(0, Math.min(this.path.length - 1, this.legIdx));
      }
      this.transits = (this.transits ?? 0) + (this.shuttle ? 1 : 0);
      return;
    }
    const desired = bearingTo(this.truePos, target) + this.divertDeg;
    this.steer(desired, dt);
    this.accelerate(this.targetSog, dt);
    this.advance(dt);
    this.navStatus = 0;
  }

  /**
   * Dragging anchor: barely making way, heading swinging through a wide arc as
   * the anchor bites and releases. Speed stays low but never quite zero.
   */
  updateDrag(dt) {
    this.phase += dt * 0.35;
    const base = this.modeAnchor ? bearingTo(this.modeAnchor, this.path[this.path.length - 1]) : this.cog;
    const swing = 38 * Math.sin(toRad(this.phase)) + 14 * Math.sin(toRad(this.phase * 2.7));
    this.steer(base + swing + this.rng.normal(0, 6), dt, 2.5);
    this.accelerate(2.4 + this.rng.normal(0, 0.35), dt, 0.4);
    this.advance(dt);
    this.navStatus = 1;
  }

  /**
   * Survey box: four corners around the anchor point, slow, hard turns.
   * The box is deliberately tight enough that the vessel closes a full circuit
   * well inside the detectors' windows - otherwise a single leg looks like
   * directional translation and reads as a drag rather than a loiter.
   */
  updateLoiter(dt) {
    if (!this.modeAnchor) this.modeAnchor = [...this.truePos];
    const legNm = 0.3;
    const corners = [0, 90, 180, 270].map((b) => destination(this.modeAnchor, b, legNm));
    const target = corners[this.boxIdx % 4];
    if (distanceNm(this.truePos, target) < 0.1) this.boxIdx++;
    this.steer(bearingTo(this.truePos, target), dt, 3.0);
    this.accelerate(3.0, dt, 0.5);
    this.advance(dt);
    this.navStatus = 0;
  }

  /** Close on a staged rendezvous point, then hold station on it. */
  updateApproach(dt) {
    const d = distanceNm(this.truePos, this.rvPoint);
    if (d < 0.05) {
      this.mode = 'station';
      this.modeAnchor = [...this.truePos];
      return;
    }
    this.steer(bearingTo(this.truePos, this.rvPoint), dt, 2.0);
    // Ease off as it closes so it settles rather than overshooting.
    this.accelerate(Math.min(this.targetSog, Math.max(1.0, d * 2.5)), dt, 0.3);
    this.advance(dt);
    this.navStatus = 0;
  }

  /** Holding position - drifting slowly with the set. */
  updateStation(dt) {
    this.steer(this.cog + this.rng.normal(0, 12), dt, 1.5);
    this.accelerate(0.35, dt, 0.6);
    this.advance(dt);
    this.navStatus = 1;
  }

  steer(desired, dt, rotOverride) {
    const rot = (rotOverride ?? this.maxRot) * dt;
    const delta = bearingDelta(this.cog, desired);
    this.cog = normalizeBearing(this.cog + Math.max(-rot, Math.min(rot, delta)));
  }

  accelerate(target, dt, rate = 0.08) {
    const delta = target - this.sog;
    this.sog = Math.max(0, this.sog + Math.max(-rate * dt, Math.min(rate * dt, delta)));
  }

  advance(dt) {
    if (this.sog <= 0.01) return;
    this.truePos = destination(this.truePos, this.cog, (this.sog * dt) / 3600);
  }

  /**
   * What the vessel broadcasts. Identical to the truth unless a spoof is active.
   * @returns {{lon: number, lat: number, sog: number, cog: number}}
   */
  reported() {
    const noise = 0.00012;
    if (this.spoof?.kind === 'offset') {
      const p = destination(this.truePos, this.spoof.bearing, this.spoof.distNm);
      return { lon: p[0], lat: p[1], sog: this.sog, cog: this.cog };
    }
    if (this.spoof?.kind === 'circle') {
      const { anchor, radiusNm, phase, ratePerMin } = this.spoof;
      const p = destination(anchor, phase, radiusNm);
      // Speed implied by walking the circle, so SOG is self-consistent with
      // the fake track - a lazier spoof would be trivially detectable.
      const sog = (2 * Math.PI * radiusNm * ratePerMin) / 6;
      return { lon: p[0], lat: p[1], sog, cog: normalizeBearing(phase + 90) };
    }
    return {
      lon: this.truePos[0] + this.rng.normal(0, noise),
      lat: this.truePos[1] + this.rng.normal(0, noise),
      sog: Math.max(0, this.sog + this.rng.normal(0, 0.12)),
      cog: normalizeBearing(this.cog + this.rng.normal(0, 1.2)),
    };
  }
}

export class SimulatedAisSource extends AisSource {
  /**
   * @param {object} opts
   * @param {number} opts.startEpochSec
   * @param {number} [opts.seed]
   * @param {number} [opts.backgroundVessels]
   */
  constructor({ startEpochSec, seed = 20260314, backgroundVessels = 220 }) {
    super();
    this.epoch = startEpochSec;
    this.rng = new Rng(seed);
    this.backgroundVessels = backgroundVessels;
    /** @type {SimVessel[]} */
    this.vessels = [];
    this.lastStepAt = startEpochSec;
    this.messageCount = 0;
    /** Exposed for the ground-truth overlay. */
    this.truthByMmsi = new Map();
    // Scenario MMSIs are reserved up front so a randomly generated background
    // vessel can never collide with one and corrupt the scripted track.
    this.usedMmsi = new Set(SCENARIOS.flatMap((s) => s.vessels.map((v) => v.mmsi)));
  }

  get name() { return 'Simulated Baltic AIS'; }

  async start() {
    this.spawnBackground();
    this.spawnScenarios();
    this.setStatus({
      state: 'live',
      label: 'SIM',
      detail: `${this.vessels.length} contacts seeded`,
    });
  }

  /** Build a valid-looking MMSI for a flag state. */
  mmsiFor(flag) {
    const mids = MID_BY_FLAG.get(flag) ?? [900];
    for (let attempt = 0; attempt < 50; attempt++) {
      const mmsi = String(this.rng.pick(mids)) + String(this.rng.int(100000, 999999));
      if (!this.usedMmsi.has(mmsi)) {
        this.usedMmsi.add(mmsi);
        return mmsi;
      }
    }
    throw new Error('exhausted MMSI space for flag ' + flag);
  }

  randomName() {
    return `${this.rng.pick(NAME_HEADS)} ${this.rng.pick(NAME_TAILS)}`;
  }

  spawnBackground() {
    const totalWeight = LANES.reduce((s, l) => s + l.density, 0);
    for (const lane of LANES) {
      const count = Math.max(2, Math.round((lane.density / totalWeight) * this.backgroundVessels));
      const classes = Object.entries(lane.mix).flatMap(([c, w]) => Array(w).fill(c));
      for (let i = 0; i < count; i++) {
        const cls = this.rng.pick(classes);
        const klass = VESSEL_CLASSES[cls];
        const flag = this.rng.pick(BACKGROUND_FLAGS);
        const dir = this.rng.chance(0.5) ? 1 : -1;
        // Drop the vessel somewhere along the lane rather than all at one end.
        const legIdx = dir === 1
          ? this.rng.int(0, lane.path.length - 2)
          : this.rng.int(1, lane.path.length - 1);
        const from = lane.path[legIdx];
        const to = lane.path[legIdx + dir] ?? lane.path[legIdx];
        const frac = this.rng.next();
        const startPos = destination(from, bearingTo(from, to), distanceNm(from, to) * frac);
        const offset = this.rng.normal(0, lane.widthNm / 2.5);

        this.vessels.push(new SimVessel({
          epoch: this.epoch,
          mmsi: this.mmsiFor(flag),
          name: this.randomName(),
          callsign: this.callsign(),
          imo: String(this.rng.int(9000000, 9899999)),
          cls,
          flag,
          lengthM: Math.round(this.rng.range(...klass.lengthM)),
          beamM: Math.round(this.rng.range(...klass.lengthM) / 7),
          draftM: +this.rng.range(...klass.draftM).toFixed(1),
          destination: this.rng.pick(PORTS),
          path: lane.path,
          laneId: lane.id,
          legIdx,
          dir,
          offsetNm: offset,
          startPos: destination(startPos, bearingTo(from, to) + 90, offset),
          speedKn: klass.cruiseKn * this.rng.range(0.82, 1.12),
        }, this.rng));
      }
    }
  }

  callsign() {
    const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    return this.rng.pick(['O', 'S', 'D', 'V', '9', '5', 'Y', 'L'])
      + this.rng.pick(L.split('')) + this.rng.int(2, 9)
      + this.rng.pick(L.split('')) + this.rng.pick(L.split(''));
  }

  spawnScenarios() {
    for (const scenario of SCENARIOS) {
      for (const spec of scenario.vessels) {
        const klass = VESSEL_CLASSES[spec.cls];
        this.vessels.push(new SimVessel({
          epoch: this.epoch,
          mmsi: spec.mmsi,
          name: spec.name,
          callsign: this.callsign(),
          imo: String(this.rng.int(9000000, 9899999)),
          cls: spec.cls,
          flag: spec.flag,
          lengthM: Math.round(this.rng.range(...klass.lengthM)),
          beamM: Math.round(this.rng.range(...klass.lengthM) / 7),
          draftM: spec.draftM ?? +this.rng.range(...klass.draftM).toFixed(1),
          destination: spec.destination,
          path: spec.path,
          shuttle: spec.shuttle,
          legIdx: 0,
          dir: 1,
          offsetNm: 0,
          speedKn: spec.speedKn,
          script: spec.script,
          scenarioId: scenario.id,
        }, this.rng));
      }
    }
  }

  /**
   * How often this vessel transmits, in simulation seconds.
   * Mirrors ITU-R M.1371 class A behaviour closely enough that reporting
   * density itself carries information (anchored contacts go quiet).
   */
  reportInterval(v) {
    if (v.sog < 0.5) return 180;
    if (v.sog < 3) return 30;
    return 20;
  }

  step(tNow) {
    const dt = tNow - this.lastStepAt;
    this.lastStepAt = tNow;
    if (dt <= 0) return;

    const reports = [];
    for (const v of this.vessels) {
      v.epoch = this.epoch;
      v.update(tNow, dt);
      this.truthByMmsi.set(v.mmsi + ':' + (v.scenarioId ?? ''), {
        mmsi: v.mmsi,
        pos: v.truePos,
        cog: v.cog,
        sog: v.sog,
        spoofed: !!v.spoof,
        dark: !v.txOn,
        name: v.name,
      });

      if (!v.txOn) continue;
      if (tNow < v.nextReportAt) continue;
      v.nextReportAt = tNow + this.reportInterval(v);

      const r = v.reported();
      const report = {
        mmsi: v.mmsi,
        lon: r.lon,
        lat: r.lat,
        sog: r.sog,
        cog: r.cog,
        hdg: v.heading,
        navStatus: v.navStatus,
        t: tNow,
      };
      // Static data rides a separate, much slower AIS message, so a freshly
      // acquired contact is anonymous for a while - as it is in the real feed.
      if (tNow >= v.nextStaticAt) {
        v.nextStaticAt = tNow + 360;
        report.staticData = {
          name: v.name,
          callsign: v.callsign,
          imo: v.imo,
          vesselClass: v.cls,
          lengthM: v.lengthM,
          beamM: v.beamM,
          draftM: v.draftM,
          destination: v.destination,
          scenarioId: v.scenarioId,
        };
      }
      reports.push(report);
    }

    this.messageCount += reports.length;
    if (reports.length) this.onReports(reports, tNow);
  }

  /** Ground-truth positions, for the simulator-only truth overlay. */
  groundTruth() {
    return [...this.truthByMmsi.values()];
  }
}
