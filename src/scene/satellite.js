// Lê a foto de satélite (Esri World Imagery) da área do carro e extrai informação dela.
// Hoje: onde há copa de árvore (para plantar árvores 3D low-poly no lugar certo).

import { SATELLITE_URL } from '../imagery.js';
import { seeded } from './world.js';

const Z = 17;          // ~1,2 m/px no equador (~1,1 m em São Paulo)
const SIZE = 256;
const DEG = Math.PI / 180;

const tiles = new Map(); // "x/y" -> Uint8ClampedArray (RGBA) | null (falhou)

async function loadTile(tx, ty) {
  const key = `${tx}/${ty}`;
  if (tiles.has(key)) return;
  tiles.set(key, null);
  try {
    const url = SATELLITE_URL.replace('{z}', Z).replace('{x}', tx).replace('{y}', ty);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bmp = await createImageBitmap(await res.blob());
    const c = new OffscreenCanvas(SIZE, SIZE);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, SIZE, SIZE);
    tiles.set(key, g.getImageData(0, 0, SIZE, SIZE).data);
  } catch (err) {
    console.warn('[sat] tile falhou', key, err.message);
  }
}

const worldPx = (lng, lat) => {
  const n = 2 ** Z * SIZE, sin = Math.sin(lat * DEG);
  return [((lng + 180) / 360) * n, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n];
};

/** Baixa as fotos de um raio (m) em volta do ponto. Falhas não interrompem o jogo. */
export async function loadSatArea(lng, lat, radius, onProgress = () => {}) {
  const dLat = radius / 111320, dLng = radius / (111320 * Math.cos(lat * DEG));
  const [x0, y0] = worldPx(lng - dLng, lat + dLat);
  const [x1, y1] = worldPx(lng + dLng, lat - dLat);
  const jobs = [];
  for (let tx = Math.floor(x0 / SIZE); tx <= Math.floor(x1 / SIZE); tx++) {
    for (let ty = Math.floor(y0 / SIZE); ty <= Math.floor(y1 / SIZE); ty++) jobs.push(tx * 1e6 + ty);
  }
  let done = 0;
  await Promise.all(jobs.map((k) => Promise.resolve(loadTile(Math.floor(k / 1e6), k % 1e6))
    .finally(() => onProgress(++done / jobs.length))));
}

function rgbAt(X, Y) {
  const t = tiles.get(`${Math.floor(X / SIZE)}/${Math.floor(Y / SIZE)}`);
  if (!t) return null;
  const i = ((Y % SIZE) * SIZE + (X % SIZE)) * 4;
  return [t[i], t[i + 1], t[i + 2]];
}

/**
 * Procura copas de árvores na foto e devolve posições de árvores (sistema local do mundo).
 * Copa = verde (excesso de verde), escura e com textura; grama é mais clara e lisa.
 */
