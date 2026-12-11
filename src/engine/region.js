// Download de uma região inteira para a cache offline (sw.js): o plano de tiles.
//
// Para cada fonte, os tiles que os blocos do mundo (z12–z16, ver worker.js) pedem em qualquer ponto da região:
//  - mapa vetorial OpenFreeMap: z5–z14 (z14 é o máximo; z15/16 reaproveitam o z14; o mapa 2D usa os mesmos);
//    margem de 1 tile no z14 (as ruas realistas leem os 8 vizinhos)
//  - relevo Terrarium: z12–z14 com margem de 2 tiles (suavização com 3×3 vizinhos e amostragem das vias)
//  - prédios Overture: z14 (blocos z14–z16)
//  - foto de satélite: z15–z17 (bloco z pede a foto z+1, só nos blocos z14–z16)
// Um plano é uma lista de faixas { kind, z, x0, x1, y0, y1 }; o job i é achado por aritmética, sem montar a lista.

export const REGIONS = {
  rmsp: { name: 'Região Metropolitana de São Paulo', bbox: [-47.21, -24.07, -45.69, -23.18] },
  sp: { name: 'Município de São Paulo', bbox: [-46.83, -24.01, -46.36, -23.36] },
};

/** Retângulo de raio r km em volta de um ponto. */
export function around(lng, lat, km) {
  const dLat = km / 111.32, dLng = km / (111.32 * Math.cos(lat * Math.PI / 180));
  return [lng - dLng, lat - dLat, lng + dLng, lat + dLat];
}

const tx = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
const ty = (lat, z) => {
  const r = lat * Math.PI / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

function span(kind, z, [w, s, e, n], m = 0) {
  const max = 2 ** z - 1;
  return { kind, z, x0: tx(w, z) - m, x1: tx(e, z) + m, y0: Math.max(0, ty(n, z) - m), y1: Math.min(max, ty(s, z) + m) };
}
const size = (g) => (g.x1 - g.x0 + 1) * (g.y1 - g.y0 + 1);

/** sources: { overture: bool, sat: bool } */
export function plan(bbox, sources) {
  const g = [];
  for (let z = 5; z <= 14; z++) g.push(span('mvt', z, bbox, z === 14 ? 1 : 0));
  for (let z = 12; z <= 14; z++) g.push(span('dem', z, bbox, 2));
  if (sources.overture) g.push(span('overture', 14, bbox));
  if (sources.sat) for (let z = 15; z <= 17; z++) g.push(span('sat', z, bbox));
  let total = 0;
  for (const s of g) { s.start = total; total += size(s); }
  const count = {};
  for (const s of g) count[s.kind] = (count[s.kind] || 0) + size(s);
  return { spans: g, total, count };
}

/** O job i do plano: [kind, z, x, y]. */
export function job(p, i) {
  let lo = 0, hi = p.spans.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (p.spans[mid].start <= i) lo = mid; else hi = mid - 1; }
  const s = p.spans[lo], k = i - s.start, w = s.x1 - s.x0 + 1;
  const n = 2 ** s.z;
  return [s.kind, s.z, (((s.x0 + (k % w)) % n) + n) % n, s.y0 + Math.floor(k / w)];
}

/** Bytes médios por tile (estimativa para mostrar antes de baixar). */
export const AVG_BYTES = { mvt: 60e3, dem: 90e3, overture: 120e3, sat: 25e3 };
