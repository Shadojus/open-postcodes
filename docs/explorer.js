import * as G from './grammar.mjs';
import { COUNTRIES, countryCode, countryName } from './countries.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NS = 'http://www.w3.org/2000/svg';
const sysOf = (cc) => G.FORMATS[cc]?.system || (G.NO_POSTAL_SYSTEM.includes(cc) ? 'none' : 'unknown');
const flagName = (cc) => countryName(cc) || cc;

let rows = [];
let selected = -1;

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
  const out = [];
  for (const r of rows) {
    if (!ccs.has(r.country)) continue;
    const rn = G.normalise(r.code);
    let hit = rn === norm;
    if (!hit) hit = G.keysFor(parsed.code, r.country).some((k) => k.key === rn);
    if (hit) out.push(r);
  }
  return out;
}

function card(r, extra = '') {
  const i = rows.indexOf(r);
  return `<div class="card" tabindex="0" role="button" data-i="${i}">
    <span class="code">${esc(r.code)}</span>
    <span class="where">${esc(r.place)}${r.district && r.district !== r.place ? ', ' + esc(r.district) : ''}<br><span class="sub">${esc(r.region)} · ${esc(flagName(r.country))} (${esc(r.country)}) · ${r.lat.toFixed(3)}, ${r.lng.toFixed(3)}</span></span>
    ${extra}${precBadge(r.precision)}</div>`;
}

function runLookup() {
  const text = $('q').value;
  if (!text.trim()) { $('parsed').textContent = 'Type something to parse.'; $('results').innerHTML = ''; return; }
  const p = G.parse(text, { countryOf: countryCode });
  const kv = (k, v) => `<span class="kv">${k}: <b>${esc(v || '—')}</b></span>`;
  $('parsed').innerHTML = `<div>${highlight(text, p.spans)}</div><div>${kv('code', p.code)} · ${kv('country', p.countryHint ? `${p.countryHint} ${countryName(p.countryHint)}` : '')} · ${kv('via', p.hintSource)} · ${kv('place words', (p.placeWords || []).join(' '))}${p.weak ? ' · <span style="color:var(--am)">weak match</span>' : ''}</div>`;
  const found = p.code ? matchRows(p) : [];
  if (!p.code) $('results').innerHTML = '<p class="dim">No postcode found in the text.</p>';
  else if (!found.length) {
    const cs = G.countriesFor(p.code);
    $('results').innerHTML = `<p class="dim">No seed row for <code>${esc(p.code)}</code>. The grammar accepts it in: ${esc(cs.slice(0, 24).join(', ') || 'no country')}${cs.length > 24 ? '…' : ''}. The seed holds only ${rows.length} rows.</p>`;
  } else $('results').innerHTML = found.map((r) => card(r)).join('');
}

/* ── 2. map ──────────────────────────────────────────────────────────── */
const W = 720, H = 360;
const X = (lng) => (lng + 180) / 360 * W;
const Y = (lat) => (90 - lat) / 180 * H;
let svg, picked = { lat: 20, lng: 0 };

