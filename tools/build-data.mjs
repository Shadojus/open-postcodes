#!/usr/bin/env node
/* @shadojus/open-postcodes — directory builder (node:sqlite, zero dependencies).
 *
 *   node tools/build-data.mjs [--geonames allCountries.txt ...] [--ndjson rows.ndjson ...]
 *                             [--no-seed] [--out data/postcodes.sqlite]
 *
 * --geonames  GeoNames postal TSV, unzipped (https://download.geonames.org/export/zip/:
 *             allCountries.txt, or per-country files such as DE.txt / GB_full.txt).
 *             Columns: country, code, place, admin1 name, admin1 code, admin2 name,
 *             admin2 code, admin3 name, admin3 code, latitude, longitude, accuracy.
 * --ndjson    One JSON row per line: {country, code, place, region?, district?, lat?, lng?,
 *             accuracy?, precision?, source} — for OpenStreetMap or official extracts.
 * The bundled data/seed.json is added unless --no-seed (rows already present by
 * country+code+source are skipped). The file is written to <out>.tmp and renamed
 * into place, so a running server never reads a half-built file.
 * Guernsey (GY…), Jersey (JE…) and the Isle of Man (IM…) leave GB at build time. */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { POSTCODE_SCHEMA, insertRows, buildManifest, readSources, readSeed, normalisePostcode, DATA_DIR, SEED_FILE, SOURCES_FILE } from '../src/index.mjs';
import { FORMATS } from '../src/grammar.mjs';

/** What a GeoNames row's point stands for, from the shape of its code. */
export function geonamesPrecision(country, code) {
  const s = String(code).trim().toUpperCase();
  if (['GB', 'GG', 'JE', 'IM'].includes(country) && /^[A-Z]{1,2}\d[A-Z\d]?$/.test(s)) return 'postcode-district';
  if (country === 'CA' && /^[A-Z]\d[A-Z]$/.test(s)) return 'postcode-fsa';
  if (country === 'NL' && /^\d{4}$/.test(s)) return 'postcode-pc4';
  if (country === 'PT' && /^\d{4}$/.test(s)) return 'postcode-cp4';
  if (/CEDEX/.test(s)) return 'postcode-special-use';
  return 'postcode-area';
}

/** One GeoNames TSV line → a row, or null for a malformed line. */
export function geonamesRow(line, source = 'geonames-postal') {
  const c = line.replace(/\r$/, '').split('\t');
  if (c.length < 11 || !/^[A-Z]{2}$/.test(c[0]) || !c[1]?.trim()) return null;
  const lat = c[9] === '' ? null : Number(c[9]), lng = c[10] === '' ? null : Number(c[10]);
  const located = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  let country = c[0];
  const norm = normalisePostcode(c[1]);
  if (country === 'GB' && /^(?:GY|JE|IM)\d/.test(norm)) country = { GY: 'GG', JE: 'JE', IM: 'IM' }[norm.slice(0, 2)];
  return {
    country, code: c[1].trim(), place: (c[2] || '').trim(), region: (c[3] || '').trim(), district: (c[5] || '').trim(),
    lat: located ? lat : null, lng: located ? lng : null, accuracy: Number(c[11]) || 0,
    precision: geonamesPrecision(country, c[1]), source,
  };
}

async function* lines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) yield line;
}

/** Build a directory file. Returns the manifest. */
export async function build({ geonames = [], ndjson = [], seed = true, out = path.join(DATA_DIR, 'postcodes.sqlite'),
  seedFile = SEED_FILE, sourcesFile = SOURCES_FILE, builtAt = new Date().toISOString(), log = () => {} } = {}) {
  const tmp = `${out}.tmp`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  for (const f of [tmp, `${tmp}-journal`]) fs.rmSync(f, { force: true });
  const db = new DatabaseSync(tmp);
  const counts = {}, spans = {};
  const merge = (result) => {
    for (const [src, [a, b]] of Object.entries(result.spans)) spans[src] = spans[src] ? [Math.min(spans[src][0], a), Math.max(spans[src][1], b)] : [a, b];
    for (const [cc, entry] of Object.entries(result.counts)) {
      const have = counts[cc] ||= { rows: 0, precision: new Set(), sources: new Set() };
      have.rows += entry.rows; entry.precision.forEach((p) => have.precision.add(p)); entry.sources.forEach((s) => have.sources.add(s));
    }
  };
  const seen = new Set();
  const key = (row) => `${row.country}|${normalisePostcode(row.code)}|${row.source}|${row.place}`;
  let skipped = 0;
  try {
    db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
    db.exec(POSTCODE_SCHEMA);
    const flush = (batch) => { if (!batch.length) return; db.exec('BEGIN'); merge(insertRows(db, batch)); db.exec('COMMIT'); batch.length = 0; };
    const accept = (row, batch) => {
      if (!row || !FORMATS[row.country]) { skipped++; return; }
      const k = key(row);
      if (seen.has(k)) { skipped++; return; }
      seen.add(k); batch.push(row);
      if (batch.length >= 20_000) flush(batch);
    };
    for (const file of [].concat(geonames)) {
      const batch = [];
      for await (const line of lines(file)) accept(geonamesRow(line), batch);
      flush(batch); log(`geonames ${file}`);
    }
    for (const file of [].concat(ndjson)) {
      const batch = [];
      for await (const line of lines(file)) {
        let row; try { row = JSON.parse(line); } catch { skipped++; continue; }
        if (row && typeof row === 'object') row = { ...row, country: String(row.country || '').toUpperCase(), code: String(row.code ?? '').trim(), place: String(row.place ?? '') };
        accept(row?.code && row.source ? row : null, batch);
      }
      flush(batch); log(`ndjson ${file}`);
    }
    if (seed) { const batch = []; for (const row of readSeed(seedFile).rows || []) accept(row, batch); flush(batch); log('seed'); }
    const manifest = buildManifest({ counts, spans, sources: readSources(sourcesFile), builtAt, mode: geonames.length || ndjson.length ? 'full' : 'seed' });
    manifest.skipped = skipped;
    db.prepare("INSERT INTO metadata (key, value) VALUES ('manifest', ?)").run(JSON.stringify(manifest));
    db.exec('ANALYZE;');
    db.close();
    fs.renameSync(tmp, out);
    return manifest;
  } catch (error) {
    try { db.close(); } catch { /* already closed */ }
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

function parseCli(argv) {
  const opts = { geonames: [], ndjson: [], seed: true, out: path.join(DATA_DIR, 'postcodes.sqlite') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--geonames') opts.geonames.push(argv[++i]);
    else if (a === '--ndjson') opts.ndjson.push(argv[++i]);
    else if (a === '--no-seed') opts.seed = false;
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCli(process.argv.slice(2));
    if (opts.help) {
      console.log('node tools/build-data.mjs [--geonames FILE.txt ...] [--ndjson FILE.ndjson ...] [--no-seed] [--out data/postcodes.sqlite]');
    } else {
      const started = Date.now();
      const manifest = await build({ ...opts, log: (msg) => console.error(`  + ${msg}`) });
      console.log(`built ${opts.out}: ${manifest.rows} rows, ${Object.values(manifest.countries).filter((c) => c.rows).length} countries, ${manifest.skipped} skipped, ${((Date.now() - started) / 1000).toFixed(1)} s`);
    }
  } catch (error) { console.error(`build-data: ${error.message}`); process.exitCode = 1; }
}
