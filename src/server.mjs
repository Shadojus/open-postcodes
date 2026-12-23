/* @shadojus/open-postcodes — zero-dependency REST server (node:http).
 * GET /health · /openapi.json · /v1/countries · /v1/countries/{cc} · /v1/validate · /v1/parse
 *     /v1/postcodes/{code} · /v1/locate/{code} · /v1/nearest · /v1/sources · /v1/share-alike/{slug}.csv
 * CORS *, SHA-256 ETag with 304, per-client rate limit (IPv6 grouped by /64). */
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';
import { createPostcodeDirectory, validate, parse, VERSION, FORMATS, NO_POSTAL_SYSTEM, POSTAL_PARENT, PRECISION, countryCode, countryName } from './index.mjs';

export const DEFAULT_PORT = 8787;

/** Fixed-window limiter. IPv6 clients are grouped by their /64, IPv4 per address.
 * Memory and work per request stay bounded: at `maxKeys` clients the oldest window is dropped. */
export class RateLimiter {
  constructor({ limit = 120, windowMs = 60_000, maxKeys = 10_000, now = () => Date.now() } = {}) { Object.assign(this, { limit, windowMs, maxKeys, now, hits: new Map() }); }
  static key(ip) {
    const addr = String(ip || '').replace(/^::ffff:/, '');
    if (!addr.includes(':')) return addr || 'unknown';
    const [head] = addr.split('%');
    const parts = head.split('::');
    const left = parts[0] ? parts[0].split(':') : [];
    const right = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
    const full = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    return `${full.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
  }
  take(ip) {
    const key = RateLimiter.key(ip), t = this.now();
    let entry = this.hits.get(key);
    if (!entry || t - entry.start >= this.windowMs) {
      this.hits.delete(key); // re-insert, so the Map stays ordered by window start
      if (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value);
      entry = { start: t, count: 0 }; this.hits.set(key, entry);
    }
    entry.count++;
    return { ok: entry.count <= this.limit, remaining: Math.max(0, this.limit - entry.count), resetMs: entry.start + this.windowMs - t };
  }
}

const str = { type: 'string' };
const qp = (name, description, required = false, schema = str) => ({ name, in: 'query', required, description, schema });
const pp = (name, description) => ({ name, in: 'path', required: true, description, schema: str });
const ok = (description) => ({ 200: { description, content: { 'application/json': { schema: { type: 'object' } } } }, 304: { description: 'Not modified (ETag)' } });
export const OPENAPI = Object.freeze({
  openapi: '3.1.0',
  info: { title: 'open-postcodes', version: VERSION, license: { name: 'MIT', identifier: 'MIT' },
    description: 'Global 250-territory postal grammar and local postcode directory. Postal points are approximate location aids, never proof of a deliverable address.' },
  servers: [{ url: `http://localhost:${DEFAULT_PORT}` }],
  paths: {
    '/health': { get: { summary: 'Liveness and data mode', responses: ok('Health') } },
    '/openapi.json': { get: { summary: 'This document', responses: ok('OpenAPI 3.1 document') } },
    '/v1/countries': { get: { summary: 'All 250 countries/territories with postal system, parent and row counts', responses: ok('Countries') } },
    '/v1/countries/{cc}': { get: { summary: 'One country: grammar formats and coverage', parameters: [pp('cc', 'ISO 3166-1 alpha-2, name or alias')], responses: { ...ok('Country'), 404: { description: 'Unknown country' } } } },
    '/v1/validate': { get: { summary: 'Validate a postcode against a country grammar', parameters: [qp('code', 'Postcode as typed', true), qp('country', 'Country code, name or alias', true)], responses: ok('Validation') } },
    '/v1/parse': { get: { summary: 'Find the postcode and country hint in free text', parameters: [qp('q', 'Free text, e.g. "D-80331 München"', true)], responses: ok('Parse result') } },
    '/v1/postcodes/{code}': { get: { summary: 'Rows stored under one postcode (exact or stored prefix)', parameters: [pp('code', 'Postcode'), qp('country', 'Optional country filter (includes postal children)'), qp('limit', '1-50', false, { type: 'integer' })], responses: ok('Search result') } },
    '/v1/locate/{code}': { get: { summary: 'Every country reading of a code with coarser fallbacks (ZIP+4→ZIP, Eircode→routing key, …)', parameters: [pp('code', 'Postcode'), qp('country', 'Optional country filter')], responses: ok('Locate result') } },
    '/v1/nearest': { get: { summary: 'Reverse lookup: nearest postcode point', parameters: [qp('lat', 'Latitude', true, { type: 'number' }), qp('lng', 'Longitude', true, { type: 'number' }), qp('country', 'Optional country'), qp('maxKm', 'Radius 0.1-500 km', false, { type: 'number' })], responses: ok('Nearest result') } },
    '/v1/sources': { get: { summary: 'Data sources, licences and share-alike downloads', responses: ok('Sources') } },
    '/v1/share-alike/{slug}.csv': { get: { summary: 'RFC 4180 CSV of share-alike rows (e.g. odbl), with notice lines and formula-injection guard', parameters: [pp('slug', 'Licence slug, e.g. odbl')], responses: { 200: { description: 'CSV', content: { 'text/csv': { schema: str } } }, 404: { description: 'No such licence group' } } } },
  },
});

