/* @shadojus/open-postcodes — the postal directory.
 *
 * A location aid, never proof of a deliverable address. The directory is a
 * local, read-only SQLite file built by tools/build-data.mjs (GeoNames TSV,
 * optional NDJSON extracts, the bundled seed). Without a built file the
 * bundled ~230-row global seed is loaded into an in-memory SQLite database,
 * so both modes run the same indexed queries. No query ever leaves the host.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import * as G from './grammar.mjs';
import { COUNTRIES, countryCode, countryName } from './countries.mjs';

export { G as grammar };
export { COUNTRIES, countryCode, countryName };
export const { PRECISION, NO_POINT_PRECISION, precisionOf, validate, parse: parseRaw, normalise, spelled, keysFor, plausible, family, parentOf,
  FORMATS, NO_POSTAL_SYSTEM, POSTAL_PARENT, STORED_PREFIX, countriesFor } = G;

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(here, '..', 'data');
export const SEED_FILE = path.join(DATA_DIR, 'seed.json');
export const WORLD_CATALOG_FILE = path.join(DATA_DIR, 'world-places-postcodes.json.gz');
export const SOURCES_FILE = path.join(DATA_DIR, 'SOURCES.json');
export const DEFAULT_DB = process.env.OPEN_POSTCODES_DB || path.join(DATA_DIR, 'postcodes.sqlite');
export const VERSION = '1.0.0';
export const POSTCODE_MAX_LENGTH = 20;
const NO_POSTAL_SET = new Set(NO_POSTAL_SYSTEM);

/** parse() with the 250 country names and aliases ("Italien 28100", "Sydney NSW 2000"). */
export const parse = (raw, options = {}) => G.parse(raw, { countryOf: countryCode, ...options });
export const normalisePostcode = (value) => String(value ?? '').normalize('NFKC').trim().toUpperCase().replace(/[\s\-\u2010-\u2014]+/g, '');
/** Keep the entered spelling; never silently truncate a code into another code. */
export function postcodeInput(value) {
  const text = String(value ?? '').normalize('NFKC').trim();
  return text.length <= POSTCODE_MAX_LENGTH && !/[\p{Cc}\p{Cf}<>]/u.test(text) ? text : null;
}

/* ── Schema ─────────────────────────────────────────────────────────────── */
export const postcodeTableSql = (name) => `CREATE TABLE ${name} (
  country TEXT NOT NULL, code TEXT NOT NULL, normalized TEXT NOT NULL,
  place TEXT NOT NULL, region TEXT NOT NULL DEFAULT '', district TEXT NOT NULL DEFAULT '',
  lat REAL, lng REAL, accuracy INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL, precision TEXT NOT NULL DEFAULT 'postcode-area',
  CHECK ((lat IS NULL AND lng IS NULL) OR (lat IS NOT NULL AND lng IS NOT NULL AND lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180))
);`;
export const SCHEMA_VERSION = 2;
export const POSTCODE_SCHEMA = `
PRAGMA user_version=${SCHEMA_VERSION};
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
${postcodeTableSql('postal')}
CREATE INDEX postal_code_country ON postal(normalized, country);
CREATE INDEX postal_point ON postal(lat, lng);
`;

export const distanceKm = (a, b, c, d) => {
  const r = Math.PI / 180, x = Math.sin((c - a) * r / 2), y = Math.sin((d - b) * r / 2);
  return 12742 * Math.asin(Math.min(1, Math.sqrt(x * x + Math.cos(a * r) * Math.cos(c * r) * y * y)));
};

/* ── Row rules ──────────────────────────────────────────────────────────── */
/** US military mail (APO/FPO/DPO AA|AE|AP) is a routing label, not a place. */
export const isMilitaryMail = (row) => row?.country === 'US' && /^[ADF]PO A[AEP]$/.test(String(row.place || '').trim());
/* Germany's accuracy-0 rows are mostly bulk recipients: a firm, an office or a
   clinic with its own postcode ("Finanzamt Berlin"). Elsewhere accuracy 0 is
   an ordinary locality (Romania, Japan, Norway, South Africa), so the rule
   names the pattern and the country instead of the accuracy. */
