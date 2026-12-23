// Package contract: directory (seed + built SQLite), CSV guard, REST, CLI, MCP, sync, zero leaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createPostcodeDirectory, csvCell, isBulkRecipient, isMilitaryMail, crownCountry, shareAlikeGroups, isShareAlike, readSeed, readSources, CSV_COLUMNS,
} from '../src/index.mjs';
import { countryCode } from '../src/countries.mjs';
import { startServer, RateLimiter, OPENAPI } from '../src/server.mjs';
import { createMcp, PROTOCOL_VERSION, TOOLS } from '../src/mcp.mjs';
import { build, geonamesRow } from '../tools/build-data.mjs';
import { drift } from '../tools/sync.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'src', 'cli.mjs');
const dir = createPostcodeDirectory({ seedOnly: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'open-postcodes-'));
test.after(() => { dir.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/* ── Zero-leak mandate ─────────────────────────────────────────────────── */
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'dist', 'build']);
const BINARY = /\.(?:sqlite|png|jpe?g|gif|ico|gz|zip|woff2?)$/i;
function* repoFiles(dirPath = root) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name) && !entry.name.endsWith('.egg-info')) yield* repoFiles(path.join(dirPath, entry.name)); }
    else if (!BINARY.test(entry.name)) yield path.join(dirPath, entry.name);
  }
}
// Built from pieces so this file does not contain the words it forbids.
const FORBIDDEN = [
  ['internal project name', new RegExp(['ag', 'ora'].join(''), 'i')],
  ['internal product word (any case)', new RegExp(`\\b${['H', 'IN'].join('')}\\b`, 'i')],
  ['internal package', new RegExp([['h', 'in'].join(''), 'postcodes'].join('-'), 'i')],
  ['internal workspace path', new RegExp(['11_', 'Shadojus'].join(''), 'i')],
  ['internal tenant path', new RegExp(['tenants', '[\\\\/]'].join(''), 'i')],
];

test('zero leaks: no internal names, packages or paths in any repo file', () => {
  const hits = [];
  let scanned = 0;
  for (const file of repoFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    scanned++;
    for (const [label, re] of FORBIDDEN) {
      const m = re.exec(text);
      if (m) hits.push(`${path.relative(root, file)}: ${label} near "${text.slice(Math.max(0, m.index - 20), m.index + 25).replace(/\s+/g, ' ')}"`);
    }
    // File names, too.
    for (const [label, re] of FORBIDDEN) if (re.test(path.relative(root, file))) hits.push(`${path.relative(root, file)}: ${label} in file name`);
  }
  assert.ok(scanned > 15, `scanned ${scanned} files`);
  assert.deepEqual(hits, []);
});

test('package: zero runtime dependencies, small seed, no SQLite committed', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, {});
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.type, 'module');
  for (const rel of ['src/index.mjs', 'src/index.d.ts', 'src/grammar.mjs', 'src/countries.mjs', 'src/server.mjs', 'src/cli.mjs', 'src/mcp.mjs', 'tools/build-data.mjs', 'README.md', 'LICENSE']) {
    assert.ok(fs.existsSync(path.join(root, rel)), rel);
  }
  const seed = readSeed();
  assert.ok(seed.rows.length >= 150 && seed.rows.length <= 300, `seed rows ${seed.rows.length}`);
  assert.ok(new Set(seed.rows.map((r) => r.country)).size >= 75);
  assert.ok(fs.statSync(path.join(root, 'data', 'seed.json')).size < 200_000);
  assert.ok(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').includes('*.sqlite'));
});

test('derived copies (docs/, data/grammar.json, python/) are in sync with src/', () => {
  assert.deepEqual(drift(), [], 'run: node tools/sync.mjs');
});

test('seed rows are well formed and attributed', () => {
  const sources = new Set(readSources().map((s) => s.id));
  for (const row of readSeed().rows) {
    assert.match(row.country, /^[A-Z]{2}$/);
    assert.ok(row.code && row.source, JSON.stringify(row));
    assert.ok(sources.has(row.source), `unknown source ${row.source}`);
    if (row.lat != null) assert.ok(Math.abs(row.lat) <= 90 && Math.abs(row.lng) <= 180);
  }
});

