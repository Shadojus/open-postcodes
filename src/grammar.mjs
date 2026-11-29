/* @shadojus/open-postcodes — postal grammar for 252 countries and territories.
 *
 * One rule set for Node and the browser: no DOM, no network, no Node imports.
 * docs/grammar.mjs is a byte-identical copy (tools/sync.mjs); the Python SDK
 * reads data/grammar.json, generated from this module.
 *
 *  - FORMATS: per ISO 3166-1 alpha-2 code, `own` / `shared` (with a POSTAL_PARENT)
 *    / `none` (NO_POSTAL_SYSTEM: 52 territories without postcodes).
 *  - Regexes test the code WITHOUT a country prefix, in spelled() and in
 *    compact form, so an optional separator is written " ?" / "-?".
 *  - Crown Dependencies GG (GY…), JE (JE…), IM (IM…) share the British system.
 *  - keysFor(): exact → stored prefix → coarser fallbacks (ZIP+4 → ZIP,
 *    Eircode → routing key, CEDEX → base, GB unit → sector → district, …).
 *  - parse(): free text → which part is a postcode and which country it hints.
 *  - PRECISION: what a stored point stands for, finest first, honestly worded.
 *
 * Formats follow the GeoNames countryInfo "Postal Code Regex" column
 * (CC BY 4.0) and UPU addressing references, widened to the shapes that
 * OpenStreetMap and official national schedules actually publish.
 * A plausible code is never proof of a deliverable address.
 */

export const VERSION = '2026.11.0';

export const NO_POSTAL_SYSTEM = Object.freeze([
  // Africa / Middle East (29)
  'AE', 'AO', 'BI', 'BJ', 'BW', 'CF', 'CG', 'CI', 'CM', 'ER', 'GA', 'GM', 'GQ', 'KM', 'LY', 'ML', 'MR', 'QA', 'RW', 'SC', 'SL', 'SS', 'ST', 'SY', 'TD', 'TF', 'TG', 'YE', 'ZW',
  // Americas (12)
  'AG', 'AW', 'BO', 'BQ', 'BS', 'BZ', 'CW', 'DM', 'GD', 'JM', 'SR', 'SX',
  // Asia / Pacific (11)
  'AQ', 'BV', 'CK', 'FJ', 'HK', 'KP', 'MO', 'SB', 'TK', 'TO', 'VU',
]);

export const POSTAL_PARENT = Object.freeze({
  AX: 'FI', LI: 'CH', SM: 'IT', VA: 'IT', MC: 'FR', GL: 'DK', FO: 'DK', GG: 'GB', JE: 'GB', IM: 'GB',
  PR: 'US', VI: 'US', GU: 'US', AS: 'US', MP: 'US', UM: 'US',
  GP: 'FR', MQ: 'FR', GF: 'FR', RE: 'FR', YT: 'FR', PM: 'FR', BL: 'FR', MF: 'FR', NC: 'FR', PF: 'FR', WF: 'FR',
  FM: 'US', MH: 'US', PW: 'US', CX: 'AU', CC: 'AU', NF: 'AU', SJ: 'NO', CS: 'RS',
});

export const STORED_PREFIX = Object.freeze({ LU: 'L-', LV: 'LV-', MD: 'MD-', AZ: 'AZ ', AD: 'AD', HT: 'HT', AI: 'AI-', BB: 'BB', VC: 'VC', VG: 'VG', PS: 'P' });

export const MT_LOCALITIES = Object.freeze(('ATD BBG BKR BML BRG BZN CBD DGL FGR FNT FRN GDJ GHR GRB GSM GSR GXQ GZR HMR IKL ISL KCM KKP KKR KMN LJA LQA '
  + 'MDN MFN MGR MLH MQB MRS MSD MSK MST MTF MTP MXK MXR NDR NXR PBK PLA PTA QLA QRD QRM RBT SCM SFI SGN SGW SLC SLM SLZ SNT '
  + 'SPB STJ SVR SWQ TXN VCT VLT XBX XJR XLN XRA XWK ZBB ZBG ZBR ZRQ ZTN').split(' '));

export const GB_AREAS = new Set(('AB AL B BA BB BD BF BH BL BN BR BS BT BX CA CB CF CH CM CO CR CT CV CW DA DD DE DG DH DL DN DT DY E EC EH EN EX '
  + 'FK FY G GL GU GX GY HA HD HG HP HR HS HU HX IG IM IP IV JE KA KT KW KY L LA LD LE LL LN LS LU M ME MK ML N NE NG NN NP NR NW '
  + 'OL OX PA PE PH PL PO PR RG RH RM S SA SE SG SK SL SM SN SO SP SR SS ST SW SY TA TD TF TN TQ TR TS TW UB W WA WC WD WF WN WR WS '
  + 'WV YO ZE').split(' '));
const BM_AREAS = new Set('CR DD DV FL GE HM HS MA PG SB SN WK'.split(' '));
const OVERSEAS = 'FIQQ|SIQQ|BBND|PCRN|TKCA|STHL|ASCN|TDCU';