const ORGANISATION = /(?<![\p{L}\p{N}])(?:gmbh|mbh|ag|kg|kgaa|ohg|gbr|se|eg|e\.\s?v|co|ltd|inc|agentur|finanzamt|amtsgericht|landgericht|landratsamt|stadtverwaltung|gemeindeverwaltung|kreisverwaltung|verwaltung|rathaus|versorgungsamt|zollamt|hauptzollamt|klinikum|krankenhaus|sparkasse|kreissparkasse|volksbank|bank|versicherung|krankenkasse|aok|ikk|bkk|telekom|deutsche post|zustellstützpunkt|filiale|verlag|postfach|handelskammer|handwerkskammer|justizvollzugsanstalt|bundesamt|landesamt|ministerium|steuerberater|rechtsanwalt|rechtsanwälte|universität|hochschule|team|stadt|radio|rundfunk|fernsehen|jobcenter|arbeitsagentur|bundesagentur|inkasso|lotto|versand|logistik|kaufhaus|warenhaus|bausparkasse|landesbank|girozentrale|barmer|dak|techniker)(?![\p{L}\p{N}])/iu;
/* Office words at the END of a compound ("Staatsanwaltschaft", "Bezirksamt",
   "Familienkasse", "Stadtwerke") and the forms only a firm writes: an
   all-lowercase name, a capitals word of three letters or more, digits, "&" or "+". */
const OFFICE_WORD = /\p{L}*(?:amt|ämter|gericht|kasse|klinik|kliniken|klinikum|hospital|versicherung|versicherungen|versicherungsanstalt|bibliothek|bücherei|institut|ministerium|staatsminister|werke|anwaltschaft|knappschaft|genossenschaft|gemeinschaft|präsidium|regierung|vertretung|generalvikariat|kirchenrat|landeskirchenstelle|theater|airways|reisen|shop|service|services|systems|club)(?![\p{L}\p{N}])/iu;
const FIRM_FORM = (name) => /\p{Lu}{3,}/u.test(name.replace(/\p{Lu}\p{Ll}+/gu, '')) || /[\d&+]/.test(name) || (/\p{L}/u.test(name) && name === name.toLowerCase());
/** German bulk recipient: accuracy 0 and a firm/office name. Yields to any real place in reverse lookups. */
export const isBulkRecipient = (row) => {
  if (row?.country !== 'DE' || Number(row.accuracy)) return false;
  const name = String(row.place || '').trim();
  return ORGANISATION.test(name) || OFFICE_WORD.test(name) || FIRM_FORM(name);
};

/* GeoNames ships Guernsey, Jersey and the Isle of Man inside GB ("JE3 6AA"
   country GB). The builder moves them; older files are read the same way. */
export const CROWN_DEPENDENCIES = Object.freeze({ GY: 'GG', JE: 'JE', IM: 'IM' });
const CROWN = new Set(Object.values(CROWN_DEPENDENCIES));
const GB_FAMILY = new Set(['GB', ...CROWN]);
export const crownCountry = (row) => {
  if (row?.country !== 'GB' || !/^(?:GY|JE|IM)\d/.test(String(row.normalized || normalisePostcode(row.code)))) return row;
  return { ...row, country: CROWN_DEPENDENCIES[String(row.normalized || normalisePostcode(row.code)).slice(0, 2)] };
};
const sqlCountries = (fam) => (fam.some((cc) => CROWN.has(cc)) && !fam.includes('GB') ? [...fam, 'GB'] : fam);
const ownRows = (rows, fam) => {
  const mapped = rows.map(crownCountry);
  return fam.length ? mapped.filter((row) => fam.includes(row.country)) : mapped;
};

export const rowHasPoint = (row) => !!row && !NO_POINT_PRECISION.includes(row.precision) && row.lat != null && row.lng != null
  && Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lng)) && Math.abs(Number(row.lat)) <= 90 && Math.abs(Number(row.lng)) <= 180;

/* A place name that names nothing: the code itself, digits, a placeholder, one letter. */
const PLACEHOLDER = /^(?:n\/?a|null|none|unknown|unbekannt|test|tbd|todo|x+|-+|\?+|\.+|fpo|apo|dpo)$/i;
export function placeName(row) {
  const name = String(row?.place ?? '').trim();
  if (!name || !/\p{L}/u.test(name) || PLACEHOLDER.test(name)) return '';
  if (row.code && normalisePostcode(name) === normalisePostcode(row.code)) return '';
  const own = /geonames/.test(String(row.source || ''));
  if (!own && (/^\p{Lu}{1,2}$/u.test(name) || [...name].length < 2)) return '';
  return name;
}

const byText = (a, b) => (a === b ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : 1);
const byListing = (a, b) => byText(a.country, b.country) || byText(a.place, b.place) || byText(a.region, b.region) || byText(a.lat, b.lat) || byText(a.lng, b.lng);
const OFFICE = new Set(['post-office-code', 'post-office-point']);
const MAX_KEYS = 16;
const FALLBACK_COUNTRIES = Object.freeze(['US', 'PR', 'VI', 'GU', 'AS', 'MP', 'UM', 'FM', 'MH', 'PW', 'IE', 'BR', 'AR', 'CN', 'TW', 'CL', 'MT',
  'FR', 'GP', 'MQ', 'GF', 'RE', 'YT', 'PM', 'BL', 'MF', 'NC', 'PF', 'WF', 'MC', 'GB', 'GG', 'JE', 'IM', 'CA', 'NL', 'PT', 'GH']);
