// Hardening of the public surfaces: REST server limits and headers, supply chain, explorer policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createPostcodeDirectory } from '../src/index.mjs';
import { startServer, clientIp, RateLimiter } from '../src/server.mjs';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('rate limiter stays bounded under a flood of addresses', () => {
  let t = 0;
  const limiter = new RateLimiter({ limit: 1, windowMs: 1000, maxKeys: 100, now: () => t });
  for (let i = 0; i < 5000; i++) limiter.take(`10.0.${i >> 8}.${i & 255}`);
  assert.equal(limiter.hits.size, 100);
  assert.equal(limiter.take('10.0.19.135').ok, false, 'a recent client keeps its count');
  t = 1000;
  assert.equal(limiter.take('10.0.19.135').ok, true, 'a new window starts clean');
});

test('X-Forwarded-For counts only behind a trusted proxy, and only its last entry', () => {
  const req = { headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(clientIp(req), '127.0.0.1');
  assert.equal(clientIp(req, true), '203.0.113.9');
  assert.equal(clientIp({ ...req, headers: { 'x-forwarded-for': 'junk' } }, true), '127.0.0.1');
});

test('unexpected errors stay on the server; responses carry protective headers', async () => {
  const seen = [], dir = createPostcodeDirectory({ seedOnly: true });
  let builds = 0;
  const directory = { ...dir, search: () => { throw new Error('/private/path/postcodes.sqlite broken'); },
    shareAlikeCsv: (slug) => { builds++; return dir.shareAlikeCsv(slug); } };
  const server = await startServer({ port: 0, directory, onError: (error) => seen.push(error) });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/v1/postcodes/10115`);
    assert.equal(res.status, 500);
    assert.doesNotMatch(await res.text(), /private|sqlite/);
    assert.equal(seen.length, 1);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    for (let i = 0; i < 3; i++) assert.equal((await fetch(`${base}/v1/share-alike/odbl.csv`)).status, 200);
    assert.equal(builds, 1, 'the export is built once per data state');
    assert.equal((await fetch(`${base}/v1/parse?q=${'1'.repeat(9000)}`)).status, 431);
  } finally { server.closeAllConnections(); server.close(); dir.close(); }
});

test('long runs of slashes or blanks cost linear time', async () => {
  const server = await startServer({ port: 0, directory: createPostcodeDirectory({ seedOnly: true }) });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const etag = (await fetch(`${base}/health/`)).headers.get('etag'); // trailing slash still works, and warms up
    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      assert.equal((await fetch(`${base}/a${'/'.repeat(7000)}x`)).status, 404);
      assert.equal((await fetch(`${base}/health`, { headers: { 'if-none-match': `"a"${' '.repeat(6000)}x` } })).status, 200);
    }
    assert.ok(performance.now() - start < 1000, 'quadratic matching took seconds here');
    assert.equal((await fetch(`${base}/health`, { headers: { 'if-none-match': `"a" , ${etag}` } })).status, 304);
  } finally { server.closeAllConnections(); server.close(); }
});

test('supply chain: no unpublished registry names, no install scripts, pinned actions', () => {
  for (const file of ['README.md', 'docs/explorer.js']) {
    assert.doesNotMatch(read(file), /npx (?:-y )?@shadojus|"@shadojus\/open-postcodes", ?"--mcp"|pip install shadojus-postcodes/, file);
  }
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(pkg.dependencies, {});
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(pkg.scripts[hook], undefined, hook);
  for (const file of fs.readdirSync(new URL('../.github/workflows/', import.meta.url))) {
    for (const [, ref] of read(`.github/workflows/${file}`).matchAll(/uses:\s*\S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, file);
  }
});

test('explorer page forbids foreign and inline scripts', () => {
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(read('docs/index.html'))?.[1] || '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /connect-src 'self'/);
});