const R = (source) => new RegExp(`^(?:${source})$`);
const own = (full, extra = {}) => ({ system: 'own', full: [].concat(full).map(R), ...extra });
const shared = (parent, full, extra = {}) => ({ system: 'shared', parent, full: [].concat(full).map(R), ...extra });
const NONE = { system: 'none' };
const ZIP4 = [['zip+4', R('\\d{5}-?\\d{4}')]];
const GB_FULL = 'GIR ?0AA|[A-Z]{1,2}\\d[A-Z\\d]? ?\\d[A-Z]{2}';
const GB_PARTIAL = [['gb-sector', R('[A-Z]{1,2}\\d[A-Z\\d]? \\d')], ['gb-district', R('[A-Z]{1,2}\\d[A-Z\\d]?')]];
const CEDEX = [['cedex', R('\\d{5} ?CEDEX(?: ?\\d{1,2})?')]];
const FR_CHILD = (digits) => shared('FR', digits, { extended: CEDEX });
const US_CHILD = (digits) => shared('US', digits, { extended: [['zip+4', R(`(?:${digits})-?\\d{4}`)]] });
const TABLE = {
  AD: own('(?:AD ?)?\\d{3}', { stored: 'AD' }), AE: NONE, AF: own('\\d{4}|\\d{6}' ), AG: NONE,
  AI: own('(?:AI-?)?2640', { stored: 'AI-' }), AL: own('\\d{4}'), AM: own('\\d{4}|\\d{6}' ), AN: own('0000 ?[A-Z]{2}|\\d{4}'), AO: NONE, AQ: NONE,
  AR: own('\\d{4}', { extended: [['cpa', R('[A-HJ-NP-Z]\\d{4}[A-Z]{3}')]] }), AS: US_CHILD('96799'), AT: own('\\d{4}'), AU: own('\\d{4}'), AW: NONE,
  AX: shared('FI', '22\\d{3}'), AZ: own('(?:AZ ?)?\\d{4}', { stored: 'AZ ' }), BA: own('\\d{5}'), BB: own('(?:BB ?)?\\d{5}'), BD: own('\\d{4}'),
  BE: own('\\d{4}'), BF: own('\\d{4,5}' ), BG: own('\\d{4}'), BH: own('\\d{3,4}'), BI: NONE, BJ: NONE, BL: FR_CHILD('97133'),
  BM: own('[A-Z]{2} ?(?:\\d{2}|[A-Z]{2})'), BN: own('(?:B[A-U]|K[A-D]|P[A-E]|T[A-H]) ?\\d{4}' ), BO: NONE, BQ: NONE,
  BR: own('\\d{5}-?\\d{3}', { extended: [['cep', R('\\d{5}-?\\d{3}')]] }), BS: NONE, BT: own('\\d{5}' ), BV: NONE, BW: NONE,
  BY: own('\\d{6}'), BZ: NONE, CA: own('[ABCEGHJ-NPRSTVXY]\\d[ABCEGHJ-NPR-TV-Z] ?\\d[ABCEGHJ-NPR-TV-Z]\\d', { partial: [['ca-fsa', R('[ABCEGHJ-NPRSTVXY]\\d[ABCEGHJ-NPR-TV-Z]')]] }),
  CC: shared('AU', '6799'), CD: own('\\d{4,7}' ), CF: NONE, CG: NONE, CH: own('\\d{4}'), CI: NONE, CK: NONE,
  CL: own('\\d{7}', { extended: [['cl-7', R('\\d{7}')]] }), CM: NONE, CN: own('\\d{6}', { extended: [['cn-6', R('\\d{6}')]] }), CO: own('\\d{6}'), CR: own('\\d{5}'), CS: shared('RS', '\\d{5}'),
  CU: own('(?:CP ?)?\\d{5}'), CV: own('\\d{4}'), CW: NONE, CX: shared('AU', '6798'), CY: own('\\d{4}'), CZ: own('\\d{3} ?\\d{2}'), DE: own('\\d{5}'),
  DJ: own('\\d{4,6}' ), DK: own('\\d{4}'), DM: NONE, DO: own('\\d{5}'), DZ: own('\\d{5}'), EC: own('\\d{6}|[A-Z]\\d{4}[A-Z]'), EE: own('\\d{5}'),
  EG: own('\\d{7}|\\d{5}' ), EH: own('\\d{5}' ), ER: NONE, ES: own('\\d{5}'), ET: own('\\d{4}'), FI: own('\\d{5}'), FJ: NONE,
  FK: own('FIQQ ?1ZZ'), FM: US_CHILD('969[34]\\d'), FO: shared('DK', '\\d{3}'), FR: own('\\d{5}|\\d{5} (?:SP \\d{2}|AIR|CITYSSIMO)' , { extended: CEDEX }), GA: NONE,
  GB: own(GB_FULL, { partial: GB_PARTIAL }), GD: NONE, GE: own('\\d{4}'), GF: FR_CHILD('973\\d{2}'),
  GG: shared('GB', 'GY\\d{1,2} ?\\d[A-Z]{2}', { partial: [['gb-sector', R('GY\\d{1,2} \\d')], ['gb-district', R('GY\\d{1,2}')]] }),
  GH: own('[A-Z]{2}-?\\d{3,4}', { extended: [['gh-gps', R('[A-Z]{2}-?\\d{3,4}-?\\d{4}')]] } ), GI: own('GX11 ?1AA'), GL: shared('DK', '\\d{4}'), GM: NONE, GN: own('\\d{3}' ),
  GP: FR_CHILD('97[01]\\d{2}'), GQ: NONE, GR: own('\\d{3} ?\\d{2}'), GS: own('SIQQ ?1ZZ'), GT: own('\\d{5}'), GU: US_CHILD('969[1-3]\\d'), GW: own('\\d{4}'),
  GY: own('\\d{4,6}' ), HK: NONE, HM: own('\\d{4}'), HN: own('\\d{5,6}'), HR: own('\\d{5}'), HT: own('(?:HT ?)?\\d{4}', { stored: 'HT' }),
  HU: own('\\d{4}'), ID: own('\\d{5}'), IE: own('(?:D6W|[AC-FHKNPRTV-Y]\\d{2}) ?[AC-FHKNPRTV-Y0-9]{4}', { partial: [['ie-routing-key', R('D6W|[AC-FHKNPRTV-Y]\\d{2}')]], extended: [['eircode', R('(?:D6W|[AC-FHKNPRTV-Y]\\d{2}) ?[AC-FHKNPRTV-Y0-9]{4}')]] }),
  IL: own('\\d{7}|\\d{5}'), IM: shared('GB', 'IM\\d{1,2} ?\\d[A-Z]{2}', { partial: [['gb-sector', R('IM\\d{1,2} \\d')], ['gb-district', R('IM\\d{1,2}')]] }),
  IN: own('\\d{6}'), IO: own('BBND ?1ZZ'), IQ: own('\\d{5}'), IR: own('[13-9]{5}-?\\d{5}' ), IS: own('\\d{3}'), IT: own('\\d{5}'),
  JE: shared('GB', 'JE\\d ?\\d[A-Z]{2}', { partial: [['gb-sector', R('JE\\d \\d')], ['gb-district', R('JE\\d')]] }), JM: NONE, JO: own('\\d{5}'),
  JP: own('\\d{3}-?\\d{4}'), KE: own('\\d{5}'), KG: own('\\d{6}'), KH: own('\\d{5,6}'), KI: own('(?:KI ?)?\\d{4}' ), KM: NONE,
  KN: own('(?:KN ?)?\\d{4}' ), KP: NONE, KR: own('\\d{5}'), KW: own('\\d{5}'), KY: own('(?:KY)?\\d-?\\d{4}'), KZ: own('\\d{6}|[A-Z]\\d{2}[A-Z]\\d[A-Z]\\d' ), LA: own('\\d{5}'),
  LB: own('\\d{4}(?: ?\\d{4})?'), LC: own('(?:LC)?\\d{2} ?\\d{3}' ), LI: shared('CH', '94[89]\\d'), LK: own('\\d{5}'), LR: own('\\d{4}'), LS: own('\\d{3}'),
  LT: own('\\d{5}'), LU: own('(?:L-?)?\\d{4}', { stored: 'L-' }), LV: own('(?:LV-?)?\\d{4}', { stored: 'LV-' }), LY: NONE, MA: own('\\d{5}'),
  MC: FR_CHILD('980\\d{2}'), MD: own('(?:MD-?)?\\d{4}', { stored: 'MD-' }), ME: own('\\d{5}'), MF: FR_CHILD('97150'), MG: own('\\d{3}'),
  MH: US_CHILD('969[67]\\d'), MK: own('\\d{4}'), ML: NONE, MM: own('\\d{7}|\\d{5}' ), MN: own('\\d{5,6}'), MO: NONE, MP: US_CHILD('9695\\d'),
  MQ: FR_CHILD('972\\d{2}'), MR: NONE, MS: own('(?:MSR ?)?1[1-3]\\d0' ),
  MT: own('[A-Z]{3} ?\\d{4}', { partial: [['mt-locality', R('[A-Z]{3}')]], extended: [['mt-full', R('[A-Z]{3} ?\\d{4}')]] }),
  MU: own('\\d{5}'), MV: own('\\d{5}'), MW: own('\\d{6}'), MX: own('\\d{5}'), MY: own('\\d{5}'), MZ: own('\\d{4}'), NA: own('\\d{5}' ),
  NC: FR_CHILD('988\\d{2}'), NE: own('\\d{4}'), NF: shared('AU', '2899'), NG: own('\\d{6}'), NI: own('\\d{5}|\\d{7}|\\d{3}-\\d{3}-\\d'),
  NL: own('\\d{4} ?[A-Z]{2}', { partial: [['nl-pc4', R('\\d{4}')]] }), NO: own('\\d{4}'), NP: own('\\d{5}'), NR: own('NRU ?68'), NU: own('9974'),
  NZ: own('\\d{4}'), OM: own('\\d{3}'), PA: own('\\d{4,6}'), PE: own('\\d{5}'), PF: FR_CHILD('987\\d{2}'), PG: own('\\d{3}'), PH: own('\\d{4}'),
  PK: own('\\d{5}'), PL: own('\\d{2}-?\\d{3}'), PM: FR_CHILD('97500'), PN: own('PCRN ?1ZZ'), PR: US_CHILD('00[679]\\d{2}'), PS: own('(?:P ?)?\\d{7}|\\d{3,5}' ),
  PT: own('\\d{4}-?\\d{3}', { partial: [['pt-cp4', R('\\d{4}')]] }), PW: US_CHILD('96940'), PY: own('\\d{6}'), QA: NONE, RE: FR_CHILD('974\\d{2}'),
  RO: own('\\d{6}'), RS: own('\\d{5}'), RU: own('\\d{6}'), RW: NONE, SA: own('\\d{5}(?:-?\\d{4})?'), SB: NONE, SC: NONE, SD: own('\\d{5}'),
  SE: own('\\d{3} ?\\d{2}'), SG: own('\\d{6}'), SH: own('(?:STHL|ASCN|TDCU) ?1ZZ'), SI: own('\\d{4}'), SJ: shared('NO', '\\d{4}'), SK: own('\\d{3} ?\\d{2}'),
  SL: NONE, SM: shared('IT', '4789\\d'), SN: own('\\d{5}'), SO: own('[A-Z]{2} ?\\d{5}'), SR: NONE, SS: NONE, ST: NONE, SV: own('(?:CP ?)?\\d{4}'), SX: NONE,
  SY: NONE, SZ: own('[A-Z]\\d{3}'), TC: own('TKCA ?1ZZ'), TD: NONE, TF: NONE, TG: NONE, TH: own('\\d{5}'), TJ: own('\\d{6}'), TK: NONE,
  TL: own('\\d{4}' ), TM: own('\\d{6}'), TN: own('\\d{4}'), TO: NONE, TR: own('\\d{5}'), TT: own('\\d{6}'), TV: own('(?:TV ?)?\\d{4}' ),
  TW: own('\\d{3}|\\d{3}-?\\d{2,3}', { extended: [['tw-3+3', R('\\d{3}-?\\d{3}')], ['tw-3+2', R('\\d{3}-?\\d{2}')]] }), TZ: own('\\d{5}'), UA: own('\\d{5}'),
  UG: own('\\d{4,6}' ), UM: US_CHILD('96898'), US: own('\\d{5}', { extended: ZIP4 }), UY: own('\\d{5}'), UZ: own('\\d{6}'), VA: shared('IT', '00120'),
  VC: own('(?:VC ?)?\\d{4}' ), VE: own('\\d{4}'), VG: own('(?:VG ?)?11[1-6]0'), VI: US_CHILD('008\\d{2}'), VN: own('\\d{5,6}'), VU: NONE,
  WF: FR_CHILD('986\\d{2}'), WS: own('(?:WS ?)?\\d{4}' ), XK: own('\\d{5}'), YE: NONE, YT: FR_CHILD('976\\d{2}'), ZA: own('\\d{4}'),
  ZM: own('\\d{5}'), ZW: NONE,
};
for (const cc of Object.keys(TABLE)) {
  const entry = TABLE[cc];
  if (STORED_PREFIX[cc]) entry.stored = STORED_PREFIX[cc];
  TABLE[cc] = Object.freeze({ ...entry, full: entry.full || [], partial: entry.partial || [], extended: entry.extended || [] });
}
export const FORMATS = Object.freeze(TABLE);

