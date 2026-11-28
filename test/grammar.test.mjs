// Grammar contract: 250 territories, 52 without postcodes, shared systems, fallbacks, parse().
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/grammar.mjs';
import { COUNTRIES, COUNTRY_ALIAS_CONFLICTS, countryCode, countryName } from '../src/countries.mjs';
import { parse } from '../src/index.mjs';

test('250 countries and territories, one format entry each', () => {
  assert.equal(COUNTRIES.length, 250);
  assert.equal(Object.keys(G.FORMATS).length, 250);
  assert.deepEqual(Object.keys(G.FORMATS).sort(), COUNTRIES.map((c) => c.code).sort());
  assert.equal(new Set(COUNTRIES.map((c) => c.code)).size, 250);
  assert.deepEqual(COUNTRY_ALIAS_CONFLICTS, []);
});

test('52 territories have no postal system, and their format says so', () => {
  assert.equal(G.NO_POSTAL_SYSTEM.length, 52);
  assert.equal(new Set(G.NO_POSTAL_SYSTEM).size, 52);
  for (const cc of G.NO_POSTAL_SYSTEM) assert.equal(G.FORMATS[cc].system, 'none', cc);
  assert.equal(Object.values(G.FORMATS).filter((f) => f.system === 'none').length, 52);
  for (const cc of ['HK', 'AE', 'QA', 'JM', 'FJ']) assert.equal(G.validate('12345', cc).reason, 'no-postal-system');
});

test('shared systems name their parent; Crown Dependencies share GB', () => {
  for (const [child, parent] of Object.entries(G.POSTAL_PARENT)) {
    assert.equal(G.FORMATS[child].system, 'shared', child);
    assert.equal(G.FORMATS[child].parent, parent, child);
  }
  for (const cc of ['GG', 'JE', 'IM']) assert.equal(G.parentOf(cc), 'GB');
  assert.deepEqual(G.family('GB').sort(), ['GB', 'GG', 'IM', 'JE']);
  assert.ok(G.family('FR').includes('MC'));
  assert.equal(G.validate('GY1 1AA', 'GG').valid, true);
  assert.equal(G.validate('JE3 6AA', 'JE').valid, true);
  assert.equal(G.validate('IM1 1AE', 'IM').valid, true);
  assert.equal(G.validate('JE3 6AA', 'GG').valid, false);
});

test('validate(): full, extended, partial, mismatch, unknown', () => {
  const cases = [
    ['10115', 'DE', true, 'full'], ['SW1A 1AA', 'GB', true, 'full'], ['sw1a1aa', 'GB', true, 'full'], ['K1A 0B1', 'CA', true, 'full'],
    ['1012 AB', 'NL', true, 'full'], ['90210-1234', 'US', true, 'zip+4'], ['D02 X285', 'IE', true, 'full'], ['L-4968', 'LU', true, 'full'],
    ['4968', 'LU', true, 'full'], ['100-0001', 'JP', true, 'full'], ['01310-100', 'BR', true, 'full'], ['75008 CEDEX 08', 'FR', true, 'cedex'],
    ['VLT 1117', 'MT', true, 'full'], ['GIR 0AA', 'GB', true, 'full'], ['C1425ABC', 'AR', true, 'cpa'],
  ];
  for (const [code, cc, valid, form] of cases) {
    const r = G.validate(code, cc);
    assert.equal(r.valid, valid, `${code} ${cc}`);
    assert.equal(r.form, form, `${code} ${cc}`);
  }
  assert.deepEqual([G.validate('SW1A', 'GB').valid, G.validate('SW1A', 'GB').plausible, G.validate('SW1A', 'GB').reason], [false, true, 'partial-code']);
  assert.equal(G.validate('1234', 'DE').reason, 'pattern-mismatch');
  assert.equal(G.validate('K1A 0B1', 'GB').valid, false, 'K1A is Canadian, not a British outward code');
  assert.equal(G.validate('10115', 'ZZ').reason, 'unknown-country');
  assert.equal(G.validate('', 'DE').reason, 'empty');
});

test('keysFor(): fine to coarse fallbacks', () => {
  const kinds = (code, cc) => G.keysFor(code, cc).map((k) => `${k.key}:${k.match}${k.kind ? `:${k.kind}` : ''}`);
  assert.deepEqual(kinds('SW1A 1AA', 'GB'), ['SW1A1AA:exact', 'SW1A1:fallback:gb-sector', 'SW1A:fallback:gb-district']);
  assert.deepEqual(kinds('90210-1234', 'US'), ['902101234:exact', '90210:fallback:zip+4']);
  assert.deepEqual(kinds('D02 X285', 'IE'), ['D02X285:exact', 'D02:fallback:eircode-routing-key']);
  assert.deepEqual(kinds('4968', 'LU'), ['4968:exact', 'L4968:stored-prefix']);
  assert.ok(kinds('75001 CEDEX 1', 'FR').includes('75001:fallback:cedex-base'));
  assert.ok(kinds('K1A 0B1', 'CA').includes('K1A:fallback:ca-fsa'));
});

test('parse(): prefixes, country words, regions, weak years', () => {
  assert.deepEqual([parse('D-80331 München').code, parse('D-80331 München').countryHint], ['80331', 'DE']);
  assert.equal(parse('Beverly Hills, CA 90210').countryHint, 'US');
  assert.equal(parse('Sydney NSW 2000').countryHint, 'AU');
  assert.equal(parse('Italien 28100').countryHint, 'IT');
  assert.equal(parse('SW1A 1AA').countryHint, 'GB');
  assert.equal(parse('1012 AB Amsterdam').countryHint, 'NL');
  assert.equal(parse('konzerte 2026').weak, true);
  assert.equal(parse('CEP 01310-100').rest, '');
  assert.equal(parse('').code, '');
});

test('country names, aliases and endonyms resolve', () => {
  assert.equal(countryCode('Deutschland'), 'DE');
  assert.equal(countryCode('UK'), 'GB');
  assert.equal(countryCode('côte d’ivoire'), 'CI');
  assert.equal(countryCode('Schweiz'), 'CH');
  assert.equal(countryCode('Nippon'), 'JP');
  assert.equal(countryCode('Narnia'), '');
  assert.equal(countryName('xk'), 'Kosovo');
});

test('precision vocabulary: ranked, honest notes, point-less kinds', () => {
  assert.equal(Object.keys(G.PRECISION).length, 24);
  assert.deepEqual([...new Set(Object.values(G.PRECISION).map((p) => p.rank))].sort(), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([...G.NO_POINT_PRECISION].sort(), ['post-office-code', 'postcode-no-point', 'postcode-zone']);
  assert.equal(G.precisionOf('osm-address-centroid').rank, 5);
  assert.equal(G.precisionOf('commune-centre').rank, 2);
  assert.equal(G.precisionOf('historic-code').rank, 0);
  assert.equal(G.precisionOf('postcode-place-centroid').rank, 2, 'a place centre is not an address centroid');
});

test('grammarData() regex sources round-trip', () => {
  const data = G.grammarData();
  for (const [cc, f] of Object.entries(data.formats)) {
    if (f.system === 'none') continue;
    for (const src of f.full) assert.doesNotThrow(() => new RegExp(`^(?:${src})$`), cc);
  }
  assert.equal(new RegExp(`^(?:${data.formats.GB.full[0]})$`).test('SW1A 1AA'), true);
});