function el(name, attrs, parent) {
  const e = document.createElementNS(NS, name);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

function drawMap() {
  svg = $('svgmap');
  svg.innerHTML = '';
  el('rect', { width: W, height: H, fill: '#05070b' }, svg);
  for (let lng = -180; lng <= 180; lng += 30) {
    el('line', { x1: X(lng), x2: X(lng), y1: 0, y2: H, class: lng === 0 ? 'grat eq' : 'grat' }, svg);
    if (lng < 180) el('text', { x: X(lng) + 2, y: H - 3 }, svg).textContent = lng + '°';
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    el('line', { x1: 0, x2: W, y1: Y(lat), y2: Y(lat), class: lat === 0 ? 'grat eq' : 'grat' }, svg);
    el('text', { x: 2, y: Y(lat) - 2 }, svg).textContent = lat + '°';
  }
  rows.forEach((r, i) => {
    if (G.PRECISION[r.precision]?.point === false) return;
    const c = el('circle', { cx: X(r.lng).toFixed(1), cy: Y(r.lat).toFixed(1), r: 2.2, class: 'pt', 'data-i': i }, svg);
    el('title', {}, c).textContent = `${r.code} ${r.place} (${r.country})`;
  });
  el('g', { id: 'overlay' }, svg);
}

function mark(i) {
  svg.querySelectorAll('.pt.on').forEach((n) => n.classList.remove('on'));
  document.querySelectorAll('.card.on').forEach((n) => n.classList.remove('on'));
  selected = i;
  if (i < 0) return;
  const pt = svg.querySelector(`.pt[data-i="${i}"]`);
  if (pt) { pt.classList.add('on'); pt.setAttribute('r', 4); svg.appendChild(pt); setTimeout(() => pt.setAttribute('r', 2.2), 1500); }
  document.querySelectorAll(`.card[data-i="${i}"]`).forEach((n) => n.classList.add('on'));
}

const rad = (d) => d * Math.PI / 180;
function haversine(a, b, c, d) {
  const h = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function reverse(lat, lng) {
  picked = { lat, lng };
  const ov = svg.querySelector('#overlay');
  ov.innerHTML = '';
  el('circle', { cx: X(lng), cy: Y(lat), r: 3, class: 'pick' }, ov);
  el('circle', { cx: X(lng), cy: Y(lat), r: 8, class: 'ring' }, ov);
  const near = rows.map((r, i) => ({ r, i, km: haversine(lat, lng, r.lat, r.lng) }))
    .filter((x) => G.PRECISION[x.r.precision]?.point !== false)
    .sort((a, b) => a.km - b.km).slice(0, 6);
  $('revout').textContent = `Point ${lat.toFixed(2)}°, ${lng.toFixed(2)}° — nearest ${near.length} seed rows (approximate):`;
  $('revlist').innerHTML = near.map((x) => card(x.r, `<span class="km">${Math.round(x.km).toLocaleString('en')} km</span>`)).join('');
}

function mapEvents() {
  svg.addEventListener('click', (e) => {
    const pt = e.target.closest?.('.pt');
    const m = svg.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const lng = Math.max(-180, Math.min(180, p.x / W * 360 - 180)), lat = Math.max(-90, Math.min(90, 90 - p.y / H * 180));
    reverse(lat, lng);
    if (pt) { const i = +pt.dataset.i; mark(i); }
  });
  svg.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 15 : 5;
    const d = { ArrowLeft: [0, -step], ArrowRight: [0, step], ArrowUp: [step, 0], ArrowDown: [-step, 0] }[e.key];
    if (d) { e.preventDefault(); reverse(Math.max(-90, Math.min(90, picked.lat + d[0])), Math.max(-180, Math.min(180, picked.lng + d[1]))); }
    else if (e.key === 'Enter') { e.preventDefault(); reverse(picked.lat, picked.lng); }
  });
}

/* shared card click / keyboard */
function cardEvents() {
  const act = (e) => {
    const c = e.target.closest('.card');
    if (!c) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    mark(+c.dataset.i);
    c.classList.add('on');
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
  ['CLI', 'npx @shadojus/open-postcodes lookup 10115 --country DE'],
  ['HTTP · lookup', 'curl "http://localhost:8787/v1/postcodes/10115?country=DE"'],
  ['HTTP · validate', 'curl "http://localhost:8787/v1/validate?code=SW1A1AA&country=GB"'],
  ['MCP config', '{"mcpServers":{"postcodes":{"command":"npx","args":["-y","@shadojus/open-postcodes","--mcp"]}}}'],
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

/* ── boot ────────────────────────────────────────────────────────────── */
async function boot() {
  fillSelect(); drawTerritories(); drawPrecision(); drawSnippets(); runValidate();
  $('vc').addEventListener('change', runValidate);
  $('vi').addEventListener('input', runValidate);
  $('q').addEventListener('input', runLookup);
  document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => { $('q').value = b.dataset.q; runLookup(); }));
  cardEvents();
  try {
    const res = await fetch('./postcodes-seed.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    rows = data.rows || [];
    const nc = new Set(rows.map((r) => r.country)).size;
    $('meta').textContent = `seed v${data.version} · ${data.mode} · built ${data.builtAt} · ${rows.length} rows · ${nc} countries — ${data.note || ''}`;
  } catch (err) {
    $('meta').textContent = 'Seed data could not be loaded: ' + err.message;
  }
  drawMap(); mapEvents();
  runLookup();
}
boot();