const recipientName = (row, name) => precisionOf(row.precision) === PRECISION['postcode-special-use'] && (ORGANISATION.test(name) || OFFICE_WORD.test(name));

/** A stored row → the public match shape. */
export function toMatch(row) {
  const name = placeName(row), recipient = !!name && recipientName(row, name), kind = precisionOf(row.precision);
  return {
    code: row.code,
    // Office and zone labels are not a town; a recipient's name is not a town either.
    place: OFFICE.has(row.precision) || row.precision === 'postcode-zone' || recipient ? '' : name,
    ...(OFFICE.has(row.precision) ? { office: row.place } : {}),
    ...(row.precision === 'postcode-zone' ? { zone: row.place } : {}),
    ...(recipient ? { recipient: name } : {}),
    district: row.district || '', region: row.region || '',
    country: row.country, countryName: countryName(row.country),
    lat: row.lat ?? null, lng: row.lng ?? null,
    // Postal centroids are always approximate, even at source accuracy 6.
    approximate: true, precision: row.precision || 'postcode-area', precisionRank: kind.rank,
    ...(kind.note ? { precisionNote: kind.note } : {}),
    accuracy: row.accuracy || 0, source: row.source,
    ...(isBulkRecipient(row) ? { bulkRecipient: true } : {}),
  };
}

const marks = (n) => Array.from({ length: n }, () => '?').join(',');

/* ── Sources & share-alike ──────────────────────────────────────────────── */
const SHARE_ALIKE = /odbl|by-sa|share.?alike/i;
/** Does the licence ask the same of whoever passes the rows on (ODbL, CC BY-SA)? */
export const isShareAlike = (source) => !!source && (source.shareAlike === true
  || (source.shareAlike !== false && SHARE_ALIKE.test(String(source.license || ''))));
export const licenceSlug = (license) => {
  const text = String(license || '');
  if (/odbl|open database licen[cs]e/i.test(text)) return 'odbl';
  const sa = /by-sa\D*(\d+(?:\.\d+)?)?/i.exec(text);
  if (sa) return `cc-by-sa${sa[1] ? `-${sa[1].replace('.', '-')}` : ''}`;
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'share-alike';
};
/** One download per licence, never two share-alike licences in one file. */
export function shareAlikeGroups(sources = []) {
  const groups = new Map();
  for (const source of [].concat(sources || [])) {
    if (!source?.id || !isShareAlike(source)) continue;
    const slug = licenceSlug(source.license);
    const group = groups.get(slug) || groups.set(slug, { slug, license: String(source.license || 'share-alike'), licenseUrl: '', ids: [], sources: [] }).get(slug);
    if (!group.licenseUrl && /^https:\/\//.test(String(source.licenseUrl || ''))) group.licenseUrl = source.licenseUrl;
    if (!group.ids.includes(source.id)) { group.ids.push(source.id); group.sources.push(source); }
  }
  return [...groups.values()];
}

export const CSV_COLUMNS = Object.freeze(['country', 'code', 'place', 'region', 'district', 'lat', 'lng', 'accuracy', 'precision', 'source']);
const TEXT_COLUMNS = new Set(['country', 'code', 'place', 'region', 'district', 'precision', 'source']);
/* RFC 4180 quoting; a text cell a spreadsheet would run as a formula
   ("=…", "+…", "-…", "@…", tab, CR) gets a leading apostrophe. */
export function csvCell(value, column = 'place') {
  let text = value == null ? '' : String(value);
  if (TEXT_COLUMNS.has(column) && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
/* A notice line is a row like the data: "#" in the first cell, the text
   quoted in the second, the rest empty — every reader sees ten columns. */
const comment = (text) => ['#', csvCell(String(text).replace(/[\r\n]+/g, ' ')), ...CSV_COLUMNS.slice(2).map(() => '')].join(',');
export function shareAlikeNotice(group, builtAt = '') {
  const lines = [
    comment(`Postcode rows derived from sources under ${group.license}${group.licenseUrl ? ` (${group.licenseUrl})` : ''}.`),
    comment(`These rows are made available under the same licence (${group.license}). Keep this notice and the attributions below when you pass them on.`),
  ];
  for (const source of group.sources) {
    lines.push(comment(`Source: ${source.attribution || source.name || source.id}${source.dataDate ? `, data as of ${source.dataDate}` : ''}${source.retrievedAt ? `, retrieved ${source.retrievedAt}` : ''}.`));
  }
  lines.push(comment(`Built with @shadojus/open-postcodes${builtAt ? ` from a directory of ${String(builtAt).slice(0, 10)}` : ''}. Points are approximate location aids, not verified addresses. Lines starting with # are this notice.`));
  lines.push(comment('UTF-8. A text cell that begins with =, +, -, @ or a tab carries a leading apostrophe, so that a spreadsheet does not run it as a formula.'));
  return lines;
}

export const readSources = (file = SOURCES_FILE) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).sources || []; } catch { return []; }
};
export const readSeed = (file = SEED_FILE) => JSON.parse(fs.readFileSync(file, 'utf8'));
export function readWorldCatalog(file = WORLD_CATALOG_FILE) {
  if (!file || !fs.existsSync(file)) return [];
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  const precs = raw.precisions || ['postcode-area'];
  const srcs = raw.sources || ['geonames-postal'];
  return (raw.rows || []).map((t) => ({
    country: t[0],
    code: t[1] || '',
    place: t[2] || '',
    region: t[3] || '',
    district: t[4] || '',
    lat: t[5],
    lng: t[6],
    accuracy: t[7] || 0,
    precision: precs[t[8]] || 'locality-centre',
    source: srcs[t[9]] || 'geonames-cities',
  }));
}