/** Drop trailing slashes in linear time; /\/+$/ backtracks quadratically on long slash runs. */
function trimSlashes(path) {
  let end = path.length;
  while (end && path[end - 1] === '/') end--;
  return path.slice(0, end);
}

/** The client address. Behind a trusted proxy only the LAST X-Forwarded-For entry counts:
 * the proxy appended it, everything before it is whatever the client sent. */
export function clientIp(req, trustProxy = false) {
  if (trustProxy) {
    const last = String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
    if (net.isIP(last)) return last;
  }
  return req.socket.remoteAddress;
}

/**
 * Build the request handler. `directory` defaults to the bundled data.
 * `trustProxy`: only behind your own reverse proxy that appends X-Forwarded-For.
 * `onError` receives unexpected errors; clients only see a generic 500.
 * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => void}
 */
export function createHandler({ directory = createPostcodeDirectory(), limiter = new RateLimiter(), trustProxy = false,
  onError = (error) => console.error('open-postcodes:', error) } = {}) {
  const csvCache = new Map(); // slug → { signature, csv }: a full export is too costly to rebuild per request
  const shareAlikeCsv = (slug) => {
    const signature = directory.signature(), hit = csvCache.get(slug);
    if (hit?.signature === signature) return hit.csv;
    const csv = directory.shareAlikeCsv(slug);
    if (csv) csvCache.set(slug, { signature, csv });
    return csv;
  };
  const send = (req, res, status, body, { type = 'application/json; charset=utf-8', cache = 'public, max-age=300' } = {}) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    const etag = `"${crypto.createHash('sha256').update(text).digest('base64url').slice(0, 32)}"`;
    const headers = { 'content-type': type, etag, 'cache-control': cache, 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer' };
    if (status === 200 && String(req.headers['if-none-match'] || '').split(',').some((tag) => tag.trim() === etag)) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(status, { ...headers, 'content-length': Buffer.byteLength(text) });
    res.end(req.method === 'HEAD' ? undefined : text);
  };
  const fail = (req, res, status, error, message) => send(req, res, status, { error, message }, { cache: 'no-store' });
  const statusCode = (result) => (result.status === 'invalid_query' || result.status === 'country_unknown' ? 400 : 200);

  return (req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, HEAD, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type, if-none-match');
    res.setHeader('access-control-expose-headers', 'etag, x-ratelimit-remaining');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(req, res, 405, 'method_not_allowed', 'Only GET and HEAD.');
    const quota = limiter.take(clientIp(req, trustProxy));
    res.setHeader('x-ratelimit-remaining', String(quota.remaining));
    if (!quota.ok) { res.setHeader('retry-after', String(Math.ceil(quota.resetMs / 1000))); return fail(req, res, 429, 'rate_limited', 'Too many requests.'); }
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return fail(req, res, 400, 'bad_request', 'Malformed URL.'); }
    const q = (name) => url.searchParams.get(name) ?? '';
    let route;
    try { route = trimSlashes(decodeURIComponent(url.pathname)) || '/'; } catch { return fail(req, res, 400, 'bad_request', 'Malformed path.'); }
    try {
      if (route === '/' || route === '/health') return send(req, res, 200, { status: 'ok', name: '@shadojus/open-postcodes', version: VERSION, mode: directory.mode(), rows: directory.coverage().rows, countries: 252 }, { cache: 'no-store' });
      if (route === '/openapi.json') return send(req, res, 200, OPENAPI);
      if (route === '/v1/countries') {
        const list = directory.countries();
        return send(req, res, 200, { count: list.length, noPostalSystem: NO_POSTAL_SYSTEM.length, countries: list });
      }
      let m;
      if ((m = /^\/v1\/countries\/(.+)$/.exec(route))) {
        const cc = countryCode(m[1]);
        if (!cc) return fail(req, res, 404, 'country_unknown', `Unknown country: ${m[1].slice(0, 40)}`);
        const f = FORMATS[cc];
        return send(req, res, 200, { ...directory.status(cc), name: countryName(cc),
          format: f.system === 'none' ? { system: 'none' } : { system: f.system, parent: POSTAL_PARENT[cc] || '', stored: f.stored || '',
            full: f.full.map((re) => re.source), partial: f.partial.map(([k, re]) => ({ kind: k, regex: re.source })), extended: f.extended.map(([k, re]) => ({ kind: k, regex: re.source })) } });
      }
      if (route === '/v1/validate') {
        if (!q('code') || !q('country')) return fail(req, res, 400, 'invalid_query', 'code and country are required.');
        const cc = countryCode(q('country')) || q('country');
        return send(req, res, 200, validate(q('code').slice(0, 40), cc));
      }
      if (route === '/v1/parse') {
        if (!q('q')) return fail(req, res, 400, 'invalid_query', 'q is required.');
        return send(req, res, 200, parse(q('q')));
      }
      if ((m = /^\/v1\/postcodes\/(.+)$/.exec(route))) { const r = directory.search(m[1], { country: q('country'), limit: q('limit') }); return send(req, res, statusCode(r), r); }
      if ((m = /^\/v1\/locate\/(.+)$/.exec(route))) { const r = directory.locate(m[1], { country: q('country') }); return send(req, res, statusCode(r), r); }
      if (route === '/v1/nearest') { const r = directory.nearest(q('lat'), q('lng'), { country: q('country'), maxKm: q('maxKm') }); return send(req, res, statusCode(r), r); }
      if (route === '/v1/sources') {
        return send(req, res, 200, { sources: directory.sources().map(({ rowids, ...rest }) => rest), precision: PRECISION,
          shareAlike: directory.shareAlikeGroups().map(({ slug, license, licenseUrl, ids }) => ({ slug, license, licenseUrl, sources: ids, href: `/v1/share-alike/${slug}.csv` })) });
      }
      if ((m = /^\/v1\/share-alike\/([a-z0-9-]{1,40})\.csv$/.exec(route))) {
        const csv = shareAlikeCsv(m[1]);
        if (!csv) return fail(req, res, 404, 'not_found', `No share-alike group: ${m[1]}`);
        res.setHeader('content-disposition', `attachment; filename="open-postcodes-${csv.slug}.csv"`);
        return send(req, res, 200, csv.body, { type: 'text/csv; charset=utf-8; header=present' });
      }
      return fail(req, res, 404, 'not_found', 'No such route. See /openapi.json');
    } catch (error) {
      onError(error); // may name local paths: log it, never send it
      return fail(req, res, 500, 'internal_error', 'Internal error.');
    }
  };
}

/** Start a server; resolves with the listening http.Server. */
export function startServer({ port = DEFAULT_PORT, host = '127.0.0.1', ...options } = {}) {
  // Tight limits: requests have no body and short URLs, slow or idle clients are dropped.
  const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 15_000, keepAliveTimeout: 5_000,
    connectionsCheckingInterval: 5_000 }, createHandler(options));
  server.maxConnections = 512;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
