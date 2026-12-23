import * as G from './grammar.mjs';
import { COUNTRIES, countryCode, countryName } from './countries.mjs';
import { createMap } from './map.mjs';
import { mergeRows, readCatalog } from './catalog.mjs';
import { foldName, searchPlaces } from './search.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sysOf = (cc) => G.FORMATS[cc]?.system || (G.NO_POSTAL_SYSTEM.includes(cc) ? 'none' : 'unknown');
const flagName = (cc) => countryName(cc) || cc;

let rows = [], loaded = false;

/* ── precision badge ─────────────────────────────────────────────────── */
function precBadge(p) {
  const info = G.precisionOf(p);
  const note = info.note ? ` — ${info.note}` : '';
  return `<span class="badge r${info.rank}" title="${esc(p)}${esc(note)}">${esc(p || 'postcode-area')} · rank ${info.rank}${esc(note)}</span>`;
}

/* ── 1. lookup ───────────────────────────────────────────────────────── */
function highlight(text, spans) {
  const list = (spans || []).filter((s) => s[0] >= 0 && s[1] > s[0] && s[1] <= text.length).sort((a, b) => a[0] - b[0]);
  let out = '', pos = 0;
  for (const [a, b, type] of list) {
    if (a < pos) continue;
    const cls = /code/.test(type) ? 'hl-code' : /countr/.test(type) ? 'hl-country' : /place/.test(type) ? 'hl-place' : 'hl-other';
    out += esc(text.slice(pos, a)) + `<mark class="${cls}" title="${esc(type)}">${esc(text.slice(a, b))}</mark>`;
    pos = b;
  }
  return out + esc(text.slice(pos));
}

function family(cc) {
  const set = new Set([cc]);
  const parent = G.POSTAL_PARENT[cc];
  if (parent) set.add(parent);
  for (const [child, p] of Object.entries(G.POSTAL_PARENT)) if (p === cc || (parent && p === parent)) set.add(child);
  return set;
}

function matchRows(parsed) {
  const norm = G.normalise(parsed.code);
  if (!norm) return [];
  const ccs = new Set();
  if (parsed.countryHint) family(parsed.countryHint).forEach((c) => ccs.add(c));
  else G.countriesFor(parsed.code).forEach((c) => family(c).forEach((f) => ccs.add(f)));
  const out = [], keys = new Map();
  for (const r of rows) {
    if (!ccs.has(r.country)) continue;
    if (!r.norm) continue;
    if (!keys.has(r.country)) keys.set(r.country, new Set([norm, ...G.keysFor(parsed.code, r.country).map((k) => k.key)]));
    if (keys.get(r.country).has(r.norm)) out.push(r);
  }
  return out.sort((a, b) => (b.norm === norm) - (a.norm === norm));
}

function card(r, extra = '') {
  return `<div class="card" tabindex="0" role="button" data-i="${r.i}">
    <span class="code">${esc(r.code || '—')}</span>
    <span class="where">${esc(r.place)}${r.district && r.district !== r.place ? ', ' + esc(r.district) : ''}<br><span class="sub">${esc(r.region)} · ${esc(flagName(r.country))} (${esc(r.country)}) · ${r.point ? `${r.lat.toFixed(3)}, ${r.lng.toFixed(3)}` : 'no position'}</span></span>
    ${extra}${precBadge(r.precision)}</div>`;
}

const MAX_CARDS = 12;
const list = (found) => found.slice(0, MAX_CARDS).map((r) => card(r)).join('') + (found.length > MAX_CARDS ? `<p class="dim">… and ${(found.length - MAX_CARDS).toLocaleString('en')} more matches. Add a country or place to narrow it down.</p>` : '');