/* ── Directory (seed) ──────────────────────────────────────────────────── */
test('search: exact code, country family, stored prefix, errors', () => {
  const de = dir.search('10115', { country: 'DE' });
  assert.equal(de.status, 'ok');
  assert.equal(de.matches[0].place, 'Berlin');
  assert.equal(de.matches[0].approximate, true);
  assert.deepEqual(dir.search('4968', { country: 'LU' }).matches.map((m) => m.code), ['L-4968']);
  assert.deepEqual(dir.search('98000', { country: 'FR' }).matches.map((m) => m.country), ['MC'], 'FR filter includes Monaco');
  assert.equal(dir.search('JE3 6AA', { country: 'Jersey' }).matches[0].country, 'JE');
  assert.equal(dir.search('10115', { country: 'Narnia' }).status, 'country_unknown');
  assert.equal(dir.search('<script>').status, 'invalid_query');
  assert.equal(dir.search('99999', { country: 'DE' }).status, 'not_found');
});

test('locate: fallbacks with honest provenance', () => {
  const zip4 = dir.locate('90210-1234', { country: 'US' });
  assert.equal(zip4.points[0].code, '90210');
  assert.deepEqual(zip4.points[0].fallback, { from: '90210-1234', to: '90210', kind: 'zip+4' });
  const gb = dir.locate('SW1A 2AB', { country: 'GB' });
  assert.equal(gb.points[0].code, 'SW1A');
  assert.equal(gb.points[0].fallback.kind, 'gb-district');
  const military = dir.locate('09012', { country: 'US' });
  assert.equal(military.status, 'no_point', 'military mail is listed, never mapped');
  assert.equal(military.noPoint[0].code, '09012');
});

test('nearest: reverse lookup; German bulk recipients yield', () => {
  const r = dir.nearest(52.532, 13.3845);
  assert.equal(r.status, 'ok');
  assert.equal(r.matches[0].code, '10115', 'not the Finanzamt bulk code 10891');
  assert.ok(r.matches[0].km < 1);
  assert.equal(dir.nearest(48.8566, 2.3522).matches[0].country, 'FR');
  assert.equal(dir.nearest(91, 0).status, 'invalid_query');
  assert.equal(dir.nearest(0, -30, { maxKm: 5 }).status, 'not_found');
});

test('row rules: bulk recipients, military mail, Crown Dependencies', () => {
  assert.equal(isBulkRecipient({ country: 'DE', accuracy: 0, place: 'Finanzamt Berlin' }), true);
  assert.equal(isBulkRecipient({ country: 'DE', accuracy: 0, place: 'Lloyds Bank GmbH' }), true);
  assert.equal(isBulkRecipient({ country: 'DE', accuracy: 4, place: 'Finanzamt Berlin' }), false);
  assert.equal(isBulkRecipient({ country: 'DE', accuracy: 0, place: 'Kleinhausen' }), false);
  assert.equal(isBulkRecipient({ country: 'RO', accuracy: 0, place: 'Bank' }), false);
  assert.equal(isMilitaryMail({ country: 'US', place: 'APO AE' }), true);
  assert.equal(crownCountry({ country: 'GB', code: 'JE3 6AA' }).country, 'JE');
  assert.equal(crownCountry({ country: 'GB', code: 'GY1 1AA' }).country, 'GG');
  assert.equal(crownCountry({ country: 'GB', code: 'IM1 1AE' }).country, 'IM');
  assert.equal(crownCountry({ country: 'GB', code: 'SW1A 1AA' }).country, 'GB');
});

test('countries(): 252 entries, all 252 covered by world catalog, systems and coverage', () => {
  const list = dir.countries();
  assert.equal(list.length, 252);
  assert.equal(list.filter((c) => c.system === 'none').length, 52);
  assert.equal(list.filter((c) => c.rows > 0).length, 252, 'every single one of all 252 ISO countries/territories has real records');
  assert.equal(list.find((c) => c.code === 'JE').parent, 'GB');
  assert.ok(list.find((c) => c.code === 'DE').rows > 0);
  for (const cc of ['EG', 'CN', 'KR', 'TW', 'GR', 'IL', 'NG', 'ID', 'VN', 'SA']) {
    assert.ok(list.find((c) => c.code === cc).rows > 0, `expected rows for ${cc}`);
  }
  for (const cc of ['AE', 'HK', 'QA', 'JM', 'BS']) {
    const res = dir.searchPlace('', { country: cc });
    assert.equal(res.status, 'ok', `expected city records for no-postcode country ${cc}`);
    assert.equal(res.hasPostalCodes, false);
    assert.ok(res.matches.length > 0);
  }
});

