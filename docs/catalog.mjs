// World catalog for the explorer: the same file the Node and Python packages bundle.
const normal = (code) => String(code ?? '').toUpperCase().replace(/[\s-]+/g, '');

/** Decode the positional rows of world-places-postcodes.json. */
export function catalogRows(raw) {
  return (raw.rows || []).map((t) => ({
    country: t[0], code: t[1] || '', place: t[2] || '', region: t[3] || '', district: t[4] || '',
    lat: t[5], lng: t[6],
    precision: raw.precisions?.[t[8]] || 'locality-centre', source: raw.sources?.[t[9]] || 'geonames-cities',
    pop: t[10] || 0, ascii: t[12] || '',
  }));
}

/** Read the gzip response. A server that already set Content-Encoding delivers plain JSON. */
export async function readCatalog(res) {
  const bytes = new Uint8Array(await res.arrayBuffer());
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const body = zipped ? new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')) : bytes;
  return catalogRows(await new Response(body).json());
}

/** Seed rows win; catalog rows repeating a seed postcode of the same country are dropped. */
export function mergeRows(seed, world) {
  const known = new Set(seed.map((r) => `${r.country}:${normal(r.code)}`));
  return [...seed, ...world.filter((r) => !r.code || !known.has(`${r.country}:${normal(r.code)}`))];
}
