/**
 * Critical undersea infrastructure in the Baltic AOR.
 *
 * Routes are APPROXIMATE representative geometry assembled from public
 * descriptions of each system (landing points, general corridor). They are
 * NOT as-laid survey routes and must not be used for planning, anchoring
 * decisions, or navigation. They exist here to give the detection engine
 * realistic linear assets to protect.
 *
 * `watchNm` / `alertNm` are the corridor half-widths the proximity detectors
 * use, in nautical miles either side of the route centreline.
 */

/** @typedef {'telecom'|'power'|'gas'} AssetKind */

/**
 * @typedef {object} LinearAsset
 * @property {string} id
 * @property {string} name
 * @property {AssetKind} kind
 * @property {string} operator
 * @property {string} endpoints
 * @property {number} watchNm   Outer corridor - contacts here are tracked with elevated interest.
 * @property {number} alertNm   Inner corridor - contacts here are reportable.
 * @property {number} criticality 1-5, drives alert severity weighting.
 * @property {[number, number][]} route [lon, lat] centreline waypoints.
 */

/** @type {LinearAsset[]} */
export const LINEAR_ASSETS = [
  {
    id: 'c-lion1',
    name: 'C-Lion1',
    kind: 'telecom',
    operator: 'Cinia',
    endpoints: 'Helsinki, FI - Rostock, DE',
    watchNm: 6,
    alertNm: 2,
    criticality: 5,
    route: [
      [24.98, 60.09], [24.30, 59.90], [23.60, 59.72], [22.60, 59.28],
      [21.30, 58.58], [20.30, 57.62], [19.70, 56.90], [19.00, 56.10],
      [18.10, 55.50], [16.80, 55.10], [15.60, 54.88], [14.40, 54.75],
      [13.50, 54.78], [12.60, 54.62], [12.15, 54.45], [12.10, 54.17],
    ],
  },
  {
    id: 'balticconnector',
    name: 'Balticconnector',
    kind: 'gas',
    operator: 'Gasgrid Finland / Elering',
    endpoints: 'Inkoo, FI - Paldiski, EE',
    watchNm: 5,
    alertNm: 1.5,
    criticality: 5,
    route: [
      [23.98, 60.02], [23.95, 59.85], [23.98, 59.65], [24.02, 59.50],
      [24.06, 59.40],
    ],
  },
  {
    id: 'estlink2',
    name: 'EstLink 2',
    kind: 'power',
    operator: 'Fingrid / Elering',
    endpoints: 'Anttila, FI - Pussi, EE',
    watchNm: 5,
    alertNm: 1.5,
    criticality: 4,
    route: [
      [25.68, 60.28], [25.85, 60.15], [26.20, 59.95], [26.55, 59.72],
      [26.85, 59.52], [26.95, 59.44],
    ],
  },
  {
    id: 'estlink1',
    name: 'EstLink 1',
    kind: 'power',
    operator: 'Fingrid / Elering',
    endpoints: 'Espoo, FI - Harku, EE',
    watchNm: 4,
    alertNm: 1.5,
    criticality: 4,
    route: [
      [24.58, 60.08], [24.66, 59.92], [24.70, 59.75], [24.64, 59.58],
      [24.58, 59.44],
    ],
  },
  {
    id: 'nordbalt',
    name: 'NordBalt',
    kind: 'power',
    operator: 'Svenska kraftnat / Litgrid',
    endpoints: 'Nybro, SE - Klaipeda, LT',
    watchNm: 6,
    alertNm: 2,
    criticality: 4,
    // NordBalt genuinely makes landfall on Oland and crosses the island
    // overland, so this route legitimately passes over land near 16.85E.
    route: [
      [16.62, 57.05], [17.35, 56.92], [18.40, 56.68], [19.60, 56.30],
      [20.60, 55.95], [21.00, 55.78], [21.08, 55.72],
    ],
  },
  {
    id: 'bcs-ewi',
    name: 'BCS East-West Interlink',
    kind: 'telecom',
    operator: 'Telia Carrier',
    endpoints: 'Sventoji, LT - Katthammarsvik, SE',
    watchNm: 5,
    alertNm: 2,
    criticality: 3,
    route: [
      [21.03, 56.04], [20.40, 56.42], [19.75, 56.88], [19.25, 57.22],
      [18.98, 57.42],
    ],
  },
  {
    id: 'nord-stream',
    name: 'Nord Stream (damaged)',
    kind: 'gas',
    operator: 'Nord Stream AG',
    endpoints: 'Vyborg, RU - Lubmin, DE',
    watchNm: 6,
    alertNm: 2,
    criticality: 2,
    route: [
      [28.45, 60.42], [27.60, 60.12], [26.60, 59.92], [25.20, 59.78],
      [23.80, 59.62], [22.40, 59.40], [21.20, 58.95], [20.40, 58.15],
      [19.05, 56.45], [18.05, 55.75], [16.60, 55.28], [15.40, 55.05],
      [14.45, 54.88], [13.95, 54.60], [13.72, 54.20],
    ],
  },
  {
    id: 'baltic-pipe',
    name: 'Baltic Pipe',
    kind: 'gas',
    operator: 'Energinet / Gaz-System',
    endpoints: 'Faxe Bugt, DK - Niechorze, PL',
    watchNm: 5,
    alertNm: 2,
    criticality: 5,
    route: [
      [12.28, 55.18], [13.00, 54.92], [13.90, 54.68], [14.55, 54.38],
      [14.95, 54.18], [15.05, 54.10],
    ],
  },
  {
    id: 'swepol',
    name: 'SwePol Link',
    kind: 'power',
    operator: 'Svenska kraftnat / PSE',
    endpoints: 'Karlshamn, SE - Ustka, PL',
    watchNm: 5,
    alertNm: 2,
    criticality: 3,
    route: [
      [14.90, 56.08], [15.30, 55.68], [15.92, 55.22], [16.50, 54.82],
      [16.86, 54.60],
    ],
  },
  {
    id: 'baltic-cable',
    name: 'Baltic Cable',
    kind: 'power',
    operator: 'Baltic Cable AB',
    endpoints: 'Kruseberg, SE - Lubeck, DE',
    watchNm: 4,
    alertNm: 1.5,
    criticality: 3,
    route: [
      [13.00, 55.35], [12.85, 55.05], [12.45, 54.75], [11.70, 54.32],
      [11.15, 54.08], [10.92, 54.00],
    ],
  },
];