/* ── Share-alike CSV ───────────────────────────────────────────────────── */
test('csvCell: RFC 4180 quoting and spreadsheet formula-injection guard', () => {
  assert.equal(csvCell('Berlin'), 'Berlin');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-2+3', 'code'), "'-2+3");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('\tcmd'), "'\tcmd");
  assert.equal(csvCell(-33.9, 'lat'), '-33.9', 'numeric columns are never prefixed');
  assert.equal(csvCell(null), '');
});

test('share-alike: one file per licence, notice lines, ten columns everywhere', () => {
  assert.equal(isShareAlike({ license: 'ODbL-1.0' }), true);
  assert.equal(isShareAlike({ license: 'CC BY 4.0' }), false);
  assert.equal(isShareAlike({ license: 'CC BY-SA 4.0' }), true);
  const groups = shareAlikeGroups([{ id: 'a', license: 'ODbL-1.0' }, { id: 'b', license: 'CC BY-SA 4.0' }, { id: 'c', license: 'CC BY 4.0' }, { id: 'd', license: 'ODbL' }]);
  assert.deepEqual(groups.map((g) => [g.slug, g.ids]), [['odbl', ['a', 'd']], ['cc-by-sa-4-0', ['b']]]);
  const csv = dir.shareAlikeCsv('odbl');
  assert.ok(csv.rows > 0);
  assert.ok(csv.body.startsWith('\uFEFF#,'));
  const lines = csv.body.slice(1).trimEnd().split('\r\n');
  assert.ok(lines.includes(CSV_COLUMNS.join(',')));
  const cells = (line) => { let n = 1, quoted = false; for (const ch of line) { if (ch === '"') quoted = !quoted; else if (ch === ',' && !quoted) n++; } return n; };
  for (const line of lines) assert.equal(cells(line), 10, line);
  assert.ok(lines.slice(lines.indexOf(CSV_COLUMNS.join(',')) + 1).every((line) => line.endsWith(',osm-postal')), 'only ODbL rows');
  assert.equal(dir.shareAlikeCsv('nope'), null);
});

/* ── Builder (node:sqlite) ─────────────────────────────────────────────── */
test('build-data: GeoNames TSV + seed → SQLite; Crown Dependencies leave GB', async () => {
  const tsv = path.join(tmp, 'geonames.txt');
  fs.writeFileSync(tsv, [
    'DE\t80331\tMünchen\tBayern\tBY\tOberbayern\t091\tMünchen, Landeshauptstadt\t09162\t48.1372\t11.5755\t4',
    'GB\tJE2\tSt Helier\tJersey\t\t\t\t\t\t49.1858\t-2.1100\t4',
    'GB\tGY1 1AA\tSt Peter Port\tGuernsey\t\t\t\t\t\t49.4560\t-2.5360\t6',
    'GB\tM25\tPrestwich\tEngland\tENG\tBury\t\t\t\t53.5333\t-2.2833\t4',
    'US\t10001\tNew York\tNew York\tNY\tNew York\t061\t\t\t40.7484\t-73.9967\t4',
    'XX\tbroken line',
    'NL\t1012\tAmsterdam\tNoord-Holland\t07\tAmsterdam\t0363\t\t\t52.3740\t4.8897\t4',
  ].join('\n'));
  assert.equal(geonamesRow('XX\tbad'), null);
  const out = path.join(tmp, 'postcodes.sqlite');
  const manifest = await build({ geonames: [tsv], out, builtAt: '2026-11-28T00:00:00Z' });
  assert.ok(fs.existsSync(out) && !fs.existsSync(`${out}.tmp`));
  assert.equal(manifest.version, 2);
  assert.ok(manifest.rows > 226);
  assert.ok(manifest.sources.find((s) => s.id === 'geonames-postal').rowids[0] === 1);
  assert.equal(manifest.countries.HK.coverage, 'no-postal-system');
  const built = createPostcodeDirectory({ file: out });
  try {
    assert.equal(built.mode(), 'sqlite');
    assert.equal(built.search('80331', { country: 'DE' }).matches[0].place, 'München');
    assert.equal(built.search('JE2').matches[0].country, 'JE');
    assert.equal(built.search('GY1 1AA', { country: 'GG' }).matches[0].country, 'GG');
    assert.equal(built.search('M25', { country: 'GB' }).matches[0].precision, 'postcode-district');
    assert.equal(built.search('1012', { country: 'NL' }).matches.some((m) => m.precision === 'postcode-pc4'), true);
    assert.equal(built.search('10115', { country: 'DE' }).matches[0].place, 'Berlin', 'seed rows merged');
    assert.ok(built.shareAlikeCsv('odbl').rows > 0);
  } finally { built.close(); }
});

