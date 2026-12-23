#!/usr/bin/env node
// Regenerates every derived copy from the single sources of truth:
//   src/grammar.mjs + src/countries.mjs  → docs/grammar.mjs, docs/countries.mjs
//   grammar + countries (as plain data)   → data/grammar.json, python/shadojus_postcodes/data/grammar.json
//   data/world-places-postcodes.json.gz     → docs/world-places-postcodes.json.gz
//   data/seed.json                         → docs/postcodes-seed.json, python/shadojus_postcodes/data/seed.json
// `node tools/sync.mjs --check` exits 1 when a copy has drifted (CI and tests use it).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { grammarData } from '../src/grammar.mjs';
import { COUNTRIES } from '../src/countries.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

export function expectedFiles() {
  const grammar = `${JSON.stringify({ ...grammarData(), countries: COUNTRIES.map(({ code, name, aliases }) => ({ code, name, aliases })) }, null, 1)}\n`;
  const seed = read('data/seed.json');
  return {
    'docs/grammar.mjs': read('src/grammar.mjs'),
    'docs/countries.mjs': read('src/countries.mjs'),
    'docs/postcodes-seed.json': seed,
    'docs/world-places-postcodes.json.gz': fs.readFileSync(path.join(root, 'data/world-places-postcodes.json.gz')),
    'data/grammar.json': grammar,
    'python/shadojus_postcodes/data/grammar.json': grammar,
    'python/shadojus_postcodes/data/seed.json': seed,
  };
}

export function drift() {
  const out = [];
  for (const [rel, body] of Object.entries(expectedFiles())) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file) || !fs.readFileSync(file).equals(Buffer.from(body))) out.push(rel);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const list = drift();
    if (list.length) { console.error(`out of sync: ${list.join(', ')} — run: node tools/sync.mjs`); process.exit(1); }
    console.log('all derived copies in sync');
  } else {
    for (const [rel, body] of Object.entries(expectedFiles())) {
      const file = path.join(root, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
      console.log(`wrote ${rel}`);
    }
  }
}
