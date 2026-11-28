#!/usr/bin/env node
/* @shadojus/open-postcodes — command line.
 *   open-postcodes lookup <code> [--country CC] [--limit N]
 *   open-postcodes locate <code> [--country CC]
 *   open-postcodes validate <code> <country>
 *   open-postcodes parse "<free text>"
 *   open-postcodes nearest <lat> <lng> [--country CC] [--max-km N]
 *   open-postcodes countries [--system own|shared|none]
 *   open-postcodes country <cc>
 *   open-postcodes export-csv [odbl] [--out file.csv]
 *   open-postcodes serve [--port 8787] [--host 127.0.0.1]
 *   open-postcodes --mcp
 * Global: --json, --db <file.sqlite>, --seed (ignore a built database). */
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPostcodeDirectory, validate, parse, VERSION, DEFAULT_DB, FORMATS, countryCode, countryName } from './index.mjs';

const HELP = `open-postcodes ${VERSION} — global postal grammar and local postcode directory

Usage:
  open-postcodes lookup <code> [--country CC] [--limit N]
  open-postcodes locate <code> [--country CC]
  open-postcodes validate <code> <country>
  open-postcodes parse "<free text>"
  open-postcodes nearest <lat> <lng> | <lat>,<lng> [--country CC] [--max-km N]
  open-postcodes reverse <lat> <lng> | <lat>,<lng> [--country CC] [--max-km N]
  open-postcodes countries [--system own|shared|none]
  open-postcodes country <cc>
  open-postcodes export-csv [odbl] [--out file.csv]
  open-postcodes serve [--port 8787] [--host 127.0.0.1]
  open-postcodes --mcp

Options: --json  --db <file.sqlite>  --seed  --help  --version
Postal points are approximate location aids, never proof of a deliverable address.`;

export function parseArgs(argv) {
  const opts = { _: [] };
  const BOOL = new Set(['json', 'mcp', 'seed', 'help', 'version']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { opts._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const [key, inline] = a.slice(2).split(/=(.*)/s);
      const name = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (BOOL.has(name)) opts[name] = inline === undefined ? true : !['false', '0', 'no'].includes(inline.toLowerCase());
      else opts[name] = inline ?? argv[++i];
    } else opts._.push(a);
  }
  return opts;
}

const fmtMatch = (m) => `${m.country} ${m.code.padEnd(10)} ${(m.place || m.office || m.zone || m.recipient || '—').padEnd(26)} ${m.region || ''}`
  + `${m.lat != null ? `  (${m.lat}, ${m.lng})` : ''}  [${m.precision}${m.precisionNote ? `: ${m.precisionNote}` : ''}]${m.km != null ? `  ${m.km} km` : ''}`;