/* ── REST ──────────────────────────────────────────────────────────────── */
test('REST: health, OpenAPI 3.1, lookups, ETag 304, CORS, errors, CSV, rate limit', async () => {
  const server = await startServer({ port: 0, directory: dir, limiter: new RateLimiter({ limit: 1000 }) });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).mode, 'seed');
    assert.equal(health.headers.get('access-control-allow-origin'), '*');
    const spec = await (await fetch(`${base}/openapi.json`)).json();
    assert.equal(spec.openapi, '3.1.0');
    assert.deepEqual(Object.keys(spec.paths), Object.keys(OPENAPI.paths));
    const r = await fetch(`${base}/v1/postcodes/10115?country=DE`);
    const body = await r.json();
    assert.equal(body.matches[0].place, 'Berlin');
    const etag = r.headers.get('etag');
    assert.match(etag, /^"[\w-]{32}"$/);
    const again = await fetch(`${base}/v1/postcodes/10115?country=DE`, { headers: { 'if-none-match': etag } });
    assert.equal(again.status, 304);
    const v = await (await fetch(`${base}/v1/validate?code=SW1A1AA&country=United%20Kingdom`)).json();
    assert.equal(v.valid, true);
    assert.equal((await (await fetch(`${base}/v1/parse?q=${encodeURIComponent('D-80331 München')}`)).json()).countryHint, 'DE');
    assert.equal((await (await fetch(`${base}/v1/locate/90210-1234`)).json()).points[0].match, 'fallback');
    assert.equal((await (await fetch(`${base}/v1/nearest?lat=52.52&lng=13.40`)).json()).matches[0].country, 'DE');
    const countries = await (await fetch(`${base}/v1/countries`)).json();
    assert.equal(countries.count, 252);
    assert.equal(countries.noPostalSystem, 52);
    assert.equal((await (await fetch(`${base}/v1/countries/jersey`)).json()).postalParent, 'GB');
    assert.equal((await fetch(`${base}/v1/countries/narnia`)).status, 404);
    const sources = await (await fetch(`${base}/v1/sources`)).json();
    assert.ok(sources.shareAlike.some((g) => g.slug === 'odbl'));
    const csv = await fetch(`${base}/v1/share-alike/odbl.csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /^text\/csv/);
    assert.equal((await fetch(`${base}/v1/postcodes/10115?country=Narnia`)).status, 400);
    assert.equal((await fetch(`${base}/v1/validate`)).status, 400);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/health`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${base}/health`, { method: 'OPTIONS' })).status, 204);
  } finally { await new Promise((resolve) => server.close(resolve)); }
  const tight = await startServer({ port: 0, directory: dir, limiter: new RateLimiter({ limit: 2 }) });
  try {
    const url = `http://127.0.0.1:${tight.address().port}/health`;
    assert.deepEqual([(await fetch(url)).status, (await fetch(url)).status, (await fetch(url)).status], [200, 200, 429]);
  } finally { await new Promise((resolve) => tight.close(resolve)); }
});