export function detectTrees(world, radius, { spacing = 5.5 } = {}) {
  const { origin: O, scale } = world;
  const n = 2 ** Z * SIZE;
  const CELL = 2; // m
  const N = Math.floor((2 * radius) / CELL);
  const isTree = new Uint8Array(N * N);
  const toPx = (x, y) => [Math.floor((O.x + x * scale) * n), Math.floor((O.y - y * scale) * n)];

  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = -radius + (i + 0.5) * CELL, y = -radius + (j + 0.5) * CELL;
      const [X, Y] = toPx(x, y);
      // 3x3 pixels em volta: cor média e variação de brilho
      let r = 0, g = 0, b = 0, l1 = 0, l2 = 0, k = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const c = rgbAt(X + dx, Y + dy);
        if (!c) continue;
        r += c[0]; g += c[1]; b += c[2];
        const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
        l1 += l; l2 += l * l; k++;
      }
      if (k < 5) continue;
      r /= k; g /= k; b /= k; l1 /= k;
      const std = Math.sqrt(Math.max(0, l2 / k - l1 * l1));
      // verde de verdade: sombra de prédio e laje cinza na foto têm só um leve tom esverdeado
      const exg = 2 * g - r - b, gc = g / (r + g + b + 1);
      if (exg > 20 && gc > 0.38 && g > r + 6 && g > b + 6 && l1 < 125) isTree[j * N + i] = 1;
    }
  }

  // não planta no asfalto (copas por cima da rua aparecem na foto, mas o tronco fica na calçada)
  const onRoad = (x, y) => {
    if (world.ground?.waterAt?.(x, y)) return true; // e nem na água
    const c = world.ground?.classAt(x, y) ?? -1;
    if (c >= 0) return c === 2 || (world.ground.roadField(x, y) < 0.6);
    const q = world.surface.atGround(x, y, world.terrainAt(x, y) ?? 0);
    return q && q.way.kind === 'drive' && q.dist < q.way.hw + 0.6;
  };

  // amostragem com distância mínima (Poisson-disc simplificado) em ordem aleatória fixa
  const rnd = seeded(Math.round(O.x * 1e7) ^ Math.round(O.y * 1e7));
  const order = [];
  for (let c = 0; c < N * N; c++) if (isTree[c]) order.push(c);
  for (let a = order.length - 1; a > 0; a--) {
    const b = Math.floor(rnd() * (a + 1));
    [order[a], order[b]] = [order[b], order[a]];
  }
  const G = spacing, grid = new Map(), out = [];
  const near = (x, y) => {
    const gi = Math.floor(x / G), gj = Math.floor(y / G);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const p of grid.get(`${gi + a},${gj + b}`) ?? []) if ((p.x - x) ** 2 + (p.y - y) ** 2 < G * G) return true;
    }
    return false;
  };
  for (const c of order) {
    const i = c % N, j = Math.floor(c / N);
    const x = -radius + (i + rnd()) * CELL, y = -radius + (j + rnd()) * CELL;
    if (near(x, y) || onRoad(x, y)) continue;
    // porte: quanto da vizinhança (7x7 células = 14 m) também é copa
    let cnt = 0;
    for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
      const ii = i + a, jj = j + b;
      if (ii >= 0 && jj >= 0 && ii < N && jj < N) cnt += isTree[jj * N + ii];
    }
    if (cnt < 6) continue; // pixel verde isolado: ruído
    const p = { x, y, s: 0.7 + 0.6 * Math.min(1, cnt / 40) + rnd() * 0.25, rnd: rnd() };
    out.push(p);
    const key = `${Math.floor(x / G)},${Math.floor(y / G)}`;
    (grid.get(key) ?? grid.set(key, []).get(key)).push(p);
  }
  /** Há copa na foto a até r m de (x, y)? null = sem foto ali (não dá para conferir). */
  out.canopyAt = (x, y, r = 4) => {
    const ci = Math.floor((x + radius) / CELL), cj = Math.floor((y + radius) / CELL), k = Math.ceil(r / CELL);
    if (ci < 0 || cj < 0 || ci >= N || cj >= N) return null;
    const [X, Y] = toPx(x, y);
    if (!rgbAt(X, Y)) return null;
    for (let b = -k; b <= k; b++) for (let a = -k; a <= k; a++) {
      const ii = ci + a, jj = cj + b;
      if (ii >= 0 && jj >= 0 && ii < N && jj < N && isTree[jj * N + ii]) return true;
    }
    return false;
  };
  return out;
}

export function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Cor típica (mediana) da foto dentro de um polígono local [[x,y],...] — a cor do telhado.
 * Devolve [r,g,b] 0..255 ou null se a foto não estiver disponível.
 */
export function sampleRegion(world, ring) {
  const { origin: O, scale } = world;
  const n = 2 ** Z * SIZE;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const step = Math.max(1, Math.sqrt(((x1 - x0) * (y1 - y0)) / 250));
  const R = [], G = [], B = [];
  for (let y = y0 + step / 2; y < y1; y += step) {
    for (let x = x0 + step / 2; x < x1; x += step) {
      if (!pointInRing(x, y, ring)) continue;
      const c = rgbAt(Math.floor((O.x + x * scale) * n), Math.floor((O.y - y * scale) * n));
      if (c) { R.push(c[0]); G.push(c[1]); B.push(c[2]); }
    }
  }
  if (R.length < 3) return null;
  const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  return [med(R), med(G), med(B)];
}

/**
 * Cor média da foto em volta de (x, y) local (3x3 pixels ≈ 3 m) e variação de brilho.
 * Devolve { r, g, b, l, std } (0–255) ou null sem foto.
 */
export function satSample(world, x, y) {
  const { origin: O, scale } = world;
  const n = 2 ** Z * SIZE;
  const X = Math.floor((O.x + x * scale) * n), Y = Math.floor((O.y - y * scale) * n);
  let r = 0, g = 0, b = 0, l1 = 0, l2 = 0, k = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const c = rgbAt(X + dx, Y + dy);
    if (!c) continue;
    r += c[0]; g += c[1]; b += c[2];
    const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    l1 += l; l2 += l * l; k++;
  }
  if (k < 5) return null;
  l1 /= k;
  return { r: r / k, g: g / k, b: b / k, l: l1, std: Math.sqrt(Math.max(0, l2 / k - l1 * l1)) };
}
