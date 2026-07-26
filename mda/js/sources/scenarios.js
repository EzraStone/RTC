/**
 * Scripted anomaly scenarios.
 *
 * Each scenario injects one vessel (or pair) that will do something the
 * detection engine is built to catch. They are deterministic and fire at fixed
 * offsets from simulation start so a walkthrough hits the same beats every run.
 *
 * A scenario separates two things the real world also separates:
 *   - what the vessel actually does (`mode`, `path`), and
 *   - what it broadcasts (`spoof`, `txOn`).
 * Spoofing scenarios diverge the two. The console only ever sees the broadcast;
 * the ground-truth overlay is a simulator affordance, not an operator one.
 */

/**
 * @typedef {object} ScriptEvent
 * @property {number} at   Simulation seconds after start.
 * @property {string} do   'ais-off' | 'ais-on' | 'mode' | 'jump' | 'speed' | 'spoof'
 * @property {*} [value]
 */

/**
 * @typedef {object} Scenario
 * @property {string} id
 * @property {string} title
 * @property {string} detects   Which detector this exercises.
 * @property {string} narrative Operator-facing description for the demo rail.
 * @property {number} startsAt  Simulation seconds when the behaviour begins.
 * @property {[number, number]} focus  Map centre for the jump-to control.
 * @property {number} focusZoomNm  Approximate view width in nm.
 * @property {object[]} vessels
 */