test('RateLimiter groups IPv6 by /64', () => {
  assert.equal(RateLimiter.key('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(RateLimiter.key('2001:db8:1:2:bbbb:cccc:dddd:eeee'), '2001:db8:1:2::/64');
  assert.equal(RateLimiter.key('::ffff:192.0.2.7'), '192.0.2.7');
  let t = 0;
  const limiter = new RateLimiter({ limit: 1, windowMs: 1000, now: () => t });
  assert.equal(limiter.take('2001:db8:1:2::1').ok, true);
  assert.equal(limiter.take('2001:db8:1:2::ffff').ok, false, 'same /64');
  assert.equal(limiter.take('2001:db8:1:3::1').ok, true, 'other /64');
  t = 1000;
  assert.equal(limiter.take('2001:db8:1:2::1').ok, true, 'window reset');
});

/* ── CLI ───────────────────────────────────────────────────────────────── */
const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--seed'], { encoding: 'utf8', cwd: root });
test('CLI: lookup, validate, parse, nearest, countries, export-csv, help', () => {
  const lookup = run('lookup', '10115', '--country', 'DE', '--json');
  assert.equal(lookup.status, 0, lookup.stderr);
  assert.equal(JSON.parse(lookup.stdout).matches[0].place, 'Berlin');
  assert.match(run('validate', 'SW1A 1AA', 'GB').stdout, /^VALID/);
  assert.equal(run('validate', '1234', 'DE').status, 1);
  assert.equal(JSON.parse(run('parse', 'Sydney NSW 2000', '--json').stdout).countryHint, 'AU');
  assert.match(run('nearest', '48.8566', '2.3522').stdout, /FR 75001/);
  assert.match(run('nearest', '48.8566,2.3522').stdout, /FR 75001/);
  assert.match(run('reverse', '48.8566,2.3522').stdout, /FR 75001/);
  assert.match(run('reverse', '48.8566', '2.3522').stdout, /FR 75001/);
  assert.equal(JSON.parse(run('--json', 'lookup', '10115', '--country', 'DE').stdout).matches[0].place, 'Berlin');
  assert.equal(JSON.parse(run('lookup', '--json', '10115', '--country', 'DE').stdout).matches[0].place, 'Berlin');
  assert.equal(JSON.parse(run('countries', '--system', 'none', '--json').stdout).count, 52);
  assert.match(run('country', 'Isle of Man').stdout, /shares GB/);
  assert.match(run('export-csv', 'odbl').stdout, /osm-postal/);
  assert.match(run('--help').stdout, /Usage:/);
  assert.equal(run('frobnicate').status, 2);
  assert.equal(run('lookup', '99999', '--country', 'DE').status, 1);
});

/* ── MCP ───────────────────────────────────────────────────────────────── */
test('MCP (in-process): initialize, tools/list, tools/call, errors', () => {
  const { handle } = createMcp({ directory: dir });
  const init = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.protocolVersion, PROTOCOL_VERSION);
  assert.equal(handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual(handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }).result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  const call = (name, args) => handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } }).result;
  assert.equal(call('postcode_lookup', { code: '10115', country: 'DE' }).structuredContent.matches[0].place, 'Berlin');
  assert.equal(call('postcode_validate', { code: 'K1A 0B1', country: 'Canada' }).structuredContent.valid, true);
  assert.equal(call('postcode_parse', { text: 'D-80331 München' }).structuredContent.countryHint, 'DE');
  assert.equal(call('postcode_nearest', { lat: 52.52, lng: 13.4 }).structuredContent.matches[0].country, 'DE');
  assert.equal(call('postcode_locate', { code: '90210-1234' }).structuredContent.points[0].code, '90210');
  assert.equal(call('postal_country', { country: 'Hong Kong' }).structuredContent.postalSystem, 'none');
  assert.equal(handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } }).error.code, -32602);
  assert.equal(handle({ jsonrpc: '2.0', id: 5, method: 'nope' }).error.code, -32601);
  assert.equal(handle({ id: 6 }).error.code, -32600);
});

test('MCP (stdio): newline-delimited JSON-RPC through the CLI', async () => {
  const child = spawn(process.execPath, [cli, '--mcp', '--seed'], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION } })}\n`);
  child.stdin.write('not json\n');
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'postcode_validate', arguments: { code: 'GY1 1AA', country: 'GG' } } })}\n`);
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));
  const replies = out.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(replies.length, 3);
  assert.equal(replies[0].result.serverInfo.name, 'open-postcodes');
  assert.equal(replies[1].error.code, -32700);
  assert.equal(replies[2].result.structuredContent.valid, true);
});