/**
 * @typedef {object} PointAsset
 * @property {string} id
 * @property {string} name
 * @property {'landing'|'compressor'|'converter'|'naval'} kind
 * @property {[number, number]} pos
 * @property {number} watchNm
 */

/** @type {PointAsset[]} */
export const POINT_ASSETS = [
  { id: 'ls-helsinki', name: 'Helsinki landing station', kind: 'landing', pos: [24.98, 60.09], watchNm: 3 },
  { id: 'ls-rostock', name: 'Rostock landing station', kind: 'landing', pos: [12.10, 54.17], watchNm: 3 },
  { id: 'cs-inkoo', name: 'Inkoo compressor', kind: 'compressor', pos: [23.98, 60.03], watchNm: 3 },
  { id: 'cs-paldiski', name: 'Paldiski compressor', kind: 'compressor', pos: [24.06, 59.39], watchNm: 3 },
  { id: 'cv-klaipeda', name: 'Klaipeda converter', kind: 'converter', pos: [21.08, 55.72], watchNm: 3 },
  { id: 'cv-nybro', name: 'Nybro converter', kind: 'converter', pos: [16.62, 57.05], watchNm: 3 },
  { id: 'ls-niechorze', name: 'Niechorze landfall', kind: 'landing', pos: [15.05, 54.10], watchNm: 3 },
];

/** Colour key by asset kind, shared by the map and the legend. */
export const ASSET_COLORS = {
  telecom: '#42d4c4',
  power: '#f2b134',
  gas: '#ff7a59',
};
