// Place-name search for the explorer: the way people type, not the way the data spells it.
const LETTERS = { ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th', ø: 'o', ł: 'l', đ: 'd', ð: 'd', ħ: 'h', ı: 'i' };

/** "Łódź" → "lodz", "Sankt Gallen" and "St. Gallen" → "st gallen". */
export const foldName = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[ßæœþøłđðħı]/g, (c) => LETTERS[c]).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  .replace(/(^| )(?:sankt|saint)(?= )/g, '$1st');

/** English and German city names the bundled rows list under their local name. */
export const CITY_NAMES = {
  'München': ['Munich'], 'Köln': ['Cologne'], 'Nürnberg': ['Nuremberg'], Wien: ['Vienna'], 'Genève': ['Geneva', 'Genf'],
  Roma: ['Rome', 'Rom'], Milano: ['Milan', 'Mailand'], Turin: ['Torino'], Firenze: ['Florence', 'Florenz'], Napoli: ['Naples', 'Neapel'],
  Warszawa: ['Warsaw', 'Warschau'], 'Kraków': ['Cracow', 'Krakau'], 'Gdańsk': ['Danzig'], 'Wrocław': ['Breslau'], Praha: ['Prague', 'Prag'],
  Brno: ['Brünn'], Beograd: ['Belgrade', 'Belgrad'], 'București': ['Bucharest', 'Bukarest'], 'Αθήνα': ['Athens', 'Athen', 'Athina'], 'София': ['Sofia'],
  'København': ['Copenhagen', 'Kopenhagen'], 'Göteborg': ['Gothenburg'], Lisboa: ['Lisbon', 'Lissabon'], Moscow: ['Moskau', 'Moskva'],
  Cairo: ['Kairo'], Beijing: ['Peking'], Chiyoda: ['Tokyo', 'Tokio'], Bruxelles: ['Brussels', 'Brüssel'], Antwerpen: ['Antwerp'],
  Brugge: ['Bruges', 'Brügge'], 'Liège': ['Lüttich'], Strasbourg: ['Straßburg'], Nice: ['Nizza'], Ljubljana: ['Laibach'], Luxembourg: ['Luxemburg'],
  Damascus: ['Damaskus'], Baghdad: ['Bagdad'], Tehran: ['Teheran'], Riyadh: ['Riad'], Mumbai: ['Bombay'], Singapore: ['Singapur'],
};
const LOCAL = new Map(Object.entries(CITY_NAMES).flatMap(([local, names]) => names.map((n) => [foldName(n), foldName(local)])));

/** Split "Berlin, Germany" or "New York USA" into place and country. Two letters count only after a comma. */
export function splitCountry(text, countryOf) {
  const comma = /^(.{2,}?)\s*,\s*([^,]{2,})$/u.exec(text.trim());
  if (comma && countryOf(comma[2].trim())) return { place: comma[1], country: countryOf(comma[2].trim()) };
  const words = text.trim().split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    const name = words.slice(i).join(' ');
    if (name.length > 2 && countryOf(name)) return { place: words.slice(0, i).join(' '), country: countryOf(name) };
  }
  return null;
}

/** Rows need `fold` and `alt` (folded names) and may carry `pop`. Exact names first, bigger places first. */
export function searchPlaces(rows, text, countryOf = () => '') {
  const find = (query, country) => {
    const q = foldName(query);
    if (q.length < 2) return [];
    const umlaut = q.replace(/([aou])e/g, '$1');
    const keys = [...new Set([q, umlaut, LOCAL.get(q)].filter(Boolean))];
    const local = LOCAL.get(q);
    const rank = (r) => {
      let best = 3;
      for (const key of keys) for (const name of [r.fold, r.alt]) {
        if (!name) continue;
        if (name === key) best = Math.min(best, 0);
        else if (key !== local && name.startsWith(key)) best = Math.min(best, 1);
        else if (key !== local && name.includes(key)) best = Math.min(best, 2);
      }
      return best;
    };
    return rows.filter((r) => !country || r.country === country).map((r) => ({ r, rank: rank(r) })).filter((x) => x.rank < 3)
      .sort((a, b) => a.rank - b.rank || (b.r.pop || 0) - (a.r.pop || 0)).map((x) => x.r);
  };
  const tail = splitCountry(text, countryOf);
  const inCountry = tail ? find(tail.place, tail.country) : [];
  return inCountry.length ? inCountry : find(text, '');
}