export async function main(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const opts = parseArgs(argv);
  const out = (text) => stdout.write(`${text}\n`);
  if (opts.version) { out(VERSION); return 0; }
  if (opts.mcp) { const { runMcp } = await import('./mcp.mjs'); await runMcp({ directory: openDir(opts) }); return 0; }
  const [cmd, ...rest] = opts._;
  if (opts.help || !cmd || cmd === 'help') { out(HELP); return cmd || opts.help ? 0 : 1; }
  const print = (data, text) => { out(opts.json ? JSON.stringify(data, null, 2) : text(data)); };
  const bad = (msg) => { stderr.write(`open-postcodes: ${msg}\n`); return 2; };
  let dir;
  const d = () => (dir ||= openDir(opts));
  switch (cmd) {
    case 'lookup': case 'search': {
      if (!rest[0]) return bad('lookup needs a <code>');
      const r = d().search(rest[0], { country: opts.country, limit: opts.limit });
      print(r, (x) => (x.matches.length ? x.matches.map(fmtMatch).join('\n') : `${x.status}: ${x.query}`));
      return r.status === 'ok' ? 0 : r.status === 'not_found' || r.status === 'unavailable' ? 1 : 2;
    }
    case 'locate': {
      if (!rest[0]) return bad('locate needs a <code>');
      const r = d().locate(rest[0], { country: opts.country });
      print(r, (x) => [...x.points, ...x.noPoint].map((m) => `${fmtMatch(m)}${m.fallback ? `  ← ${m.fallback.kind} ${m.fallback.from} → ${m.fallback.to}` : ''}`).join('\n') || `${x.status}: ${x.query}`);
      return r.status === 'ok' || r.status === 'no_point' ? 0 : r.status === 'not_found' || r.status === 'unavailable' ? 1 : 2;
    }
    case 'validate': {
      if (!rest[0] || !(rest[1] || opts.country)) return bad('validate needs <code> <country>');
      const country = rest[1] || opts.country;
      const r = validate(rest[0], countryCode(country) || country);
      print(r, (x) => `${x.valid ? 'VALID' : x.plausible ? 'PARTIAL' : 'INVALID'}  ${x.spelled} (${x.country}, ${x.system}${x.parent ? ` → ${x.parent}` : ''})`
        + `${x.form ? `  form=${x.form}` : ''}${x.reason ? `  reason=${x.reason}` : ''}${x.keys.length > 1 ? `\n  keys: ${x.keys.map((k) => `${k.key}[${k.match}${k.kind ? `:${k.kind}` : ''}]`).join(' → ')}` : ''}`);
      return r.valid ? 0 : 1;
    }
    case 'parse': {
      if (!rest.length) return bad('parse needs text');
      const r = parse(rest.join(' '));
      print(r, (x) => (x.code ? `code=${x.code}${x.countryHint ? ` country=${x.countryHint} (${x.hintSource})` : x.hints.length ? ` countries=${x.hints.join(',')}` : ''}${x.weak ? ' weak' : ''}${x.rest ? `  rest="${x.rest}"` : ''}` : 'no postcode found'));
      return r.code ? 0 : 1;
    }
    case 'nearest': case 'reverse': {
      let lat, lng;
      if (rest.length >= 1 && String(rest[0]).includes(',')) {
        const parts = String(rest[0]).split(',');
        lat = parts[0]?.trim();
        lng = (parts[1] && parts[1].trim()) ? parts[1].trim() : rest[1];
      } else {
        [lat, lng] = rest;
      }
      if (lat == null || lat === '' || lng == null || lng === '') return bad('nearest needs <lat> <lng> or <lat>,<lng>');
      const r = d().nearest(lat, lng, { country: opts.country, maxKm: opts.maxKm });
      print(r, (x) => (x.matches.length ? x.matches.map(fmtMatch).join('\n') : x.status));
      return r.status === 'ok' ? 0 : r.status === 'not_found' || r.status === 'unavailable' ? 1 : 2;
    }
    case 'countries': {
      let list = d().countries();
      if (opts.system) list = list.filter((c) => c.system === opts.system);
      print({ count: list.length, countries: list }, (x) => x.countries.map((c) => `${c.code}  ${c.system.padEnd(6)} ${(c.parent || '').padEnd(2)}  ${String(c.rows).padStart(6)}  ${c.name}`).join('\n'));
      return 0;
    }
    case 'country': {
      const cc = countryCode(rest[0]);
      if (!cc) return bad(`unknown country: ${rest[0] ?? ''}`);
      const f = FORMATS[cc];
      const r = { ...d().status(cc), name: countryName(cc), formats: f.system === 'none' ? [] : f.full.map((re) => re.source) };
      print(r, (x) => `${x.country} ${x.name}: ${x.postalSystem}${x.postalParent ? ` (shares ${x.postalParent})` : ''}, ${x.rows} rows, coverage ${x.coverage}${x.formats.length ? `\n  ${x.formats.join('\n  ')}` : ''}`);
      return 0;
    }
    case 'export-csv': {
      const csv = d().shareAlikeCsv(rest[0] || 'odbl');
      if (!csv) return bad(`no share-alike group: ${rest[0] || 'odbl'}`);
      if (opts.out) { fs.writeFileSync(opts.out, csv.body); stderr.write(`wrote ${csv.rows} rows (${csv.license}) to ${opts.out}\n`); } else stdout.write(csv.body);
      return 0;
    }
    case 'serve': {
      const { startServer } = await import('./server.mjs');
      const server = await startServer({ port: Number(opts.port ?? process.env.PORT ?? 8787), host: opts.host || '127.0.0.1', directory: d() });
      const { address, port } = server.address();
      stderr.write(`open-postcodes listening on http://${address.includes(':') ? `[${address}]` : address}:${port} (${d().mode()} data)\n`);
      await new Promise((resolve) => { for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => server.close(resolve)); });
      return 0;
    }
    default: return bad(`unknown command "${cmd}" — try --help`);
  }
}

function openDir(opts) {
  return createPostcodeDirectory({ file: opts.db || DEFAULT_DB, seedOnly: !!opts.seed });
}

const isMain = (() => {
  try {
    return !!process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(fileURLToPath(import.meta.url))).href;
  } catch { return false; }
})();
if (isMain) main().then((code) => { process.exitCode = code; }, (error) => { process.stderr.write(`open-postcodes: ${error?.message || error}\n`); process.exitCode = 3; });