const prefixes = {};
const addPrefix = (prefix, list) => { prefixes[prefix] = [...new Set([...(prefixes[prefix] || []), ...[].concat(list)])]; };
for (const cc of Object.keys(FORMATS)) addPrefix(cc, cc);
for (const [prefix, list] of Object.entries({
  D: 'DE', A: 'AT', F: 'FR', I: 'IT', B: 'BE', L: 'LU', E: 'ES', P: 'PT', S: 'SE', N: 'NO', FIN: 'FI', H: 'HU', SLO: 'SI', IRL: 'IE', EST: 'EE',
  USA: 'US', CDN: 'CA', AUS: 'AU', FL: 'LI', RSM: 'SM', V: 'VA', AND: 'AD', M: 'MT', SRB: 'RS', MNE: 'ME', BIH: 'BA', NMK: 'MK', RUS: 'RU',
  UK: 'GB', GBZ: 'GI', GBG: 'GG', GBJ: 'JE', GBM: 'IM', J: 'JP', IND: 'IN', MEX: 'MX', RA: 'AR', RCH: 'CL', ET: ['EG', 'ET'], CL: ['CL', 'LK'],
  DEU: 'DE', AUT: 'AT', CHE: 'CH', FRA: 'FR', ITA: 'IT', ESP: 'ES', PRT: 'PT', NLD: 'NL', BEL: 'BE', LUX: 'LU', POL: 'PL', CZE: 'CZ', DNK: 'DK',
  SWE: 'SE', NOR: 'NO', HUN: 'HU', SVK: 'SK', SVN: 'SI', HRV: 'HR', GRC: 'GR', LVA: 'LV', LTU: 'LT', GBR: 'GB', CAN: 'CA', NZL: 'NZ', JPN: 'JP',
  BRA: 'BR', ARG: 'AR', CHN: 'CN', ROU: 'RO', BGR: 'BG', UKR: 'UA', TUR: 'TR', ISL: 'IS', MLT: 'MT', CYP: 'CY',
})) addPrefix(prefix, list);
export const PREFIXES = Object.freeze(Object.fromEntries(Object.entries(prefixes).map(([prefix, list]) => [prefix, Object.freeze(list)])));

const DASH = '[-\u2010-\u2014]';
export const normalise = (code) => String(code ?? '').normalize('NFKC').trim().toUpperCase().replace(/[\s\-\u2010-\u2014]+/g, '');
export const spelled = (code) => String(code ?? '').normalize('NFKC').trim().toUpperCase()
  .replace(/[\u2010-\u2014]/g, '-').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ');