function runLookup() {
  const text = $('q').value;
  if (!text.trim()) { $('parsed').textContent = 'Type something to parse.'; $('results').innerHTML = ''; return; }
  const p = G.parse(text, { countryOf: countryCode });
  const kv = (k, v) => `<span class="kv">${k}: <b>${esc(v || '—')}</b></span>`;
  if (!rows.length && !loaded) { $('parsed').textContent = 'Loading data…'; return; }
  $('parsed').innerHTML = `<div>${highlight(text, p.spans)}</div><div>${kv('code', p.code)} · ${kv('country', p.countryHint ? `${p.countryHint} ${countryName(p.countryHint)}` : '')} · ${kv('via', p.hintSource)} · ${kv('place words', (p.placeWords || []).join(' '))}${p.weak ? ' · <span style="color:var(--am)">weak match</span>' : ''}</div>`;
  let found = p.code ? matchRows(p) : [];
  const words = (p.placeWords || []).join(' ');
  if (p.code && words) {
    // "Sydney 2000" must not lead with Antwerp: rows in the named place come first.
    const named = new Set(searchPlaces(rows, words, countryCode).filter((r) => !p.countryHint || r.country === p.countryHint));
    const both = found.filter((r) => named.has(r));
    found = both.length ? [...both, ...found.filter((r) => !named.has(r))] : [...named, ...found];
  }
  if (!p.code) {
    const places = searchPlaces(rows, text, countryCode);
    $('results').innerHTML = places.length ? list(places) : `<p class="dim">${rows.length ? 'No postcode and no known place found in the text. This page bundles the larger places only; <a href="https://open-postcodes.shadojus.com">open-postcodes.shadojus.com</a> searches the full directory.' : 'Loading data…'}</p>`;
  } else if (!found.length) {
    const cs = G.countriesFor(p.code);
    $('results').innerHTML = `<p class="dim">No bundled row for <code>${esc(p.code)}</code>. The grammar accepts it in: ${esc(cs.slice(0, 24).join(', ') || 'no country')}${cs.length > 24 ? '…' : ''}. This page bundles ${rows.length.toLocaleString('en')} rows; build the full directory for complete coverage.</p>`;
  } else $('results').innerHTML = list(found);
}

/* ── 2. map ──────────────────────────────────────────────────────────── */
let map = null, picked = { lat: 20, lng: 0 };

function mark(i) {
  document.querySelectorAll('.card.on').forEach((n) => n.classList.remove('on'));
  if (i >= 0) document.querySelectorAll(`.card[data-i="${i}"]`).forEach((n) => n.classList.add('on'));
  map?.select(i);
}

