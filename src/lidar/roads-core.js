// Ruas 3D sobre o LiDAR: o MESMO modelo de ruas da engine (engine/roads.js: greide com rampa máxima por classe,
// pontes, viadutos, alças, túneis, faixas), alimentado pelo chão do LiDAR em vez do relevo Terrarium.
//
//  - traçado: OSM (tiles vetoriais OpenFreeMap, z14), como na engine;
//  - relevo: pontos classe 2 (solo) do LiDAR da Prefeitura, numa grade por tile z14 (furos sob prédios
//    preenchidos pelos vizinhos);
//  - saída: malhas no sistema local do visualizador (UTM 23S menos a origem; x = leste, y = altitude, z = -norte).
//
// Sem DOM: roda no worker (roads-worker.js) e no Node (teste).
import { Mesh, occupancy } from '../engine/mesh.js';
import { roadModel, buildRoads } from '../engine/roads.js';
import { toUTM, lngOf, latOf } from './utm.js';

export const MZ = 14;          // zoom dos tiles vetoriais e da grade de chão
const E = 4096;                // unidades do bloco (como na engine)
const EARTH = 40075016.686;
const DEG = Math.PI / 180;

// ---------------------------------------------------------------- grade de chão
/**
 * Grade de altitude do solo numa caixa UTM. pts: Float32Array [e, n, z, ...] relativos a origin ([E0, N0]).
 * Cada nó recebe a média dos pontos de solo a menos de meia célula; nós sem ponto (sob prédios, fora da cobertura)
 * são preenchidos por uma pirâmide (média dos níveis mais grossos) e alisados sem mexer nos nós medidos.
 */
export function groundGrid(box, cell, pts, origin) {
  const W = Math.ceil((box.e1 - box.e0) / cell) + 1, H = Math.ceil((box.n1 - box.n0) / cell) + 1;
  const sum = new Float64Array(W * H), cnt = new Uint32Array(W * H);
  for (let k = 0; k < pts.length; k += 3) {
    const i = Math.round((pts[k] + origin[0] - box.e0) / cell), j = Math.round((pts[k + 1] + origin[1] - box.n0) / cell);
    if (i < 0 || j < 0 || i >= W || j >= H) continue;
    sum[j * W + i] += pts[k + 2]; cnt[j * W + i]++;
  }
  const h = new Float32Array(W * H).fill(NaN);
  let measured = 0;
  for (let c = 0; c < h.length; c++) if (cnt[c]) { h[c] = sum[c] / cnt[c]; measured++; }
  if (!measured) return { ...box, cell, W, H, h, measured };

  // pirâmide: níveis 2× mais grossos com a média dos nós medidos; desce preenchendo os vazios
  const levels = [{ W, H, v: h }];
  while (levels[levels.length - 1].W > 2 || levels[levels.length - 1].H > 2) {
    const p = levels[levels.length - 1], w = Math.ceil(p.W / 2), hh = Math.ceil(p.H / 2);
    const v = new Float32Array(w * hh).fill(NaN);
    for (let j = 0; j < hh; j++) for (let i = 0; i < w; i++) {
      let s = 0, n = 0;
      for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
        const x = i * 2 + di, y = j * 2 + dj;
        if (x < p.W && y < p.H) { const q = p.v[y * p.W + x]; if (q === q) { s += q; n++; } }
      }
      if (n) v[j * w + i] = s / n;
    }
    levels.push({ W: w, H: hh, v });
  }
  // multigrade: o nível grosso já preenchido vira o chute (bilinear) dos vazios do fino, e a relaxação de Laplace
  // (só nos vazios) emenda sem degraus com o que foi medido. Em todos os níveis, então converge rápido.
  const top = levels[levels.length - 1];
  { let s = 0, n = 0; for (const q of top.v) if (q === q) { s += q; n++; } for (let k = 0; k < top.v.length; k++) if (top.v[k] !== top.v[k]) top.v[k] = s / n; }
  for (let L = levels.length - 2; L >= 0; L--) {
    const p = levels[L], c = levels[L + 1], free = new Uint8Array(p.W * p.H);
    for (let j = 0; j < p.H; j++) for (let i = 0; i < p.W; i++) {
      const k = j * p.W + i;
      if (p.v[k] === p.v[k]) continue;
      free[k] = 1;
      const u = Math.min(c.W - 1, Math.max(0, (i - 0.5) / 2)), v = Math.min(c.H - 1, Math.max(0, (j - 0.5) / 2));
      const i0 = Math.floor(u), j0 = Math.floor(v), i1 = Math.min(c.W - 1, i0 + 1), j1 = Math.min(c.H - 1, j0 + 1), fx = u - i0, fy = v - j0;
      p.v[k] = c.v[j0 * c.W + i0] * (1 - fx) * (1 - fy) + c.v[j0 * c.W + i1] * fx * (1 - fy) + c.v[j1 * c.W + i0] * (1 - fx) * fy + c.v[j1 * c.W + i1] * fx * fy;
    }
    relax(p.v, free, p.W, p.H, 8);
  }
  return { ...box, cell, W, H, h, measured };
}
function relax(v, free, W, H, iters) {
  for (let it = 0; it < iters; it++) {
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i;
      if (!free[k]) continue;
      let s = 0, n = 0;
      if (i > 0) { s += v[k - 1]; n++; } if (i < W - 1) { s += v[k + 1]; n++; }
      if (j > 0) { s += v[k - W]; n++; } if (j < H - 1) { s += v[k + W]; n++; }
      v[k] = s / n;
    }
  }
}