export const normaliseText = (value) => String(value ?? '').toLocaleLowerCase('en')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u00DF/g, 'ss').replace(/[^a-z0-9]+/g, ' ').trim();
const slim = (value) => String(value ?? '').normalize('NFKD').toLowerCase().replace(/\u00DF/g, 'ss').replace(/&/g, 'and')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
export const parentOf = (cc) => POSTAL_PARENT[String(cc || '').toUpperCase()] || '';
const CHILDREN = {};
for (const [child, parent] of Object.entries(POSTAL_PARENT)) (CHILDREN[parent] = CHILDREN[parent] || []).push(child);
export const family = (cc) => { const code = String(cc || '').toUpperCase(); return code ? [code, ...(CHILDREN[code] || [])] : []; };
export const familyOf = (cc) => parentOf(cc) || String(cc || '').toUpperCase();

export function formOf(code, cc, { strict = false } = {}) {
  const country = String(cc || '').toUpperCase(), f = FORMATS[country];
  if (!f || f.system === 'none') return '';
  const forms = strict ? [spelled(code)] : [spelled(code), normalise(code)];
  const stored = f.stored ? normalise(f.stored) : '';
  const compact = normalise(code);
  if (stored && compact.startsWith(stored) && compact.length > stored.length) forms.push(compact.slice(stored.length));

  if (familyOf(country) === 'GB' && /^[A-Z]{1,2}\d/.test(compact) && !compact.startsWith('GIR') && !GB_AREAS.has(/^[A-Z]{1,2}/.exec(compact)[0])) return '';
  const hit = (list) => forms.some((form) => list.some((re) => re.test(form)));
  if (hit(f.full)) return 'full';
  for (const [kind, re] of f.extended) if (forms.some((form) => re.test(form))) return kind;
  for (const [kind, re] of f.partial) if (forms.some((form) => re.test(form))) return kind;
  return '';
}
export const plausible = (code, cc) => !!formOf(code, cc);

export function keysFor(code, cc) {
  const country = String(cc || '').toUpperCase(), f = FORMATS[country];
  const s = spelled(code), n = normalise(code), out = [], seen = new Set();
  const add = (key, match, kind = '', to = '') => {
    const k = normalise(key);
    if (!k || seen.has(k)) return;
    seen.add(k); out.push({ key: k, match, kind, to: match === 'fallback' ? spelled(to || key) : '' });
  };
  if (!n) return out;
  add(n, 'exact');
  if (!f || f.system === 'none') return out;
  const stored = f.stored ? normalise(f.stored) : '';
  if (stored && !n.startsWith(stored)) add(stored + n, 'stored-prefix');
  const fam = familyOf(country);
  const fallback = (key, kind, to) => add(key, 'fallback', kind, to || key);
  if (fam === 'US' && /^\d{9}$/.test(n)) fallback(n.slice(0, 5), 'zip+4');
  if (country === 'IE') {
    const m = /^(D6W|[AC-FHKNPRTV-Y]\d{2}) ?[AC-FHKNPRTV-Y0-9]{4}$/.exec(s);
    if (m) fallback(m[1], 'eircode-routing-key');
  }
  if (country === 'BR' && /^\d{8}$/.test(n)) {
    for (let k = 7; k >= 2; k--) { const key = n.slice(0, k).padEnd(8, '0'); if (key !== n) fallback(key, 'cep-prefix', `${key.slice(0, 5)}-${key.slice(5)}`); }
  }
  if (country === 'AR') { const m = /^[A-HJ-NP-Z](\d{4})[A-Z]{3}$/.exec(n); if (m) fallback(m[1], 'cpa-4'); }

  if (country === 'GH') { const m = /^([A-Z]{2})-?(\d{3,4})-(\d{4})$/.exec(s); if (m) fallback(`${m[1]}${m[2]}`, 'gh-postcode', `${m[1]}-${m[2]}`); }
  if (country === 'CN' && /^\d{6}$/.test(n)) {
    if (!n.endsWith('00')) fallback(`${n.slice(0, 4)}00`, 'cn-area');
    if (!n.endsWith('0000')) fallback(`${n.slice(0, 2)}0000`, 'cn-area');
  }
  if (country === 'TW' && /^\d{5,6}$/.test(n)) fallback(n.slice(0, 3), 'tw-district');
  if (country === 'CL' && /^\d{7}$/.test(n) && !n.endsWith('0000')) fallback(`${n.slice(0, 3)}0000`, 'cl-area');
  if (country === 'MT') { const m = /^([A-Z]{3}) ?\d{4}$/.exec(s); if (m) fallback(m[1], 'mt-locality'); }
  if (fam === 'FR') {
    const m = /^(\d{5}) ?CEDEX(?: ?(\d{1,2}))?$/.exec(s);
    if (m) {
      if (m[2]) {
        const alt = m[2].length === 1 ? `0${m[2]}` : m[2].replace(/^0/, '');
        add(`${m[1]}CEDEX${alt}`, 'exact');
        fallback(`${m[1]}CEDEX`, 'cedex-base', `${m[1]} CEDEX`);
      }
      fallback(m[1], 'cedex-base');
    }
  }
  if (fam === 'GB') {
    const m = /^([A-Z]{1,2}\d[A-Z\d]?) ?(\d)([A-Z]{2})?$/.exec(s);
    if (m && (m[3] || / /.test(s))) {
      if (m[3]) fallback(`${m[1]}${m[2]}`, 'gb-sector', `${m[1]} ${m[2]}`);
      fallback(m[1], 'gb-district');
    }
  }
  if (country === 'CA') { const m = /^([A-Z]\d[A-Z]) ?\d[A-Z]\d$/.exec(s); if (m) fallback(m[1], 'ca-fsa'); }
  if (country === 'NL') { const m = /^(\d{4}) ?[A-Z]{2}$/.exec(s); if (m) fallback(m[1], 'nl-pc4'); }
  if (country === 'PT' && /^\d{7}$/.test(n)) fallback(n.slice(0, 4), 'pt-cp4');
  return out;
}

export function matchKey(code) {
  const n = normalise(code);
  for (let len = 3; len >= 1; len--) {
    const head = n.slice(0, len), rest = n.slice(len);
    if (!rest || !/^[A-Z]+$/.test(head) || !/^\d/.test(rest)) continue;
    const list = PREFIXES[head] || [];
    if (list.some((cc) => FORMATS[cc]?.full.some((re) => re.test(rest)) || (FORMATS[cc]?.stored && normalise(FORMATS[cc].stored) === head))) return rest;
  }
  return n;
}

const STOP = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'near', 'of', 'on', 'or', 'the', 'to', 'with', 'am', 'auf', 'aus', 'bei',
  'das', 'dem', 'den', 'der', 'des', 'die', 'ein', 'eine', 'im', 'mit', 'nahe', 'und', 'von', 'vom', 'zu', 'zum', 'zur', 'plz', 'postleitzahl',
  'postcode', 'zip', 'cp', 'cep', 'de', 'la', 'le', 'les', 'du', 'en', 'el', 'los', 'del', 'di', 'da', 'van', 'het', 'een', 'et', 'y', 'e']);
const B_BEFORE = '(?<![\\p{L}\\p{N}])', B_AFTER = '(?![\\p{L}\\p{N}])';
const D_BEFORE = `(?<!\\p{N}${DASH}?)`, D_AFTER = `(?!${DASH}?\\p{N})`;