const rad = (d) => d * Math.PI / 180;
function haversine(a, b, c, d) {
  const h = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function reverse(lat, lng) {
  picked = { lat, lng };
  map?.pick(picked);
  const near = rows.map((r) => ({ r, km: r.point ? haversine(lat, lng, r.lat, r.lng) : Infinity }))
    .filter((x) => x.km < Infinity)
    .sort((a, b) => a.km - b.km).slice(0, 6);
  $('revout').textContent = `Point ${lat.toFixed(2)}°, ${lng.toFixed(2)}° — nearest ${near.length} rows (approximate):`;
  $('revlist').innerHTML = near.map((x) => card(x.r, `<span class="km">${x.km < 10 ? x.km.toFixed(1) : Math.round(x.km).toLocaleString('en')} km</span>`)).join('');
}

function startMap(land) {
  map = createMap($('worldmap'), {
    rows,
    land,
    onPoint: reverse,
    onRow: (i) => { reverse(rows[i].lat, rows[i].lng); mark(i); },
    onStep: (dLat, dLng) => reverse(Math.max(-90, Math.min(90, picked.lat + dLat)), Math.max(-180, Math.min(180, picked.lng + dLng))),
    onEnter: () => reverse(picked.lat, picked.lng),
    tip: (r) => `${r.code || 'no postcode'} · ${r.place} (${r.country})`,
  });
  document.querySelectorAll('[data-zoom]').forEach((b) => b.addEventListener('click', () => map.zoom(b.dataset.zoom)));
}

/* shared card click / keyboard */
function cardEvents() {
  const act = (e) => {
    const c = e.target.closest('.card');
    if (!c) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    mark(+c.dataset.i);
    map?.show(+c.dataset.i);
    // The map sits below the results; without this a tap seems to do nothing.
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (c.closest('#results')) $('worldmap').scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  };
  for (const id of ['results', 'revlist']) { $(id).addEventListener('click', act); $(id).addEventListener('keydown', act); }
}

/* ── 3. validator ────────────────────────────────────────────────────── */
function fillSelect() {
  const sel = $('vc');
  sel.innerHTML = COUNTRIES.map((c) => {
    const s = sysOf(c.code), par = G.POSTAL_PARENT[c.code];
    const tag = s === 'none' ? ' — NONE' : s === 'shared' ? ` — shared → ${par || ''}` : '';
    return `<option value="${esc(c.code)}">${esc(c.name)} (${esc(c.code)})${tag}</option>`;
  }).join('');
  sel.value = 'GB';
}

const reasonText = { 'no-postal-system': 'This territory has no postal-code system.', 'partial-code': 'Partial code: valid prefix, not a full postcode.', 'pattern-mismatch': 'Does not match any pattern for this country.', empty: 'Enter a code.', 'unknown-country': 'Unknown country.' };

function runValidate() {
  const cc = $('vc').value, code = $('vi').value;
  const v = G.validate(code, cc), f = G.FORMATS[cc];
  let cls, label;
  if (v.system === 'none') { cls = 'none'; label = 'NO POSTAL SYSTEM'; }
  else if (v.valid) { cls = 'ok'; label = 'VALID'; }
  else if (v.plausible) { cls = 'part'; label = 'PARTIAL'; }
  else if (v.reason === 'empty') { cls = 'part'; label = 'EMPTY'; }
  else { cls = 'bad'; label = 'MISMATCH'; }
  const parent = v.parent ? ` · shares the ${esc(flagName(v.parent))} (${esc(v.parent)}) system` : '';
  $('vres').innerHTML = `<span class="v ${cls}">${label}</span> <span class="dim">${esc(v.reason ? reasonText[v.reason] || v.reason : 'Matches the grammar.')}${parent}</span>`;
  let h = `<p class="kv">system: <b>${esc(v.system)}</b> · form: <b>${esc(v.form || '—')}</b> · normalized: <b>${esc(v.normalized || '—')}</b> · spelled: <b>${esc(v.spelled || '—')}</b></p>`;
  if (f && f.system !== 'none') {
    const list = (title, items) => items.length ? `<div class="kv">${title}</div><ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '';
    h += list('full patterns', (f.full || []).map((r) => `<code>${esc(r.source)}</code>`));
    h += list('partial patterns', (f.partial || []).map(([k, r]) => `${esc(k)}: <code>${esc(r.source)}</code>`));
    h += list('extended patterns', (f.extended || []).map(([k, r]) => `${esc(k)}: <code>${esc(r.source)}</code>`));
  }
  if (v.keys.length) h += `<div class="kv">fallback key chain (exact → coarser)</div><ul>${v.keys.map((k) => `<li><code>${esc(k.key)}</code> ${esc(k.match)}${k.kind ? ' · ' + esc(k.kind) : ''}${k.to ? ' → ' + esc(k.to) : ''}</li>`).join('')}</ul>`;
  $('vdetail').innerHTML = h;
}

/* ── 4. territories ──────────────────────────────────────────────────── */
function drawTerritories() {
  const counts = { own: 0, shared: 0, none: 0, unknown: 0 };
  COUNTRIES.forEach((c) => counts[sysOf(c.code)]++);
  const total = COUNTRIES.length;
  $('counts').innerHTML = `<span><b>${total}</b> territories</span><span class="c-own"><b>${counts.own}</b> own</span><span class="c-shared"><b>${counts.shared}</b> shared</span><span class="c-none"><b>${counts.none}</b> none (${G.NO_POSTAL_SYSTEM.length})</span>`;
  $('strip').innerHTML = ['own', 'shared', 'none'].map((k) => `<i class="${k}" style="width:${(counts[k] / total * 100).toFixed(2)}%"></i>`).join('');
  $('grid').innerHTML = COUNTRIES.map((c) => {
    const s = sysOf(c.code), par = G.POSTAL_PARENT[c.code];
    const t = `${c.name} (${c.code}) — ${s}${par ? ' → ' + par : ''}`;
    return `<button class="cell ${s}" role="listitem" data-cc="${esc(c.code)}" data-s="${s}" data-t="${esc((c.name + ' ' + c.code + ' ' + s).toLowerCase())}" title="${esc(t)}" aria-label="${esc(t)}">${esc(c.code)}</button>`;
  }).join('');
  $('grid').addEventListener('click', (e) => {
    const b = e.target.closest('.cell');
    if (!b) return;
    $('vc').value = b.dataset.cc;
    runValidate();
    $('validator').scrollIntoView({ block: 'start' });
  });
  $('tf').addEventListener('input', () => {
    const q = $('tf').value.trim().toLowerCase();
    $('grid').querySelectorAll('.cell').forEach((b) => { b.hidden = !!q && !b.dataset.t.includes(q); });
  });
}

/* ── 5. precision legend ─────────────────────────────────────────────── */
function drawPrecision() {
  const keys = Object.keys(G.PRECISION).sort((a, b) => G.PRECISION[b].rank - G.PRECISION[a].rank || a.localeCompare(b));
  $('plegend').innerHTML = keys.map(precBadge).join('');
}

/* ── 6. snippets ─────────────────────────────────────────────────────── */
const SNIPS = [
  ['CLI', 'node src/cli.mjs lookup 10115 --country DE'],
  ['HTTP · lookup', 'curl "http://localhost:8787/v1/postcodes/10115?country=DE"'],
  ['HTTP · validate', 'curl "http://localhost:8787/v1/validate?code=SW1A1AA&country=GB"'],
  ['MCP config', '{"mcpServers":{"postcodes":{"command":"node","args":["/path/to/open-postcodes/src/cli.mjs","--mcp"]}}}'],
  ['Python', 'from shadojus_postcodes import PostcodeDirectory, validate; print(validate("SW1A 1AA","GB")["valid"])'],
];
function drawSnippets() {
  $('snips').innerHTML = SNIPS.map(([t, s], i) => `<div class="snip"><div class="hd"><span>${esc(t)}</span><button type="button" class="copy" data-i="${i}">Copy</button></div><pre tabindex="0">${esc(s)}</pre></div>`).join('');
  $('snips').addEventListener('click', async (e) => {
    const b = e.target.closest('.copy');
    if (!b) return;
    const text = SNIPS[+b.dataset.i][1];
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
    }
    b.textContent = 'Copied ✓';
    setTimeout(() => { b.textContent = 'Copy'; }, 1500);
  });
}

/** Keep the query in the address so that a result can be shared or reloaded. */
let shareTimer = 0;
function share() {
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => {
    const url = new URL(location.href), q = $('q').value.trim();
    if (q) url.searchParams.set('q', q); else url.searchParams.delete('q');
    history.replaceState(null, '', url);
  }, 400);
}

/* ── boot ────────────────────────────────────────────────────────────── */
async function boot() {
  fillSelect(); drawTerritories(); drawPrecision(); drawSnippets(); runValidate();
  $('vc').addEventListener('change', runValidate);
  $('vi').addEventListener('input', runValidate);
  const linked = new URLSearchParams(location.search).get('q');
  if (linked) $('q').value = linked.slice(0, 200);
  $('q').addEventListener('input', () => { runLookup(); share(); });
  document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => { $('q').value = b.dataset.q; runLookup(); share(); }));
  cardEvents();
  const get = async (url) => { const res = await fetch(url); if (!res.ok) throw new Error(`HTTP ${res.status}`); return res; };
  const [seed, world, land] = await Promise.allSettled([
    get('./postcodes-seed.json').then((r) => r.json()),
    get('./world-places-postcodes.json.gz').then(readCatalog),
    get('./land.json').then((r) => r.json()),
  ]);
  rows = mergeRows(seed.value?.rows || [], world.value || []).map((r, i) => ({
    ...r, i, norm: G.normalise(r.code), fold: foldName(r.place), alt: foldName(r.ascii),
    point: Number.isFinite(r.lat) && Number.isFinite(r.lng) && G.PRECISION[r.precision]?.point !== false,
  }));
  const failed = [['seed', seed], ['world catalog', world], ['map outlines', land]].filter(([, x]) => x.status === 'rejected').map(([n]) => n);
  $('meta').textContent = `${rows.length.toLocaleString('en')} rows · ${new Set(rows.map((r) => r.country)).size} countries and territories · built ${seed.value?.builtAt?.slice(0, 10) || '—'}`
    + (failed.length ? ` · could not load: ${failed.join(', ')}` : '');
  loaded = true;
  startMap(land.value);
  runLookup();
}
boot();