/** Insert rows into an open database that already has POSTCODE_SCHEMA. Returns rowid spans per source. */
export function insertRows(db, rows) {
  const insert = db.prepare(`INSERT INTO postal (country, code, normalized, place, region, district, lat, lng, accuracy, source, precision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const spans = {}, counts = {};
  for (const raw of rows) {
    const row = crownCountry({ ...raw, normalized: normalisePostcode(raw.code) });
    const lat = Number.isFinite(Number(row.lat)) && row.lat !== null && row.lat !== '' ? Number(row.lat) : null;
    const lng = lat === null || !Number.isFinite(Number(row.lng)) || row.lng === null || row.lng === '' ? null : Number(row.lng);
    const { lastInsertRowid } = insert.run(String(row.country).toUpperCase(), String(row.code ?? ''), row.normalized, String(row.place || ''), String(row.region || ''),
      String(row.district || ''), lng === null ? null : lat, lng, Number(row.accuracy) || 0, String(row.source || 'unknown'), String(row.precision || 'postcode-area'));
    const id = Number(lastInsertRowid), src = String(row.source || 'unknown');
    spans[src] = spans[src] ? [Math.min(spans[src][0], id), Math.max(spans[src][1], id)] : [id, id];
    counts[row.country] = counts[row.country] || { rows: 0, precision: new Set(), sources: new Set() };
    counts[row.country].rows++; counts[row.country].precision.add(row.precision || 'postcode-area'); counts[row.country].sources.add(src);
  }
  return { spans, counts };
}
/** The manifest stored in metadata('manifest'). */
export function buildManifest({ counts, spans, sources, builtAt = new Date().toISOString(), mode = 'full', note = '' }) {
  const countries = {};
  for (const [cc, entry] of Object.entries(counts).sort()) {
    const isNoPostal = NO_POSTAL_SET.has(cc);
    countries[cc] = {
      rows: entry.rows,
      coverage: isNoPostal ? 'no-postal-system' : (mode === 'seed' ? 'sample' : 'partial'),
      ...(isNoPostal ? { postalSystem: 'none' } : {}),
      precision: [...entry.precision].sort(),
      sources: [...entry.sources].sort(),
    };
  }
  for (const cc of NO_POSTAL_SYSTEM) if (!countries[cc]) countries[cc] = { rows: 0, coverage: 'no-postal-system', postalSystem: 'none' };
  const used = new Set(Object.keys(spans));
  return {
    version: SCHEMA_VERSION, builtAt, mode, complete: false,
    note: note || 'Available local records only; worldwide completeness is not verified. Postal points are approximate.',
    rows: Object.values(counts).reduce((sum, entry) => sum + entry.rows, 0),
    sources: sources.filter((source) => used.has(source.id)).map((source) => ({ ...source, rowids: spans[source.id] })),
    countries,
  };
}

function openSeed(seedFile, sourcesFile, worldCatalogFile = WORLD_CATALOG_FILE) {
  const seed = readSeed(seedFile);
  const worldRows = seedFile === SEED_FILE ? readWorldCatalog(worldCatalogFile) : [];
  const db = new DatabaseSync(':memory:');
  db.exec(POSTCODE_SCHEMA);
  db.exec('BEGIN');
  const { spans, counts } = insertRows(db, [...(seed.rows || []), ...worldRows]);
  db.exec('COMMIT');
  const manifest = buildManifest({ counts, spans, sources: readSources(sourcesFile), builtAt: seed.builtAt, mode: 'seed', note: seed.note });
  db.prepare("INSERT INTO metadata (key, value) VALUES ('manifest', ?)").run(JSON.stringify(manifest));
  return { db, manifest };
}

/**
 * Open the directory. `file`: a SQLite file from tools/build-data.mjs; when it
 * does not exist (or `seedOnly`), the bundled seed is loaded into memory.
 */
export function createPostcodeDirectory({ file = DEFAULT_DB, seed = SEED_FILE, sources = SOURCES_FILE, seedOnly = false } = {}) {
  let db = null, manifest = null, mode = '', signature = '';
  const ready = () => {
    if (db) return db;
    if (!seedOnly && file && fs.existsSync(file)) {
      const candidate = new DatabaseSync(file, { readOnly: true });
      try {
        const version = candidate.prepare('PRAGMA user_version').get().user_version;
        if (version !== 1 && version !== 2) throw new Error(`unsupported postal schema ${version}`);
        const meta = candidate.prepare("SELECT value FROM metadata WHERE key='manifest'").get();
        const parsed = JSON.parse(meta?.value || '{}');
        if (!parsed.countries) throw new Error('postal manifest missing');
        candidate.exec('PRAGMA query_only=ON;');
        const stat = fs.statSync(file);
        db = candidate; manifest = parsed; mode = 'sqlite'; signature = `${stat.size}:${stat.mtimeMs}`;
      } catch (error) { candidate.close(); throw error; }
    } else {
      ({ db, manifest } = openSeed(seed, sources));
      mode = 'seed'; signature = `seed:${manifest.builtAt}:${manifest.rows}`;
    }
    return db;
  };

  const coverage = (country = '') => {
    ready();
    if (!country) return { ...manifest, complete: false };
    const cc = countryCode(country);
    const entry = manifest.countries[cc] || {};
    return { ...entry, country: cc, coverage: entry.coverage || 'not-loaded', complete: false };
  };
  /** Does the country use postcodes at all, and does this directory hold any? */
  const status = (country) => {
    const cc = countryCode(country);
    if (!cc) return { country: '', name: '', hasPostalCodes: false, coverage: 'unknown', postalSystem: '', postalParent: '', rows: 0 };
    const entry = coverage(cc), format = FORMATS[cc];
    const none = NO_POSTAL_SET.has(cc) || format?.system === 'none' || entry.coverage === 'no-postal-system';
    return {
      country: cc, name: countryName(cc), hasPostalCodes: !none, rows: Number(entry.rows) || 0,
      coverage: none ? 'no-postal-system' : entry.coverage,
      postalSystem: none ? 'none' : format?.system || 'own',
      postalParent: parentOf(cc) || '',
    };
  };
  const queryCoverage = (cc, matches = []) => {
    if (cc) return coverage(cc);
    const used = new Set(matches.map((match) => match.source));
    return {
      complete: false, builtAt: manifest.builtAt, mode: manifest.mode, rows: manifest.rows || 0,
      note: manifest.note,
      sources: (manifest.sources || []).filter((source) => used.has(source.id)).map(({ id, attribution, license, url }) => ({ id, attribution, license, url })),
    };
  };

  /* Keys of one code: exact, stored prefix and — for `locate` — the coarser
     fallbacks of every country whose form it has. One indexed IN query reads
     them all; per row only the keys of ITS country count. */
  const keyPlan = (code, fam, { fallback }) => {
    const exact = normalisePostcode(code);
    const byCountry = new Map();
    const countries = fam.length ? fam : [...new Set([...Object.keys(STORED_PREFIX), ...(fallback ? FALLBACK_COUNTRIES : [])])];
    for (const cc of countries) {
      if (!plausible(code, cc)) continue;
      byCountry.set(cc, keysFor(code, cc).filter((key) => key.match !== 'fallback' || fallback));
    }
    const keys = [exact];
    for (const list of byCountry.values()) for (const key of list) if (!keys.includes(key.key) && keys.length < MAX_KEYS) keys.push(key.key);
    /* A British key without its space is two codes: "M25" is the district M25
       (Prestwich) and the sector "M2 5" (Manchester). Where the typed form has
       a space, a GB-family row counts only with the same outward part. */
    const typed = spelled(code);
    const sameOutward = (row, form) => !GB_FAMILY.has(row.country) || !form.includes(' ') || spelled(row.code).split(' ')[0] === form.split(' ')[0];
    const matchOf = (row) => {
      if (!row.normalized) return null;
      if (row.normalized === exact) return sameOutward(row, typed) ? { match: 'exact', kind: '', to: '', rank: 0 } : null;
      const list = byCountry.get(row.country) || [];
      const key = list.find((entry) => entry.key === row.normalized && sameOutward(row, entry.to || ''));
      return key ? { match: key.match, kind: key.kind, to: key.to, rank: list.indexOf(key) } : null;
    };
    return { exact, keys, matchOf };
  };

  const prelude = (code, country) => {
    const entered = postcodeInput(code), normalized = normalisePostcode(entered), cc = countryCode(country);
    if (String(country ?? '').trim() && !cc) return { error: 'country_unknown', entered, cc };
    if (!entered || !normalized || normalized.length > POSTCODE_MAX_LENGTH) return { error: 'invalid_query', entered, cc };
    return { entered, normalized, cc };
  };

  /** Rows stored under one code (exact or stored prefix), each country's best row first. */
  const search = (code, { country = '', limit = 20 } = {}) => {
    const current = ready();
    const pre = prelude(code, country);
    const result = { status: 'ok', query: pre.entered ?? '', country: pre.cc || '', matches: [], truncated: false, coverage: null };
    if (pre.error) return { ...result, status: pre.error, coverage: queryCoverage(pre.cc || '') };
    const cap = Math.min(50, Math.max(1, Number(limit) || 20));
    const fam = pre.cc ? family(pre.cc) : [];
    const plan = keyPlan(pre.entered, fam, { fallback: false });
    const sqlFam = sqlCountries(fam);
    let rows = current.prepare(`SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY country
        ORDER BY (lat IS NULL), accuracy DESC, place, region, lat, lng) AS country_rank
      FROM postal WHERE normalized IN (${marks(plan.keys.length)})${sqlFam.length ? ` AND country IN (${marks(sqlFam.length)})` : ''})
      ORDER BY country_rank, country, place, region, lat, lng LIMIT ?`).all(...plan.keys, ...sqlFam, (cap + 1) * 4);
    rows = ownRows(rows, fam).filter((row) => plan.matchOf(row)).slice(0, cap + 1);
    result.truncated = rows.length > cap;
    result.matches = rows.slice(0, cap).sort(byListing).map(toMatch);
    result.coverage = queryCoverage(pre.cc, result.matches);
    if (!result.matches.length) result.status = pre.cc && coverage(pre.cc).coverage === 'not-loaded' ? 'unavailable' : 'not_found';
    return result;
  };

  /* Every row of one code with the coarser fallbacks (ZIP+4 → ZIP, Eircode →
     routing key, CEDEX → base, GB unit → sector → district, …). Per country
     only its finest level stays. Rows with a map point become `points`;
     office, zone and point-less rows `noPoint`. */
  const locate = (code, { country = '', limit = 2000 } = {}) => {
    const current = ready();
    const pre = prelude(code, country);
    const result = { status: 'ok', query: pre.entered ?? '', country: pre.cc || '', points: [], noPoint: [], records: 0, truncated: false };
    if (pre.error) return { ...result, status: pre.error };
    const cap = Math.min(5000, Math.max(1, Number(limit) || 2000));
    const fam = pre.cc ? family(pre.cc) : [];
    const plan = keyPlan(pre.entered, fam, { fallback: true });
    const sqlFam = sqlCountries(fam);
    const rows = ownRows(current.prepare(`SELECT * FROM postal WHERE normalized IN (${marks(plan.keys.length)})${sqlFam.length ? ` AND country IN (${marks(sqlFam.length)})` : ''}
      ORDER BY country, accuracy DESC, place, region, lat, lng LIMIT ?`).all(...plan.keys, ...sqlFam, cap + 1), fam);
    let matched = rows.map((row) => ({ row, how: plan.matchOf(row) })).filter(({ how }) => how);
    const level = ({ how }) => (how.match === 'fallback' ? 1 + how.rank : 0);
    const finest = new Map();
    for (const entry of matched) finest.set(entry.row.country, Math.min(finest.get(entry.row.country) ?? Infinity, level(entry)));
    matched = matched.filter((entry) => level(entry) === finest.get(entry.row.country));
    /* The spelling belongs to the code: 100-0001 is Tokyo, 1000-001 Lisbon,
       80-331 Gdańsk, "806 32" Gävle. Rows stored exactly as typed win. */
    const typed = spelled(pre.entered);
    if (/[ -]/.test(typed)) {
      const same = matched.filter(({ row, how }) => how.match === 'exact' && spelled(row.code) === typed);
      if (same.length) matched = same;
    } else {
      const districts = new Set(matched.filter(({ row }) => row.precision === 'postcode-district').map(({ row }) => row.country));
      if (districts.size) matched = matched.filter(({ row }) => row.precision !== 'postcode-sector' || !districts.has(row.country));
    }
    result.truncated = rows.length > cap;
    matched = matched.slice(0, cap);
    result.records = matched.length;
    const hitOf = ({ row, how }) => ({ ...toMatch(row), matchedKey: row.normalized, match: how.match,
      fallback: how.match === 'fallback' ? { from: spelled(pre.entered), to: how.to, kind: how.kind } : null });
    result.points = matched.filter(({ row }) => rowHasPoint(row) && !isMilitaryMail(row)).map(hitOf);
    // Military mail has a point in GeoNames but no place: listed, never mapped.
    result.noPoint = matched.filter(({ row }) => !rowHasPoint(row) || isMilitaryMail(row)).slice(0, 200).map(hitOf);
    if (!matched.length) result.status = pre.cc && coverage(pre.cc).coverage === 'not-loaded' ? 'unavailable' : 'not_found';
    else if (!result.points.length) result.status = 'no_point';
    return result;
  };

  /** Reverse lookup: the postcode point nearest to a coordinate. */
  const nearest = (lat, lng, { country = '', maxKm = 25 } = {}) => {
    const current = ready();
    const cc = countryCode(country), la = Number(lat), lo = Number(lng), radius = Math.min(500, Math.max(0.1, Number(maxKm) || 25));
    const result = { status: 'ok', country: cc, matches: [], coverage: null };
    if (String(country ?? '').trim() && !cc) return { ...result, status: 'country_unknown' };
    if (lat === '' || lng === '' || lat == null || lng == null || !Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) {
      return { ...result, status: 'invalid_query' };
    }
    const pickWithin = (r) => {
      const dy = r / 110.5, dx = Math.min(180, r / (111 * Math.max(0.001, Math.cos(la * Math.PI / 180))));
      const wraps = lo - dx < -180 || lo + dx > 180;
      const band = wraps ? 'min(abs(lng-?),360-abs(lng-?))<=?' : 'lng BETWEEN ? AND ?';
      const only = cc ? sqlCountries([cc]) : [];
      let rows = current.prepare(`SELECT * FROM postal WHERE lat BETWEEN ? AND ? AND ${band}${only.length ? ` AND country IN (${marks(only.length)})` : ''}
        ORDER BY (lat-?)*(lat-?)+min(abs(lng-?),360-abs(lng-?))*min(abs(lng-?),360-abs(lng-?))*? LIMIT 100`)
        .all(la - dy, la + dy, ...(wraps ? [lo, lo, dx] : [lo - dx, lo + dx]), ...only, la, la, lo, lo, lo, lo, Math.cos(la * Math.PI / 180) ** 2);
      rows = ownRows(rows, cc ? [cc] : []);
      const within = rows.filter((row) => rowHasPoint(row) && !isMilitaryMail(row))
        .map((row) => ({ ...row, km: distanceKm(la, lo, row.lat, row.lng) })).filter((row) => row.km <= r);
      /* The nearest row answers — except a German bulk recipient or a row that
         stands for no place of its own (special-use, former system): those
         yield to any other row in the radius. Postcode-bearing rows take priority over city-only centroids. */
      const places = within.filter((row) => !isBulkRecipient(row) && precisionOf(row.precision).rank > 0);
      const withCode = places.filter((row) => Boolean(row.code));
      const ranked = (withCode.length ? withCode : places.length ? places : within).sort((a, b) => a.km - b.km);
      const first = ranked[0];
      let pick = first;
      // An unplaced German row yields to a located German row within 1 km (or 1.5× the distance).
      if (pick && pick.country === 'DE' && !Number(pick.accuracy)) {
        pick = ranked.find((row) => row.country === 'DE' && Number(row.accuracy) > 0 && row.km <= Math.max(1, first.km * 1.5)) || pick;
      }
      const settled = places.length > 0 && (!(first.country === 'DE' && !Number(first.accuracy)) || Math.max(1, first.km * 1.5) <= r);
      return { pick, settled };
    };
    const near = radius > 2 ? pickWithin(2) : null;
    const { pick } = near?.settled ? near : pickWithin(radius);
    if (pick) {
      const found = toMatch(pick);
      const base = String(found.place || '').split(',')[0].trim();
      if (base && base !== found.place && base.toLowerCase() === String(found.region || '').trim().toLowerCase()) found.place = base;
      result.matches = [{ ...found, km: Number(pick.km.toFixed(3)), match: 'nearest-postcode-point' }];
    } else result.status = cc && coverage(cc).coverage === 'not-loaded' ? 'unavailable' : 'not_found';
    result.coverage = queryCoverage(cc, result.matches);
    return result;
  };

  /** All 252 countries with grammar system, postal parent and directory rows. */
  const countries = () => COUNTRIES.map(({ code, name, aliases }) => {
    const s = status(code);
    return { code, name, aliases, hasPostalCodes: s.hasPostalCodes, system: s.postalSystem, parent: s.postalParent, rows: s.rows, coverage: s.coverage };
  });

  /** Search cities/localities by place name across all 252 countries (including territories without postcodes). */
  const searchPlace = (placeQuery, { country = '', limit = 25 } = {}) => {
    const current = ready();
    const q = String(placeQuery ?? '').normalize('NFC').trim().slice(0, 60);
    const cc = countryCode(country);
    if (String(country ?? '').trim() && !cc) return { status: 'country_unknown', query: q, country: '', matches: [] };
    if (!q && !cc) return { status: 'invalid_query', query: '', country: '', matches: [] };
    const cap = Math.min(100, Math.max(1, Number(limit) || 25));
    const fam = cc ? sqlCountries(family(cc)) : [];
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    let rows = q
      ? current.prepare(`SELECT * FROM postal WHERE place LIKE ? ESCAPE '\\'${fam.length ? ` AND country IN (${marks(fam.length)})` : ''}
          ORDER BY (code = '') ASC, accuracy DESC, place LIMIT ?`).all(like, ...fam, cap * 3)
      : current.prepare(`SELECT * FROM postal WHERE country IN (${marks(fam.length)}) ORDER BY (code = '') ASC, accuracy DESC, rowid ASC LIMIT ?`).all(...fam, cap * 2);
    rows = ownRows(rows, cc ? family(cc) : []).filter((r) => !isMilitaryMail(r)).slice(0, cap);
    const isNoPostal = Boolean(cc && NO_POSTAL_SET.has(cc));
    return {
      status: rows.length ? 'ok' : 'not_found',
      query: q,
      country: cc,
      hasPostalCodes: !isNoPostal,
      ...(isNoPostal ? { note: `${countryName(cc)} (${cc}) officially uses no national postal code system; returning locality centres.` } : {}),
      matches: rows.map(toMatch),
    };
  };

  /** Every row of the named sources in rowid order (spans from the manifest when present). */
  const exportRows = (sourceIds, each) => {
    const current = ready();
    const ids = [...new Set([].concat(sourceIds || []).map(String).filter(Boolean))];
    if (!ids.length) return 0;
    const read = current.prepare(`SELECT country, code, normalized, place, region, district, lat, lng, accuracy, precision, source FROM postal
      WHERE source IN (${marks(ids.length)}) ORDER BY rowid`);
    let rows = 0;
    for (const row of read.iterate(...ids)) { each(crownCountry(row)); rows++; }
    return rows;
  };

  /** The share-alike CSV for one licence slug ("odbl"), or null when no source carries it. */
  const shareAlikeCsv = (slug = 'odbl') => {
    ready();
    const group = shareAlikeGroups(manifest.sources).find((entry) => entry.slug === slug);
    if (!group) return null;
    const lines = [...shareAlikeNotice(group, manifest.builtAt), CSV_COLUMNS.join(',')];
    const rows = exportRows(group.ids, (row) => lines.push(CSV_COLUMNS.map((column) => csvCell(row[column], column)).join(',')));
    // With a byte order mark: spreadsheets open Arabic, Khmer or Greek names as UTF-8.
    return { slug, license: group.license, rows, body: `\uFEFF${lines.join('\r\n')}\r\n` };
  };

  return {
    search, searchPlace, locate, nearest, coverage, status, countries, exportRows, shareAlikeCsv,
    shareAlikeGroups: () => { ready(); return shareAlikeGroups(manifest.sources); },
    sources: () => { ready(); return manifest.sources || []; },
    mode: () => { ready(); return mode; },
    signature: () => { ready(); return signature; },
    close: () => { db?.close(); db = null; manifest = null; },
  };
}

let shared = null;
/** A lazily opened default directory (DEFAULT_DB if built, else the seed). */
export const directory = () => (shared ||= createPostcodeDirectory());
export const lookup = (code, options) => directory().search(code, options);
export const locate = (code, options) => directory().locate(code, options);
export const nearest = (lat, lng, options) => directory().nearest(lat, lng, options);