const DETECTORS = [
  { cls: 'distinct', shape: 'full', re: new RegExp(`${B_BEFORE}(?:${OVERSEAS}) ?1ZZ${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'extended', kind: 'eircode', re: new RegExp(`${B_BEFORE}(?:D6W|[AC-FHKNPRTV-Y]\\d{2}) ?(?=[AC-FHKNPRTV-Y0-9]{0,3}[AC-FHKNPRTV-Y])[AC-FHKNPRTV-Y0-9]{4}${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'full', re: new RegExp(`${B_BEFORE}[ABCEGHJ-NPRSTVXY]\\d[ABCEGHJ-NPR-TV-Z] ?\\d[ABCEGHJ-NPR-TV-Z]\\d${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'full', gb: true, re: new RegExp(`${B_BEFORE}(?:GIR ?0AA|([A-Z]{1,2})\\d[A-Z\\d]? ?\\d[A-Z]{2})${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'extended', kind: 'cpa', re: new RegExp(`${B_BEFORE}[A-HJ-NP-Z]\\d{4}[A-Z]{3}${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'extended', kind: 'mt-full', mt: true, re: new RegExp(`${B_BEFORE}([A-Z]{3}) ?\\d{4}${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'full', nl: true, re: new RegExp(`${B_BEFORE}\\d{4} ?([A-Z]{2})${B_AFTER}`, 'giu') },
  
  { cls: 'distinct', shape: 'full', glued: true, re: new RegExp(`${B_BEFORE}(?:(AD|HT|LV|MD|AZ|AI|L)(?: ?${DASH} ?| )?(\\d{3,4})|(BB|VG)(\\d{4,5})|NRU ?68)${B_AFTER}`, 'giu') },
  
  { cls: 'distinct', shape: 'full', hint: 'GH', upper: true, notPrefixed: true, soft: true, re: new RegExp(`${B_BEFORE}([ABCEGNUVWX][A-Z])${DASH}(\\d{3,4})(?:${DASH}\\d{4})?${B_AFTER}`, 'gu') },
  { cls: 'distinct', shape: 'full', hint: 'BN', upper: true, notPrefixed: true, spaced: ['BN'], soft: true, re: new RegExp(`${B_BEFORE}(B[A-U]|K[A-D]|P[A-E]|T[A-H])( ?\\d{4})${B_AFTER}`, 'gu') },
  { cls: 'distinct', shape: 'full', hint: 'KZ', upper: true, soft: true, re: new RegExp(`${B_BEFORE}[A-Z]\\d{2}[A-Z]\\d[A-Z]\\d${B_AFTER}`, 'gu') },
  { cls: 'distinct', shape: 'full', hint: 'IR', soft: true, re: new RegExp(`${D_BEFORE}[13-9]{5}${DASH}\\d{5}${D_AFTER}`, 'gu') },
  
  { cls: 'distinct', shape: 'full', hint: 'KY', re: new RegExp(`${B_BEFORE}KY\\d${DASH}\\d{4}${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'full', hint: 'LC', re: new RegExp(`${B_BEFORE}LC\\d{2} ?\\d{3}${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'full', hint: 'MS', re: new RegExp(`${B_BEFORE}MSR ?1[1-3]\\d0${B_AFTER}`, 'giu') },
  { cls: 'distinct', shape: 'extended', kind: 'zip+4', re: new RegExp(`${D_BEFORE}\\d{5}${DASH}\\d{4}${D_AFTER}`, 'gu') },
  { cls: 'distinct', shape: 'full', re: new RegExp(`${D_BEFORE}(?:\\d{2}${DASH}\\d{3}|\\d{3}${DASH}\\d{4}|\\d{4}${DASH}\\d{3}|\\d{5}${DASH}\\d{3})${D_AFTER}`, 'gu') },
  { cls: 'distinct', shape: 'full', re: new RegExp('(?<!\\p{N}-?)\\d{3} \\d{2}(?![ -]?\\p{N})', 'gu') },
  { cls: 'distinct', shape: 'digits', cedex: true, re: new RegExp(`${D_BEFORE}\\d{5,9}${D_AFTER}`, 'gu') },
  { cls: 'short', shape: 'digits', re: new RegExp(`${D_BEFORE}\\d{3,4}${D_AFTER}`, 'gu') },
  { cls: 'partial', shape: 'partial', re: new RegExp(`${B_BEFORE}([A-Z]{1,3})(\\d[A-Z\\d]?|\\d{2})?(?: (\\d{1,2}|[A-Z]{2}))?${B_AFTER}`, 'giu') },
];
const CEDEX_AFTER = /^((?:[\s,]+[\p{L}'\u2019-]+){0,3}?)[\s,]*(cedex)(?:[\s]*(\d{1,2}))?(?![\p{L}\p{N}])/iu;

const isUpper = (text) => text === text.toUpperCase();

export const placeText = (value) => String(value ?? '').normalize('NFKD').toLocaleLowerCase('en').replace(/[\u0300-\u036f]/g, '')
  .replace(/\u00DF/g, 'ss').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

function partialKind(text) {
  const s = spelled(text);
  let m;
  if (MT_LOCALITIES.includes(s)) return 'mt-locality';
  if ((m = /^([A-Z]{2}) ?(\d{2}|[A-Z]{2})$/.exec(s)) && BM_AREAS.has(m[1])) return 'bm';
  if (/^(?:D6W|[AC-FHKNPRTV-Y]\d{2})$/.test(s)) return 'ie-routing-key';
  if (/^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPR-TV-Z]$/.test(s)) return 'ca-fsa';
  if ((m = /^([A-Z]{1,2})\d[A-Z\d]?( \d)?$/.exec(s)) && GB_AREAS.has(m[1])) return m[2] ? 'gb-sector' : 'gb-district';
  return '';
}

function prefixedReading(text, at, letters) {
  const list = PREFIXES[String(letters).toUpperCase()] || [];
  const tail = list.length ? (/^[\dA-Za-z -]{1,12}/.exec(text.slice(at)) || [''])[0] : '';
  for (let n = tail.length; n > 0; n--) {
    const piece = tail.slice(0, n).trim();
    if (piece && list.some((cc) => plausible(piece, cc))) return true;
  }
  return false;
}

function detect(text) {
  const found = [];
  DETECTORS.forEach((detector, prio) => {
    detector.re.lastIndex = 0;
    let m;
    while ((m = detector.re.exec(text))) {
      if (!m[0]) { detector.re.lastIndex++; continue; }
      const start = m.index, end = start + m[0].length, raw = m[0];
      detector.re.lastIndex = start + 1;
      const hit = { start, end, raw, cls: detector.cls, shape: detector.shape, kind: detector.kind || '', prio, spans: [], soft: !!detector.soft };
      if (detector.gb && m[1] && !GB_AREAS.has(m[1].toUpperCase())) continue;
      if (detector.mt && !MT_LOCALITIES.includes(m[1].toUpperCase())) continue;
      if (detector.nl) {
        const letters = m[1];
        if (['SA', 'SD', 'SS'].includes(letters.toUpperCase())) continue;
        hit.nlLower = !isUpper(letters) || /^\s+\p{Lu}{2,}(?![\p{Ll}])/u.test(text.slice(end));
        hit.nlWord = letters !== letters.toUpperCase() && letters !== letters.toLowerCase();
      }
      if (detector.upper && raw !== raw.toUpperCase()) continue;

      if (detector.spaced && /^\s/.test(m[2]) && !detector.spaced.includes(m[1])) continue;
      if (detector.notPrefixed && prefixedReading(text, start + m[0].indexOf(m[2], m[1].length), m[1])) continue;
      if (detector.hint) {
        if (!plausible(raw, detector.hint)) continue;
        Object.assign(hit, { code: spelled(raw), hints: [detector.hint], hintSource: 'format' });
      }
      if (detector.glued) {
        const letters = m[1] || m[3], digits = m[1] ? m[2] : m[4];
        if (letters) {
          const cc = { AD: 'AD', HT: 'HT', LV: 'LV', MD: 'MD', AZ: 'AZ', AI: 'AI', L: 'LU', BB: 'BB', VG: 'VG' }[letters.toUpperCase()];
          if (!plausible(digits, cc)) continue;
          hit.code = digits; hit.hints = [cc];
        } else { hit.code = 'NRU68'; hit.hints = ['NR']; }
        hit.hintSource = 'format';
      }
      if (detector.cls === 'partial') {
        let kind = partialKind(raw);

        if (!kind && / /.test(raw) && (kind = partialKind(raw.split(' ')[0]))) Object.assign(hit, { raw: raw.split(' ')[0], end: start + raw.split(' ')[0].length });
        if (!kind) continue;
        hit.kind = kind; hit.lower = !isUpper(hit.raw);
        if (kind === 'bm') { hit.shape = 'full'; hit.kind = ''; }
      }
      if (detector.cedex && /^\d{5}$/.test(raw)) {
        const after = CEDEX_AFTER.exec(text.slice(end));
        if (after) {
          const cStart = end + after[1].length + after[0].slice(after[1].length).search(/cedex/i);
          const cEnd = end + after[0].length;
          hit.code = `${raw} CEDEX${after[3] ? ` ${after[3]}` : ''}`;
          hit.shape = 'extended'; hit.kind = 'cedex';
          hit.spans.push([cStart, cEnd, 'cedex']);
        }
      }
      found.push(hit);
    }
  });

  found.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.prio - b.prio || a.start - b.start);
  const taken = [], chosen = [];
  const overlaps = (s, e) => taken.some(([ts, te]) => s < te && e > ts);
  for (const hit of found) {
    const ranges = [[hit.start, hit.end], ...hit.spans.map(([s, e]) => [s, e])];
    if (ranges.some(([s, e]) => overlaps(s, e))) continue;
    taken.push(...ranges); chosen.push(hit);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

function tokens(text) {
  const out = [], re = /[^\s,;:/()[\]{}"\u201C\u201D\u201E\u00AB\u00BB!?\u00B7|]+/gu;
  let m;
  while ((m = re.exec(text))) out.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
  return out;
}
const blank = (text, ranges) => {
  let out = text;
  for (const [s, e] of ranges) out = out.slice(0, s) + ' '.repeat(e - s) + out.slice(e);
  return out;
};

const CONNECTORS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'di', 'da', 'du', 'des', 'of', 'von', 'van', 'am', 'an', 'im', 'in', 'bei', 'le', 'les']);
const PREFIX_BEFORE = new RegExp(`(^|[\\s,;(\u00B7|/])(\\p{L}{1,3})(\\s*${DASH}\\s*|\\s+)$`, 'u');
const OPENS = /^[\s,;(\u00B7|/]*$/;

const REGION_BEFORE = /(^|[\s,;(\u00B7|/])(\p{Lu}{2,3})(\s+)$/u;
const US_STATES = new Set(('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA '
  + 'RI SC SD TN TX UT VT VA WA WV WI WY').split(' '));
const AU_STATES = { NSW: [[1000, 2599], [2619, 2899], [2921, 2999]], ACT: [[200, 299], [2600, 2618], [2900, 2920]], VIC: [[3000, 3999], [8000, 8999]],
  QLD: [[4000, 4999], [9000, 9999]], SA: [[5000, 5999]], WA: [[6000, 6999]], TAS: [[7000, 7999]], NT: [[800, 999]] };
const CA_PROVINCES = { NL: 'A', NS: 'B', PE: 'C', NB: 'E', QC: 'GHJ', ON: 'KLMNP', MB: 'R', SK: 'S', AB: 'T', BC: 'V', NT: 'X', NU: 'X', YT: 'Y' };
function regionCountries(abbr, code) {
  const out = [], n = normalise(code);
  if (US_STATES.has(abbr) && plausible(code, 'US')) out.push('US');
  if (AU_STATES[abbr] && /^\d{3,4}$/.test(n) && AU_STATES[abbr].some(([from, to]) => Number(n) >= from && Number(n) <= to)) out.push('AU');
  if (CA_PROVINCES[abbr] && plausible(code, 'CA') && CA_PROVINCES[abbr].includes(n[0])) out.push('CA');
  return out;
}

const POSTAL_LABELS = new Set(['plz', 'postleitzahl', 'postcode', 'postalcode', 'zip', 'zipcode', 'cp', 'cep', 'npa', 'cap', 'pc', 'tk', 'psc']);

export function parse(raw, { countryOf = null } = {}) {
  const text = String(raw ?? '').normalize('NFKC').trim().slice(0, 80);
  const result = { raw: text, code: '', codes: [], hints: [], countryHint: '', hintSource: '', placeWords: [], weak: false, soft: false, liveReady: false,
    shape: '', kind: '', spans: [], rest: text };
  if (!text) return result;
  const hits = detect(text);
  for (const hit of hits) {
    hit.code = hit.code || spelled(hit.raw);
    hit.hints = hit.hints || [];
    hit.hintSource = hit.hintSource || '';

    const before = PREFIX_BEFORE.exec(text.slice(0, hit.start));
    if (before && !hit.hints.length) {
      const prefix = before[2], dash = new RegExp(DASH).test(before[3]);
      const pStart = hit.start - before[2].length - before[3].length;

      if (dash || (isUpper(prefix) && OPENS.test(text.slice(0, pStart).replace(/.*[,;(\u00B7|/]/s, '')))) {
        const list = (PREFIXES[prefix.toUpperCase()] || []).filter((cc) => plausible(hit.code, cc));
        if (list.length) {
          hit.hints = list;
          hit.hintSource = list.every((cc) => STORED_PREFIX[cc] && normalise(STORED_PREFIX[cc]) === prefix.toUpperCase()) ? 'format' : 'prefix';
          hit.prefixSpan = [pStart, hit.start, 'prefix'];

        }
      }
    }
    const region = !hit.hints.length && REGION_BEFORE.exec(text.slice(0, hit.start));
    if (region) {
      const list = regionCountries(region[2], hit.code);
      if (list.length === 1) {
        const end = hit.start - region[3].length;
        Object.assign(hit, { hints: list, hintSource: 'country-word', regionSpan: [end - region[2].length, end, 'country'] });
      }
    }
  }

  const withPrefix = (hit) => [[hit.start, hit.end], ...(hit.prefixSpan ? [hit.prefixSpan] : []), ...(hit.regionSpan ? [hit.regionSpan] : []), ...hit.spans];
  const wholeField = (hit, extra = []) => /^[\s,;.\u00B7|/]*$/.test(blank(text, [...withPrefix(hit), ...extra]));
  const countryWordFor = (hit) => {
    if (typeof countryOf !== 'function') return null;
    const free = blank(text, hits.flatMap(withPrefix));
    const words = tokens(free).filter((token) => /\p{L}/u.test(token.text));
    const left = words.filter((token) => token.end <= (hit.prefixSpan ? hit.prefixSpan[0] : hit.regionSpan ? hit.regionSpan[0] : hit.start)).slice(-4);
    const right = words.filter((token) => token.start >= hit.end && !hit.spans.some(([s, e]) => token.start < e && token.end > s)).slice(0, 4);
    let best = null;
    for (const side of [left, right]) {
      for (let len = Math.min(4, side.length); len >= 1; len--) {
        for (let i = 0; i + len <= side.length; i++) {
          const run = side.slice(i, i + len);
          const joined = run.map((token) => token.text).join(' ');
          if (slim(joined).length < 4 && !isUpper(joined)) continue;
          if (/\./.test(joined) && slim(joined).length < 3) continue;
          const outside = side === left ? text.slice(0, run[0].start) : text.slice(run.at(-1).end);
          if (!/^[\s\p{P}\p{S}]*$/u.test(side === left ? outside.replace(/^.*[,;(\u00B7|/]/s, '') : outside.replace(/[,;)\u00B7|/].*$/s, ''))) continue;
          const prev = i > 0 ? side[i - 1] : null;
          if (prev && CONNECTORS.has(prev.text.toLowerCase())) continue;
          if (side === left && i === 0 && CONNECTORS.has((tokens(text.slice(0, run[0].start)).at(-1)?.text || '').toLowerCase())) continue;
          const cc = String(countryOf(joined) || '').toUpperCase();
          if (!cc || !plausible(hit.code, cc)) continue;
          if (hit.hints.length && !hit.hints.some((h) => familyOf(h) === familyOf(cc))) continue;
          const distance = side === left ? side.length - (i + len) : i;
          if (slim(joined).length <= 3 && distance > 0) continue;
          if (!best || len > best.len || (len === best.len && distance < best.distance)) best = { cc, len, distance, start: run[0].start, end: run.at(-1).end };
        }
      }
    }
    return best;
  };
  let chosen = [], weak = null;
  const weaks = [];
  for (const hit of hits) {
    const word = countryWordFor(hit);
    if (word) {
      hit.countrySpan = [word.start, word.end, 'country'];
      if (!hit.hints.length) { hit.hints = [word.cc]; hit.hintSource = 'country-word'; }
    }
    const alone = wholeField(hit, hit.countrySpan ? [hit.countrySpan] : []);

    const shortArea = hit.cls === 'partial' && !hit.hints.length && /^[A-Z]\d$/i.test(normalise(hit.raw));
    if ((hit.cls === 'distinct' && !hit.nlLower) || ((alone || hit.hints.length) && !hit.nlWord && !shortArea)) { chosen.push(hit); continue; }

    if (hit.nlLower) {
      Object.assign(hit, { cls: 'short', raw: hit.raw.slice(0, 4), code: hit.raw.slice(0, 4), end: hit.start + 4, shape: 'digits', kind: '' });
      weak = weak || hit; weaks.push(hit);
    } else if (hit.cls === 'short') { weak = weak || hit; weaks.push(hit); }
    else if (hit.cls === 'partial' && !hit.lower) { weak = weak || hit; weaks.push(hit); }
  }

  for (const hit of chosen) {
    if (hit.hints.length) continue;
    const families = new Set(Object.keys(FORMATS).filter((cc) => formOf(hit.code, cc, { strict: true })).map(familyOf));
    if (families.size === 1 && hit.cls !== 'short' && hit.shape !== 'digits') { hit.hints = [...families]; hit.hintSource = 'format'; }
  }

  const edgeWeak = weaks.find((hit) => /^[\s\p{P}\p{S}]*$/u.test(text.slice(0, hit.start)) || /^[\s\p{P}\p{S}]*$/u.test(text.slice(hit.end)));
  const main = chosen.at(-1) || edgeWeak || weak;
  if (!main) return result;
  result.weak = !chosen.length;
  result.soft = !!main.soft && main.hintSource === 'format';
  result.code = main.code;
  result.codes = chosen.map((hit) => hit.code).filter((code, i, list) => list.indexOf(code) === i);
  result.hints = [...main.hints];
  result.countryHint = result.hints.length === 1 ? result.hints[0] : '';
  result.hintSource = result.hints.length ? main.hintSource : '';
  result.shape = main.shape === 'digits' && main.kind ? 'extended' : main.shape;
  result.kind = main.kind || (main.cls === 'partial' ? partialKind(main.raw) : '');
  for (const hit of result.weak ? [main] : chosen) {
    result.spans.push([hit.start, hit.end, 'code']);
    if (hit.prefixSpan) result.spans.push(hit.prefixSpan);
    if (hit.regionSpan) result.spans.push(hit.regionSpan);
    if (hit.countrySpan) result.spans.push(hit.countrySpan);
    result.spans.push(...hit.spans);
  }
  result.spans.sort((a, b) => a[0] - b[0]);

  const free = blank(text, result.spans.map(([s, e]) => [s, e]));
  const words = tokens(free);
  const left = words.filter((token) => token.end <= main.start).slice(-4), right = words.filter((token) => token.start >= main.end).slice(0, 4);
  const place = [];
  for (const token of [...left, ...right]) {
    for (const word of placeText(token.text)) {
      if (word.length > 1 && !/^\d+$/.test(word) && !STOP.has(word) && !place.includes(word)) place.push(word);
    }
  }
  result.placeWords = place;
  result.rest = restAfter(result, { dropCode: !result.weak });
  const compact = normalise(result.code);
  result.liveReady = result.weak ? place.some((word) => word.length >= 4) : (compact.length >= 4 || result.hints.length > 0);
  return result;
}

export function restAfter(parsed, { placeMatched = [], dropCode = true } = {}) {
  const text = String(parsed?.raw ?? '');
  if (!text) return '';
  const spans = (parsed.spans || []).filter(([, , type]) => type !== 'code' || dropCode);
  let free = blank(text, spans.map(([s, e]) => [s, e]));
  const codeStarts = (parsed.spans || []).filter(([, , type]) => type === 'code').map(([s]) => s);
  const matched = new Set([].concat(placeMatched || []).flatMap((word) => placeText(word)));
  const kept = [], list = tokens(free);
  let placeAt = -2;
  list.forEach((token, index) => {
    const words = placeText(token.text);
    if (!words.length) return;
    
    if (matched.size && (words.every((word) => matched.has(word))
      || (words.length > 1 && /[-\u2010-\u2014]/.test(token.text) && words.some((word) => matched.has(word))))) { placeAt = index; return; }

    if (placeAt === index - 1 && /^\d{1,2}(?:er|e|eme|ème|st|nd|rd|th|\.)?$/iu.test(token.text)) return;

    const touching = codeStarts.some((s) => s >= token.end && /^[\s\-\u2010-\u2014]*$/.test(text.slice(token.end, s)));
    if (dropCode && touching && (/^\p{L}$/u.test(token.text) || /^\p{L}{1,3}[-\u2010-\u2014]$/u.test(token.text))) return;

    if (dropCode && touching && POSTAL_LABELS.has(slim(token.text))) return;
    kept.push(token.text);
  });
  return kept.join(' ');
}

/* ── Precision: what a stored point stands for ─────────────────────────────
   `rank`: finer first. A place is represented by its finest row, and in a
   reverse lookup rank 0 yields to any other row. `note`: the honest words for
   the reader ('' = an ordinary postcode point, which is already approximate).
   `point: false`: the record names a counter or a zone, never a map centre. */
const APPROX = 'approximate area';
export const PRECISION = Object.freeze({
  'postcode-address-centroid': { rank: 5, note: '' },
  'postcode-area': { rank: 4, note: '' },
  'post-office-point': { rank: 4, note: 'post office location' },
  'postcode-sector': { rank: 3, note: '' },
  'postcode-district': { rank: 3, note: '' },
  'postcode-pc4': { rank: 3, note: '' },
  'postcode-fsa': { rank: 3, note: '' },
  'postcode-cp4': { rank: 3, note: '' },
  'postal-district-prefix': { rank: 3, note: `${APPROX} (district centre)` },
  'postcode-address-sample': { rank: 3, note: `${APPROX} (few addresses)` },
  'postcode-sector-point': { rank: 3, note: `${APPROX} (postal sector)` },
  'postcode-locality': { rank: 2, note: `${APPROX} (town centre)` },
  'postcode-place-centroid': { rank: 2, note: `${APPROX} (place centre)` },
  'locality-centre': { rank: 2, note: `${APPROX} (town centre)` },
  'municipality-centre': { rank: 2, note: `${APPROX} (municipality centre)` },
  'postcode-zone-centre': { rank: 2, note: `${APPROX} (zone centre)` },
  'postcode-prefix-or-major-area': { rank: 2, note: APPROX },
  'estimated-area': { rank: 2, note: APPROX },
  'postcode-wide-area': { rank: 1, note: `${APPROX} (wide postcode area)` },
  'legacy-postcode': { rank: 0, note: `former postcode system, ${APPROX}` },
  'postcode-special-use': { rank: 0, note: `special-use postcode, ${APPROX}` },
  'postcode-no-point': { rank: 0, note: 'no map position', point: false },
  'post-office-code': { rank: 0, note: 'post office code, no map position', point: false },
  'postcode-zone': { rank: 0, note: 'postcode zone, no map position', point: false },
});
export const NO_POINT_PRECISION = Object.freeze(Object.keys(PRECISION).filter((key) => PRECISION[key].point === false));

/** Rank and note of any precision value, known or not ("osm-address-centroid", "commune-centre"). */
export function precisionOf(value) {
  const key = String(value || 'postcode-area');
  if (PRECISION[key]) return PRECISION[key];
  if (/legacy|former|historic/.test(key)) return PRECISION['legacy-postcode'];
  if (/special|unique|large-user|bulk/.test(key)) return PRECISION['postcode-special-use'];
  if (/wide/.test(key)) return PRECISION['postcode-wide-area'];
  if (/zone/.test(key)) return PRECISION['postcode-zone-centre'];
  if (/municipal|commune|county|admin/.test(key)) return PRECISION['municipality-centre'];
  if (/centre|center|locality|town|city|village/.test(key)) return PRECISION['locality-centre'];
  if (/sample/.test(key)) return PRECISION['postcode-address-sample'];
  if (/centroid|address|boundary/.test(key)) return PRECISION['postcode-address-centroid'];
  return { rank: 3, note: APPROX };
}

/* ── validate(): one code against one country ──────────────────────────── */
/**
 * @returns {{input:string,country:string,valid:boolean,plausible:boolean,system:string,parent:string,
 *   form:string,normalized:string,spelled:string,keys:Array<{key:string,match:string,kind:string,to:string}>,reason:string}}
 */
export function validate(code, country) {
  const cc = String(country ?? '').trim().toUpperCase();
  const f = FORMATS[cc];
  const base = { input: String(code ?? ''), country: cc, normalized: normalise(code), spelled: spelled(code) };
  if (!f) return { ...base, valid: false, plausible: false, system: 'unknown', parent: '', form: '', keys: [], reason: 'unknown-country' };
  const parent = parentOf(cc);
  if (f.system === 'none') return { ...base, valid: false, plausible: false, system: 'none', parent, form: '', keys: [], reason: 'no-postal-system' };
  if (!base.normalized) return { ...base, valid: false, plausible: false, system: f.system, parent, form: '', keys: [], reason: 'empty' };
  const form = formOf(code, cc);
  const partial = !!form && f.partial.some(([kind]) => kind === form);
  const valid = !!form && !partial;
  return { ...base, valid, plausible: !!form, system: f.system, parent, form, keys: form ? keysFor(code, cc) : [],
    reason: valid ? '' : partial ? 'partial-code' : 'pattern-mismatch' };
}

/** Countries whose grammar accepts this code (strict spelling first, compact second). */
export function countriesFor(code) {
  const strict = Object.keys(FORMATS).filter((cc) => formOf(code, cc, { strict: true }));
  return strict.length ? strict : Object.keys(FORMATS).filter((cc) => formOf(code, cc));
}

/** The grammar as plain data (regex sources): for data/grammar.json and other languages. */
export function grammarData() {
  const src = (re) => re.source.replace(/^\^\(\?:/, '').replace(/\)\$$/, '');
  return {
    version: VERSION,
    noPostalSystem: [...NO_POSTAL_SYSTEM],
    postalParent: { ...POSTAL_PARENT },
    storedPrefix: { ...STORED_PREFIX },
    gbAreas: [...GB_AREAS].sort(),
    mtLocalities: [...MT_LOCALITIES],
    precision: Object.fromEntries(Object.entries(PRECISION).map(([key, value]) => [key, { ...value }])),
    formats: Object.fromEntries(Object.entries(FORMATS).map(([cc, f]) => [cc, f.system === 'none' ? { system: 'none' } : {
      system: f.system, ...(f.parent ? { parent: f.parent } : {}), ...(f.stored ? { stored: f.stored } : {}),
      full: f.full.map(src), partial: f.partial.map(([kind, re]) => [kind, src(re)]), extended: f.extended.map(([kind, re]) => [kind, src(re)]),
    }])),
  };
}

export default Object.freeze({
  VERSION, FORMATS, PREFIXES, POSTAL_PARENT, NO_POSTAL_SYSTEM, STORED_PREFIX, MT_LOCALITIES, GB_AREAS, PRECISION, NO_POINT_PRECISION,
  parse, family, familyOf, parentOf, plausible, formOf, keysFor, normalise, spelled, matchKey, restAfter, normaliseText, placeText,
  precisionOf, validate, countriesFor, grammarData,
});
