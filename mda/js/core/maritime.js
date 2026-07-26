/**
 * Maritime reference data: vessel classes, AIS navigational status,
 * and MMSI Maritime Identification Digits for flag-state resolution.
 *
 * Kinematic envelopes (`maxSogKn`) are conservative service maxima used by the
 * spoofing detector to decide whether a reported position change is physically
 * possible for that hull. They are deliberately generous - a false negative is
 * cheaper here than crying wolf on a fast ferry.
 */

/**
 * @typedef {object} VesselClass
 * @property {string} label
 * @property {number} maxSogKn  Physically plausible ceiling for the hull type.
 * @property {number} cruiseKn
 * @property {[number, number]} lengthM
 * @property {[number, number]} draftM
 * @property {number} aisType    Representative AIS ship-and-cargo type code.
 */

/** @type {Record<string, VesselClass>} */
export const VESSEL_CLASSES = {
  tanker: { label: 'Tanker', maxSogKn: 17, cruiseKn: 12.5, lengthM: [180, 250], draftM: [9, 15], aisType: 80 },
  cargo: { label: 'Cargo', maxSogKn: 24, cruiseKn: 14, lengthM: [90, 200], draftM: [6, 12], aisType: 70 },
  bulk: { label: 'Bulk carrier', maxSogKn: 16, cruiseKn: 11.5, lengthM: [150, 230], draftM: [8, 14], aisType: 70 },
  container: { label: 'Container', maxSogKn: 26, cruiseKn: 17, lengthM: [140, 300], draftM: [8, 14], aisType: 71 },
  ferry: { label: 'Passenger', maxSogKn: 30, cruiseKn: 19, lengthM: [110, 220], draftM: [5, 8], aisType: 60 },
  fishing: { label: 'Fishing', maxSogKn: 13, cruiseKn: 8, lengthM: [18, 60], draftM: [3, 6], aisType: 30 },
  tug: { label: 'Tug / supply', maxSogKn: 14, cruiseKn: 9.5, lengthM: [25, 70], draftM: [4, 7], aisType: 52 },
  research: { label: 'Research', maxSogKn: 16, cruiseKn: 10, lengthM: [50, 120], draftM: [4, 8], aisType: 90 },
  naval: { label: 'Naval / law enf.', maxSogKn: 32, cruiseKn: 15, lengthM: [60, 150], draftM: [4, 7], aisType: 35 },
  dredger: { label: 'Dredger', maxSogKn: 13, cruiseKn: 8, lengthM: [60, 140], draftM: [5, 9], aisType: 33 },
};

/** AIS navigational status codes (ITU-R M.1371). */
export const NAV_STATUS = {
  0: 'Under way using engine',
  1: 'At anchor',
  2: 'Not under command',
  3: 'Restricted manoeuvrability',
  4: 'Constrained by draught',
  5: 'Moored',
  6: 'Aground',
  7: 'Engaged in fishing',
  8: 'Under way sailing',
  15: 'Undefined',
};

/**
 * MMSI Maritime Identification Digits, limited to flags that actually appear
 * in Baltic traffic plus the open registries that dominate the shadow fleet.
 */
export const MID = {
  205: 'Belgium', 209: 'Cyprus', 210: 'Cyprus', 211: 'Germany', 212: 'Cyprus',
  218: 'Germany', 219: 'Denmark', 220: 'Denmark', 224: 'Spain', 226: 'France',
  227: 'France', 228: 'France', 230: 'Finland', 231: 'Faroe Islands',
  232: 'United Kingdom', 233: 'United Kingdom', 235: 'United Kingdom',
  236: 'Gibraltar', 237: 'Greece', 239: 'Greece', 240: 'Greece', 241: 'Greece',
  244: 'Netherlands', 245: 'Netherlands', 246: 'Netherlands', 247: 'Italy',
  248: 'Malta', 249: 'Malta', 250: 'Ireland', 253: 'Luxembourg', 255: 'Portugal',
  256: 'Malta', 257: 'Norway', 258: 'Norway', 259: 'Norway', 261: 'Poland',
  263: 'Portugal', 265: 'Sweden', 266: 'Sweden', 267: 'Slovakia', 269: 'Switzerland',
  271: 'Turkiye', 272: 'Ukraine', 273: 'Russia', 275: 'Latvia', 276: 'Estonia',
  277: 'Lithuania', 278: 'Slovenia', 304: 'Antigua & Barbuda', 305: 'Antigua & Barbuda',
  309: 'Bahamas', 311: 'Bahamas', 312: 'Belize', 314: 'Barbados', 341: 'St Kitts & Nevis',
  351: 'Panama', 352: 'Panama', 353: 'Panama', 354: 'Panama', 355: 'Panama',
  356: 'Panama', 370: 'Panama', 371: 'Panama', 372: 'Panama', 373: 'Panama',
  374: 'Panama', 375: 'St Vincent', 376: 'St Vincent', 377: 'St Vincent',
  412: 'China', 431: 'Japan', 440: 'South Korea', 477: 'Hong Kong',
  538: 'Marshall Islands', 563: 'Singapore', 564: 'Singapore', 565: 'Singapore',
  620: 'Comoros', 636: 'Liberia', 637: 'Liberia', 667: 'Sierra Leone',
  677: 'Tanzania', 710: 'Brazil', 725: 'Chile', 900: 'Unregistered',
};

/**
 * Registries repeatedly associated with sanctions-evasion tonnage. Used only
 * as one weak input to the risk score, never on its own - flag of convenience
 * is a screening signal, not a finding.
 */
export const ELEVATED_RISK_FLAGS = new Set([
  'Comoros', 'Sierra Leone', 'Tanzania', 'Barbados', 'Palau',
  'St Kitts & Nevis', 'Unregistered', 'Cameroon', 'Gabon',
]);

/** Resolve a flag state from an MMSI, falling back to unknown. */
export function flagFromMmsi(mmsi) {
  return MID[Math.floor(Number(mmsi) / 1_000_000)] ?? 'Unknown';
}

/** Country code for the compact flag chip in dense tables. */
export const FLAG_ABBR = {
  Finland: 'FIN', Sweden: 'SWE', Estonia: 'EST', Latvia: 'LVA', Lithuania: 'LTU',
  Poland: 'POL', Germany: 'DEU', Denmark: 'DNK', Russia: 'RUS', Norway: 'NOR',
  Netherlands: 'NLD', Panama: 'PAN', Liberia: 'LBR', Malta: 'MLT', Cyprus: 'CYP',
  Bahamas: 'BHS', 'Marshall Islands': 'MHL', 'Antigua & Barbuda': 'ATG',
  Comoros: 'COM', 'Sierra Leone': 'SLE', Tanzania: 'TZA', Barbados: 'BRB',
  'St Vincent': 'VCT', 'St Kitts & Nevis': 'KNA', Belize: 'BLZ', Gibraltar: 'GIB',
  'United Kingdom': 'GBR', Singapore: 'SGP', 'Hong Kong': 'HKG', China: 'CHN',
  Unregistered: '---', Unknown: '???',
};

export const flagAbbr = (flag) => FLAG_ABBR[flag] ?? flag.slice(0, 3).toUpperCase();