test('MCP (direct entrypoint): node src/mcp.mjs starts via isMain guard', async () => {
  const mcpPath = path.join(root, 'src', 'mcp.mjs');
  const child = spawn(process.execPath, [mcpPath], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION } })}\n`);
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));
  const reply = JSON.parse(out.trim());
  assert.equal(reply.result.serverInfo.name, 'open-postcodes');
});

/* ── Explorer (docs/) ──────────────────────────────────────────────────── */
test('explorer: catalog decoding matches the package and seed rows win', async () => {
  const { readCatalog, mergeRows } = await import('../docs/catalog.mjs');
  const { readWorldCatalog } = await import('../src/index.mjs');
  const gz = fs.readFileSync(path.join(root, 'docs', 'world-places-postcodes.json.gz'));
  const rows = await readCatalog(new Response(gz));
  // pop and ascii only serve the explorer's ranking and search; the packages do not expose them.
  assert.deepEqual(rows.map(({ pop, ascii, ...row }) => row), readWorldCatalog().map(({ accuracy, ...row }) => row));
  assert.deepEqual(await readCatalog(new Response(zlib.gunzipSync(gz))), rows, 'transparently decompressed response');
  const merged = mergeRows([{ country: 'GB', code: 'SW1A 1AA' }], [{ country: 'GB', code: 'SW1A1AA' }, { country: 'AE', code: '' }]);
  assert.deepEqual(merged.map((r) => r.country), ['GB', 'AE']);
});

test('explorer: map view stays inside the world and zooms around the pointer', async () => {
  const { clampView, zoomAt } = await import('../docs/map.mjs');
  assert.deepEqual(clampView({ lng: 500, lat: -500, k: 0 }, 720, 360), { k: 2, lng: 0, lat: 0 });
  const before = { k: 8, lng: 10, lat: 50 }, after = zoomAt(before, 720, 360, 500, 100, 2);
  const lngAt = (v) => v.lng + (500 - 360) / v.k, latAt = (v) => v.lat - (100 - 180) / v.k;
  assert.equal(after.k, 16);
  assert.ok(Math.abs(lngAt(after) - lngAt(before)) < 1e-9 && Math.abs(latAt(after) - latAt(before)) < 1e-9);
});

test('explorer: map outlines are valid and cover the globe', () => {
  const { rings, prec, source } = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'land.json'), 'utf8'));
  assert.match(source, /Natural Earth/);
  let south = 90, north = -90;
  for (const ring of rings) {
    assert.ok(ring.length >= 8 && ring.length % 2 === 0);
    let x = 0, y = 0;
    for (let i = 0; i < ring.length; i += 2) {
      if (i) assert.ok(Math.abs(ring[i]) <= 360 * prec);
      x += ring[i]; y += ring[i + 1];
      assert.ok(Math.abs(y) <= 90 * prec && Math.abs(x) <= 540 * prec);
      south = Math.min(south, y / prec); north = Math.max(north, y / prec);
    }
  }
  assert.ok(south === -90 && north > 80);
});

test('explorer: place search copes with accents, transcriptions, city names and a trailing country', async () => {
  const { readCatalog, mergeRows } = await import('../docs/catalog.mjs');
  const { foldName, searchPlaces, CITY_NAMES } = await import('../docs/search.mjs');
  const world = await readCatalog(new Response(fs.readFileSync(new URL('../docs/world-places-postcodes.json.gz', import.meta.url))));
  const seed = JSON.parse(fs.readFileSync(new URL('../docs/postcodes-seed.json', import.meta.url), 'utf8')).rows;
  const rows = mergeRows(seed, world).map((r) => ({ ...r, fold: foldName(r.place), alt: foldName(r.ascii) }));
  const first = (q) => { const r = searchPlaces(rows, q, countryCode)[0]; return r ? `${r.country} ${r.place}` : ''; };
  for (const [q, want] of [
    ['Munchen', 'DE München'], ['Muenchen', 'DE München'], ['Munich', 'DE München'], ['Mailand', 'IT Milano'], ['Lodz', 'PL Łódź'],
    ['St. Gallen', 'CH Sankt Gallen'], ['Malmo', 'SE Malmö'], ['Berlin, Germany', 'DE Berlin'], ['Wien Österreich', 'AT Wien'], ['Quatschort', ''],
  ]) assert.equal(first(q), want, q);
  const names = new Set(rows.map((r) => r.place));
  for (const local of Object.keys(CITY_NAMES)) assert.ok(names.has(local), `${local} is not in the bundled rows`);
});