/** altura bilinear na grade (E, N absolutos); fora da caixa usa a borda */
export function sampleGrid(g, e, n) {
  let u = (e - g.e0) / g.cell, v = (n - g.n0) / g.cell;
  u = u < 0 ? 0 : u > g.W - 1 ? g.W - 1 : u; v = v < 0 ? 0 : v > g.H - 1 ? g.H - 1 : v;
  let i = Math.floor(u), j = Math.floor(v);
  if (i >= g.W - 1) i = g.W - 2; if (j >= g.H - 1) j = g.H - 2;
  const fx = u - i, fy = v - j, W = g.W, h = g.h;
  return h[j * W + i] * (1 - fx) * (1 - fy) + h[j * W + i + 1] * fx * (1 - fy) + h[(j + 1) * W + i] * (1 - fx) * fy + h[(j + 1) * W + i + 1] * fx * fy;
}

/** caixa UTM que cobre o tile z14 (tx, ty) com folga */
export function tileBox(tx, ty, pad = 40) {
  const n = 2 ** MZ;
  let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity;
  for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const [e, nn] = toUTM(lngOf((tx + a) / n), latOf((ty + b) / n));
    if (e < e0) e0 = e; if (e > e1) e1 = e; if (nn < n0) n0 = nn; if (nn > n1) n1 = nn;
  }
  return { e0: e0 - pad, n0: n0 - pad, e1: e1 + pad, n1: n1 + pad };
}

// ---------------------------------------------------------------- cores (como no worker da engine: lineares)
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const LIN = new Map();
const L = (hex) => {
  let v = LIN.get(hex);
  if (!v) { v = [1, 3, 5].map((o) => lin(parseInt(hex.slice(o, o + 2), 16) / 255)); LIN.set(hex, v); }
  return v;
};

// ---------------------------------------------------------------- bloco z16 de ruas
/**
 * env.mvt(z, x, y) -> Promise<layers>; env.heightMerc(mx, my) -> altitude do solo (m) no ponto Mercator [0,1].
 * Devolve { roads, struct } (arrays prontos para BufferGeometry) no sistema local, ou null se não há vias.
 */
export async function buildRoadChunk(z, x, y, origin, env, transfer = []) {
  const f = 2 ** (z - MZ), px = x >> (z - MZ), py = y >> (z - MZ), ox = x - px * f, oy = y - py * f, n = 2 ** MZ;
  // escala do bloco: metros reais na latitude do tile z14 (a mesma para todos os blocos do tile -> um modelo só)
  const S = (EARTH * Math.cos(latOf((py + 0.5) / n) * DEG)) / 2 ** z, m = S / E;
  const layers = await env.mvt(MZ, px, py);
  if (!layers.transportation) return null;
  const ext = layers.transportation.extent, mRaw = (S * f) / ext;
  const toChunk = (layerE) => (q) => [(q[0] / layerE * f - ox) * E, (q[1] / layerE * f - oy) * E];

  const getTiles = () => {
    const jobs = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      jobs.push((dx || dy ? env.mvt(MZ, px + dx, py + dy).catch(() => ({})) : Promise.resolve(layers)).then((l) => ({ dx, dy, layers: l })));
    }
    return Promise.all(jobs);
  };
  const model = await roadModel(`${MZ}/${px}/${py}/${Math.round(mRaw * 1e4)}`, getTiles, mRaw,
    async () => (u, v) => env.heightMerc((px + u / ext) / n, (py + v / ext) / n));

  const Z = 2 ** z;
  const gh = (xm, zm) => env.heightMerc((x + xm / S) / Z, (y + zm / S) / Z);
  const gn = (xm, zm) => {
    const e = 3;
    const nx = -(gh(xm + e, zm) - gh(xm - e, zm)) / (2 * e), nz = -(gh(xm, zm + e) - gh(xm, zm - e)) / (2 * e);
    const l = Math.hypot(nx, 1, nz);
    return [nx / l, 1 / l, nz / l];
  };
  const feats = (name) => {
    const ly = layers[name];
    if (!ly) return [];
    const t = toChunk(ly.extent);
    return ly.features.map((ft) => ({ type: ft.type, props: ft.props, geom: ft.geom.map((r) => r.map(t)) }));
  };
  const occT = occupancy([...feats('building'), ...feats('water')], E / 8);
  const rm = new Mesh(true), sm = new Mesh(true);
  const res = buildRoads(model, { toChunk, E, m, gh, gh0: gh, gn, L, occ: (xm, zm) => occT(xm / m, zm / m) }, rm, sm);

  // metros do bloco (Mercator local) -> UTM -> sistema local do visualizador
  const reproject = (mesh) => {
    const p = mesh.p;
    for (let k = 0; k < p.length; k += 3) {
      const [e, nn] = toUTM(lngOf((x + p[k] / S) / Z), latOf((y + p[k + 2] / S) / Z));
      p[k] = e - origin[0];
      p[k + 2] = -(nn - origin[1]);
    }
    return mesh.out(transfer);
  };
  return { roads: reproject(rm), struct: reproject(sm), breaks: model.breaks?.length || 0, blocks: res.blocks.length };
}