/** @type {Scenario[]} */
export const SCENARIOS = [
  {
    id: 'DARK-01',
    title: 'AIS blackout over C-Lion1',
    detects: 'Dark vessel / AIS gap',
    narrative:
      'Suezmax tanker under a flag of convenience enters the C-Lion1 corridor, '
      + 'stops transmitting for 48 minutes, and is reacquired over 6 nm off its '
      + 'predicted track having lost way. The blackout covers the cable crossing.',
    startsAt: 900,
    focus: [18.95, 56.15],
    focusZoomNm: 120,
    vessels: [{
      ref: 'dark1',
      name: 'KESTREL SPIRIT',
      cls: 'tanker',
      flag: 'Comoros',
      mmsi: '620419887',
      destination: 'GDANSK',
      draftM: 13.4,
      path: [[19.60, 56.95], [19.35, 56.62], [19.05, 56.28], [18.80, 55.92], [18.45, 55.55], [18.00, 55.20]],
      speedKn: 12.2,
      script: [
        { at: 900, do: 'ais-off' },
        // Slows and eases off track while unobserved - the reacquisition
        // offset is the whole point of the scenario.
        { at: 960, do: 'speed', value: 6.5 },
        { at: 1200, do: 'divert', value: 62 },
        { at: 2600, do: 'divert', value: -55 },
        { at: 3780, do: 'ais-on' },
        { at: 3800, do: 'speed', value: 11.8 },
      ],
    }],
  },
  {
    id: 'DRAG-01',
    title: 'Anchor drag across Balticconnector',
    detects: 'Behavioural - anchor drag',
    narrative:
      'Bulk carrier transiting the Gulf of Finland slows to 2.4 kn directly over '
      + 'the Balticconnector gas interconnector, yawing through roughly 50 degrees '
      + 'while still making ground down-track - the kinematic signature of a '
      + 'dragging anchor rather than a vessel manoeuvring.',
    startsAt: 2700,
    focus: [23.99, 59.74],
    focusZoomNm: 45,
    vessels: [{
      ref: 'drag1',
      name: 'NORDIC HALDEN',
      cls: 'bulk',
      flag: 'Panama',
      mmsi: '352998104',
      destination: 'KOTKA',
      draftM: 11.8,
      // Crosses the Balticconnector centreline near 23.98E; the drag begins
      // while still inside the watch corridor and carries it over the pipeline.
      path: [[23.70, 59.80], [24.05, 59.72], [24.35, 59.64]],
      speedKn: 10.5,
      script: [
        { at: 2700, do: 'mode', value: 'drag' },
        { at: 9000, do: 'mode', value: 'transit' },
        { at: 9020, do: 'speed', value: 10.5 },
      ],
    }],
  },
  {
    id: 'LOIT-01',
    title: 'Survey-pattern loiter on EstLink 2',
    detects: 'Behavioural - loitering',
    narrative:
      'Research vessel holds station over the EstLink 2 HVDC interconnector for '
      + 'over an hour at around 3 kn, running a box pattern consistent with a '
      + 'seabed survey. No survey notice is on file for this corridor.',
    startsAt: 300,
    focus: [26.42, 59.82],
    focusZoomNm: 40,
    vessels: [{
      ref: 'loit1',
      name: 'AKADEMIK STROGOV',
      cls: 'research',
      flag: 'Russia',
      mmsi: '273418902',
      destination: 'RESEARCH',
      draftM: 6.2,
      path: [[26.10, 60.02], [26.30, 59.92], [26.45, 59.80], [26.60, 59.68]],
      speedKn: 9.0,
      script: [
        { at: 300, do: 'mode', value: 'loiter' },
        { at: 6000, do: 'mode', value: 'transit' },
      ],
    }],
  },
  {
    id: 'SPOOF-01',
    title: 'Impossible position jump',
    detects: 'Spoofing - kinematic impossibility',
    narrative:
      'General cargo vessel reports a 41 nm position discontinuity in a single '
      + '20-second reporting interval - an implied speed in the thousands of '
      + 'knots. The broadcast thereafter tracks a false position east of the '
      + 'true track.',
    startsAt: 1800,
    focus: [17.60, 55.70],
    focusZoomNm: 140,
    vessels: [{
      ref: 'spoof1',
      name: 'MERIDIAN TRADER',
      cls: 'cargo',
      flag: 'Liberia',
      mmsi: '636022847',
      destination: 'VENTSPILS',
      draftM: 8.1,
      path: [[16.80, 55.30], [17.30, 55.60], [17.90, 55.95], [18.50, 56.30], [19.10, 56.70]],
      speedKn: 13.5,
      script: [{ at: 1800, do: 'spoof', value: { kind: 'offset', bearing: 95, distNm: 41 } }],
    }],
  },
  {
    id: 'SPOOF-02',
    title: 'Duplicate MMSI - identity conflict',
    detects: 'Spoofing - identity fraud',
    narrative:
      'Two contacts broadcast MMSI 273811450 simultaneously, over 100 nm apart. '
      + 'One is off Gotland, the other in Gdansk Bay. At least one is transmitting '
      + 'a stolen identity; neither can be trusted for attribution.',
    startsAt: 0,
    focus: [18.60, 55.90],
    focusZoomNm: 260,
    vessels: [
      {
        ref: 'dup-a',
        name: 'VOLNA',
        cls: 'cargo',
        flag: 'Russia',
        mmsi: '273811450',
        destination: 'KALININGRAD',
        draftM: 7.4,
        path: [[19.20, 57.30], [19.05, 56.95], [18.90, 56.60], [18.75, 56.25]],
        speedKn: 11.0,
      },
      {
        ref: 'dup-b',
        name: 'VOLNA',
        cls: 'cargo',
        flag: 'Russia',
        mmsi: '273811450',
        destination: 'GDANSK',
        draftM: 7.4,
        path: [[19.60, 55.10], [19.30, 54.95], [19.00, 54.80], [18.80, 54.62]],
        speedKn: 10.2,
      },
    ],
  },
  {
    id: 'SPOOF-03',
    title: 'GPS spoof - synthetic circle',
    detects: 'Spoofing - GNSS interference',
    narrative:
      'Broadcast position walks a near-perfect 1.8 nm circle at a constant '
      + 'angular rate north of Bornholm - the classic signature of a GNSS '
      + 'spoofer capturing the receiver. True track continues south-west.',
    startsAt: 1200,
    focus: [14.95, 55.55],
    focusZoomNm: 40,
    vessels: [{
      ref: 'spoof3',
      name: 'SEA HARRIER',
      cls: 'cargo',
      flag: 'Cyprus',
      mmsi: '210554398',
      destination: 'ROSTOCK',
      draftM: 6.9,
      path: [[15.80, 55.90], [15.40, 55.72], [14.95, 55.55], [14.40, 55.35], [13.80, 55.10]],
      speedKn: 12.0,
      script: [{ at: 1200, do: 'spoof', value: { kind: 'circle', radiusNm: 1.8, ratePerMin: 7.5 } }],
    }],
  },
  {
    id: 'RDV-01',
    title: 'Ship-to-ship rendezvous',
    detects: 'Behavioural - rendezvous',
    narrative:
      'Two vessels converge south-east of Gotland, come alongside and hold station '
      + 'together for over an hour, clear of any anchorage - consistent with an '
      + 'unreported ship-to-ship transfer.',
    startsAt: 600,
    focus: [19.86, 56.35],
    focusZoomNm: 35,
    vessels: [
      {
        ref: 'rdv-a',
        name: 'ZARYA',
        cls: 'tanker',
        flag: 'Barbados',
        mmsi: '314887201',
        destination: 'UNKNOWN',
        draftM: 12.1,
        path: [[19.99, 56.435], [19.86, 56.35], [19.72, 56.26]],
        speedKn: 10.0,
        script: [{ at: 600, do: 'rendezvous', value: [19.8600, 56.3500] }],
      },
      {
        ref: 'rdv-b',
        name: 'PONTUS BAY',
        cls: 'tanker',
        flag: 'Panama',
        mmsi: '353771026',
        destination: 'SKAW',
        draftM: 9.8,
        path: [[19.749, 56.263], [19.86, 56.35], [19.97, 56.44]],
        speedKn: 9.4,
        script: [{ at: 600, do: 'rendezvous', value: [19.8635, 56.3525] }],
      },
    ],
  },
  {
    id: 'REPEAT-01',
    title: 'Repeat corridor transits',
    detects: 'Behavioural - pattern of life',
    narrative:
      'Offshore tug with no declared task shuttles back and forth across the '
      + 'Baltic Pipe corridor, reversing course each time. No single transit is '
      + 'reportable; the pattern is.',
    startsAt: 0,
    focus: [14.20, 54.55],
    focusZoomNm: 60,
    vessels: [{
      ref: 'repeat1',
      name: 'TERN VII',
      cls: 'tug',
      flag: 'Tanzania',
      mmsi: '677033915',
      destination: '',
      draftM: 5.1,
      // Short shuttle straddling the Baltic Pipe corridor: each leg clears the
      // 5 nm watch buffer, so every return re-arms the crossing counter.
      path: [[14.11, 54.44], [14.20, 54.545], [14.29, 54.65]],
      speedKn: 11.0,
      shuttle: true,
    }],
  },
];

/** Scenario lookup by the MMSI it involves, for badge rendering in the UI. */
export const SCENARIO_BY_MMSI = new Map(
  SCENARIOS.flatMap((s) => s.vessels.map((v) => [v.mmsi, s])),
);
