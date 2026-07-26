/**
 * Representative Baltic traffic lanes.
 *
 * These are simplified corridors used to generate plausible background
 * traffic - roughly where merchant shipping actually runs, so anomalous
 * behaviour reads as anomalous against a believable baseline. They are not
 * routeing measures and carry no navigational authority.
 *
 * `widthNm` is the lateral scatter applied to vessels assigned to the lane.
 * `mix` weights which vessel classes are drawn for it.
 */

/**
 * @typedef {object} Lane
 * @property {string} id
 * @property {string} name
 * @property {number} widthNm
 * @property {number} density   Relative share of background traffic.
 * @property {Record<string, number>} mix
 * @property {[number, number][]} path
 */

/** @type {Lane[]} */
export const LANES = [
  {
    id: 'gof-main',
    name: 'Gulf of Finland main lane',
    widthNm: 3.5,
    density: 1.4,
    mix: { tanker: 4, cargo: 3, container: 1, ferry: 1, tug: 1 },
    path: [
      [28.00, 59.92], [27.20, 59.95], [26.20, 59.92], [25.20, 59.82],
      [24.30, 59.72], [23.30, 59.55], [22.40, 59.30], [21.50, 58.95],
      [20.70, 58.45],
    ],
  },
  {
    id: 'helsinki-tallinn',
    name: 'Helsinki - Tallinn ferry route',
    widthNm: 1.2,
    density: 0.5,
    mix: { ferry: 6, cargo: 1 },
    path: [[24.96, 60.10], [24.85, 59.90], [24.75, 59.65], [24.72, 59.48]],
  },
  {
    id: 'baltic-proper',
    name: 'Baltic Proper north-south',
    widthNm: 5,
    density: 1.6,
    mix: { tanker: 4, bulk: 3, cargo: 3, container: 2, tug: 1 },
    path: [
      [20.70, 58.40], [20.10, 57.70], [19.50, 56.90], [18.90, 56.10],
      [17.80, 55.50], [16.40, 55.10], [15.00, 54.90], [13.70, 54.75],
      [12.60, 54.62],
    ],
  },
  {
    id: 'kiel-gotland',
    name: 'Danish Straits - Gotland',
    widthNm: 4,
    density: 1.1,
    mix: { cargo: 4, container: 2, bulk: 2, tanker: 2 },
    path: [
      [11.15, 54.38], [12.30, 54.58], [13.50, 54.88], [14.85, 54.88],
      [16.00, 55.45], [17.00, 56.10], [17.85, 56.65],
    ],
  },
  {
    id: 'bornholm-gotland',
    name: 'Bornholm - Gotland',
    widthNm: 3,
    density: 0.7,
    mix: { cargo: 3, tanker: 2, fishing: 2, bulk: 1 },
    path: [[15.10, 55.42], [16.20, 55.88], [17.20, 56.45], [17.80, 56.80]],
  },
  {
    id: 'gdansk-approach',
    name: 'Gdansk Bay approach',
    widthNm: 2.5,
    density: 0.8,
    mix: { container: 3, cargo: 3, bulk: 2, tug: 1 },
    path: [[18.78, 54.52], [19.05, 54.85], [19.35, 55.25], [19.70, 55.75]],
  },
  {
    id: 'klaipeda-approach',
    name: 'Klaipeda approach',
    widthNm: 2,
    density: 0.6,
    mix: { cargo: 3, tanker: 2, ferry: 1, tug: 1 },
    path: [[21.02, 55.72], [20.55, 55.78], [20.00, 55.90], [19.45, 56.05]],
  },
  {
    id: 'irbe-riga',
    name: 'Irbe Strait - Gulf of Riga',
    widthNm: 2.5,
    density: 0.5,
    mix: { cargo: 3, bulk: 2, fishing: 2, tanker: 1 },
    path: [[21.40, 57.72], [22.10, 57.82], [22.80, 57.88], [23.40, 57.70], [23.85, 57.30]],
  },
  {
    id: 'stockholm-aland',
    name: 'Stockholm - Aland - Turku',
    widthNm: 2,
    density: 0.6,
    mix: { ferry: 4, cargo: 2, tug: 1 },
    path: [[18.70, 59.42], [19.55, 59.60], [20.60, 59.75], [21.40, 59.92]],
  },
  {
    id: 'bothnia',
    name: 'Gulf of Bothnia',
    widthNm: 5,
    density: 0.7,
    mix: { bulk: 3, cargo: 3, tanker: 1, tug: 1 },
    path: [
      [19.30, 60.55], [19.20, 61.30], [20.00, 62.30], [20.90, 63.25],
      [21.90, 64.15], [22.80, 64.85],
    ],
  },
  {
    id: 'gotland-east',
    name: 'Gotland east fishing grounds',
    widthNm: 8,
    density: 0.5,
    mix: { fishing: 6, tug: 1, research: 1 },
    path: [[19.60, 57.60], [20.30, 57.10], [20.60, 56.50], [20.20, 55.95]],
  },
  {
    id: 'oresund',
    name: 'Oresund',
    widthNm: 1,
    density: 0.4,
    mix: { cargo: 3, ferry: 3, tanker: 1 },
    path: [
      [12.70, 55.60], [12.62, 55.88], [12.66, 56.00], [12.64, 56.06],
      [12.55, 56.12], [12.45, 56.18],
    ],
  },
];
