#!/usr/bin/env node
// Maintenance tool: turns Natural Earth country polygons (public domain) into docs/land.json,
// the coastline and border layer of the explorer map.
//   npm pack world-atlas@2 && tar xzf world-atlas-*.tgz
//   node tools/build-land.mjs package/countries-50m.json
// Output: { source, prec, rings: [[x0, y0, dx, dy, …], …] } — integers, delta coded, degrees × prec.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PREC = 100;
const TOLERANCE = 0.04; // degrees

/** Douglas–Peucker line simplification; the end points always stay. */
export function simplify(pts, eps = TOLERANCE) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [x1, y1] = pts[a], dx = pts[b][0] - x1, dy = pts[b][1] - y1, len = dx * dx + dy * dy;
    let at = -1, max = eps;
    for (let i = a + 1; i < b; i++) {
      const t = len ? Math.max(0, Math.min(1, ((pts[i][0] - x1) * dx + (pts[i][1] - y1) * dy) / len)) : 0;
      const d = Math.hypot(pts[i][0] - x1 - t * dx, pts[i][1] - y1 - t * dy);
      if (d > max) { max = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function encode(pts, shift) {
  const out = [];
  let px = 0, py = 0;
  for (const [lng, lat] of pts) {
    const x = Math.round((lng + shift) * PREC), y = Math.round(lat * PREC);
    if (out.length && x === px && y === py) continue;
    out.push(x - px, y - py);
    px = x; py = y;
  }
  return out;
}

/** TopoJSON → simplified rings. Arcs are simplified once, so shared borders stay identical. */
export function landRings(topo) {
  const { scale: [sx, sy], translate: [tx, ty] } = topo.transform;
  const arcs = topo.arcs.map((arc) => {
    let x = 0, y = 0;
    return simplify(arc.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; }));
  });
  const rings = [];
  for (const g of topo.objects.countries.geometries) {
    const polygons = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
    for (const ring of polygons.flat()) {
      const pts = [];
      for (const i of ring) {
        const arc = i < 0 ? [...arcs[~i]].reverse() : arcs[i];
        pts.push(...(pts.length ? arc.slice(1) : arc));
      }
      // Unroll jumps over the antimeridian; a ring that circles the globe closes over the pole.
      let turn = 0;
      const flat = pts.map(([lng, lat], i) => {
        if (i) { const d = lng - pts[i - 1][0]; if (d > 180) turn -= 360; else if (d < -180) turn += 360; }
        return [lng + turn, lat];
      });
      const first = flat[0], last = flat[flat.length - 1];
      if (Math.abs(last[0] - first[0]) > 180) flat.push([last[0], -90], [first[0], -90], first);
      const xs = flat.map((p) => p[0]), lo = Math.min(...xs), hi = Math.max(...xs);
      for (const shift of [0, -360, 360]) {
        if (hi + shift <= -180 || lo + shift >= 180) continue;
        const out = encode(flat, shift);
        if (out.length >= 8) rings.push(out);
      }
    }
  }
  return rings;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = process.argv[2];
  if (!input) { console.error('usage: node tools/build-land.mjs <countries-50m.json>'); process.exit(1); }
  const rings = landRings(JSON.parse(fs.readFileSync(input, 'utf8')));
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'land.json');
  fs.writeFileSync(file, `${JSON.stringify({ source: 'Natural Earth 1:50m, public domain', prec: PREC, rings })}\n`);
  console.log(`wrote docs/land.json: ${rings.length} rings, ${fs.statSync(file).size} bytes`);
}
