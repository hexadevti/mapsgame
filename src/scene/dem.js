// Amostragem do relevo independente da câmera.
// Usa os mesmos tiles suavizados (ground.js) que o MapLibre usa para desenhar o terreno e
// interpola do mesmo jeito (bilinear, amostra no canto do pixel), para que as
// ruas 3D fiquem exatamente sobre o chão renderizado.

import { groundTile } from '../ground.js';

const Z = 14;          // mesmo maxzoom da fonte 'terrain' em main.js
const SIZE = 256;
const DEG = Math.PI / 180;

const tiles = new Map();   // "x/y" -> Float32Array
const pending = new Map(); // "x/y" -> Promise

function toPixel(lng, lat) {
  const n = 2 ** Z * SIZE;
  const sin = Math.sin(lat * DEG);
  return [
    ((lng + 180) / 360) * n,
    (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n,
  ];
}

function fetchTile(tx, ty) {
  return groundTile(Z, tx, ty);
}

function loadTile(tx, ty) {
  const key = `${tx}/${ty}`;
  if (tiles.has(key)) return Promise.resolve();
  if (!pending.has(key)) {
    pending.set(key, fetchTile(tx, ty)
      .then((d) => { tiles.set(key, d); })
      .finally(() => pending.delete(key)));
  }
  return pending.get(key);
}

/** Garante que os tiles de relevo de um raio (m) em volta do ponto estejam carregados. */
export async function loadDemArea(lng, lat, radius, onProgress = () => {}) {
  const dLat = radius / 111320;
  const dLng = radius / (111320 * Math.cos(lat * DEG));
  const [x0, y0] = toPixel(lng - dLng, lat + dLat);
  const [x1, y1] = toPixel(lng + dLng, lat - dLat);
  const jobs = [];
  // +1 pixel: a interpolação lê o vizinho da direita/de baixo
  for (let tx = Math.floor(x0 / SIZE); tx <= Math.floor((x1 + 1) / SIZE); tx++) {
    for (let ty = Math.floor(y0 / SIZE); ty <= Math.floor((y1 + 1) / SIZE); ty++) {
      jobs.push(loadTile(tx, ty));
    }
  }
  let done = 0;
  await Promise.all(jobs.map((j) => Promise.resolve(j).finally(() => onProgress(++done / jobs.length))));
}

function pixel(X, Y) {
  const t = tiles.get(`${Math.floor(X / SIZE)}/${Math.floor(Y / SIZE)}`);
  if (!t) return null;
  return t[(Y - Math.floor(Y / SIZE) * SIZE) * SIZE + (X - Math.floor(X / SIZE) * SIZE)];
}

/** Altitude do terreno (m acima do nível do mar), ou null se o tile não foi carregado. */
export function elevation(lng, lat) {
  const [x, y] = toPixel(lng, lat);
  const cx = Math.floor(x), cy = Math.floor(y);
  const tx = x - cx, ty = y - cy;
  const a = pixel(cx, cy), b = pixel(cx + 1, cy), c = pixel(cx, cy + 1), d = pixel(cx + 1, cy + 1);
  if (a == null || b == null || c == null || d == null) return a ?? null;
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
}
