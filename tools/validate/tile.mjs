// Monta um tile z14 exatamente como o jogo: modelo das vias (roadModel) + as malhas dos 16 blocos z16
// (buildRoads), com o mesmo relevo, a mesma terraplenagem e a mesma área ocupada do worker. Devolve tudo em
// METROS DO TILE (x = leste, z = sul, origem no canto noroeste do tile; y = altitude).
import './env.mjs';
import { decodeTile } from '../../src/engine/tiles.js';
import { roadModel, buildRoads } from '../../src/engine/roads.js';
import { DEM_MAX, demSampler, heightGrid, groundSampler } from '../../src/engine/terrain.js';
import { Mesh, occupancy } from '../../src/engine/mesh.js';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
export const MZ = 14, CZ = 16, F = 2 ** (CZ - MZ), NGRID = 64, EARTH = 40075016.686;
const WANTED = new Set(['transportation', 'transportation_name', 'building', 'water', 'waterway', 'poi']);

let templateP = null;
const template = () => (templateP ??= fetch(TILEJSON).then((r) => r.json()).then((j) => j.tiles[0]));
const mvtCache = new Map();
export function mvt(x, y) {
  const n = 2 ** MZ, key = `${x}/${y}`;
  if (y < 0 || y >= n) return Promise.resolve({});
  x = ((x % n) + n) % n;
  let p = mvtCache.get(key);
  if (p) { mvtCache.delete(key); mvtCache.set(key, p); return p; }
  p = (async () => {
    const url = (await template()).replace('{z}', MZ).replace('{x}', x).replace('{y}', y);
    const res = await fetch(url);
    if (res.status === 404 || res.status === 204) return {};
    if (!res.ok) throw new Error(`tile HTTP ${res.status}`);
    return decodeTile(new Uint8Array(await res.arrayBuffer()), WANTED);
  })();
  mvtCache.set(key, p);
  while (mvtCache.size > 40) mvtCache.delete(mvtCache.keys().next().value);
  return p;
}

export const lngOf = (mx) => mx * 360 - 180;
export const latOf = (my) => Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180 / Math.PI;
export const mercX = (lng) => (lng + 180) / 360;
export const mercY = (lat) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2; };
/** lado do tile z14 em metros (na latitude do centro do próprio tile) */
export const tileSide = (ty) => EARTH * Math.cos(latOf((ty + 0.5) / 2 ** MZ) * Math.PI / 180) / 2 ** MZ;

// cores: o motor recebe L(hex); a malha gravadora reconhece a tinta (branco/amarelo) pela cor e não a guarda
const PAINT = new Set(['#eeebe2', '#e2b93b']);
const LIN = new Map();
const L = (h) => { let v = LIN.get(h); if (!v) { v = [0, 0, 0]; v.paint = PAINT.has(h); LIN.set(h, v); } return v; };
class Rec extends Mesh {
  constructor() { super(true); this.paint = []; }
  v(x, y, z, nx, ny, nz, col) { this.paint.push(col.paint ? 1 : 0); return super.v(x, y, z, nx, ny, nz, col); }
}

// o motor avisa as próprias correções no console: aqui elas entram no relatório (model.breaks / blocks)
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

/** Modelo das vias do tile (o mesmo roadModel do jogo, com os 8 vizinhos e o relevo do worker). */
export async function loadModel(tx, ty) {
  const layers = await mvt(tx, ty);
  const side = tileSide(ty), S = side / F;
  if (!layers.transportation) return { tx, ty, side, S, layers, model: null };
  const ext = layers.transportation.extent, mRaw = side / ext;
  const getTiles = () => {
    const jobs = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      jobs.push((dx || dy ? mvt(tx + dx, ty + dy).catch(() => ({})) : Promise.resolve(layers)).then((l) => ({ dx, dy, layers: l })));
    }
    return Promise.all(jobs);
  };
  const model = await quiet(() => roadModel(`${MZ}/${tx}/${ty}/${Math.round(mRaw * 1e4)}`, getTiles, mRaw, async () => {
    const dz = Math.min(MZ, DEM_MAX), s = (2 ** dz * 256) / 2 ** MZ, B = 1.1;
    const sample = await demSampler(dz, (tx - B) * s - 0.5, (ty - B) * s - 0.5, (tx + 1 + B) * s - 0.5, (ty + 1 + B) * s - 0.5);
    return (u, v) => sample((tx + u / ext) * s - 0.5, (ty + v / ext) * s - 0.5);
  }));
  return { tx, ty, side, S, ext, mRaw, layers, model };
}

/**
 * Malhas das vias de um bloco z16 (i, j em 0..3 dentro do tile), como o worker faz com a camada "Ruas realistas".
 * Devolve { rm, sm, gh, holes, blocks } com gh/holes em metros do TILE.
 */
export async function buildChunk(t, i, j) {
  const { tx, ty, S, ext, layers, model } = t, N = NGRID, d = S / N, E = 4096, m = S / E;
  const H = await heightGrid(CZ, tx * F + i, ty * F + j, N);
  if (model.grade) {
    const W = N + 1, pad = d * 1.5;
    for (let b = 0; b <= N; b++) for (let a = 0; a <= N; a++) H[b * W + a] = model.grade((a / N + i) / F * ext, (b / N + j) / F * ext, H[b * W + a], pad);
  }
  const gh = groundSampler(H, N, d);
  const gn = (xm, zm) => {
    const e = d * 0.5, nx = -(gh(xm + e, zm) - gh(xm - e, zm)) / (2 * e), nz = -(gh(xm, zm + e) - gh(xm, zm - e)) / (2 * e), l = Math.hypot(nx, 1, nz);
    return [nx / l, 1 / l, nz / l];
  };
  const toChunk = (layerE) => (q) => [(q[0] / layerE * F - i) * E, (q[1] / layerE * F - j) * E];
  const feats = (name) => {
    const ly = layers[name];
    if (!ly) return [];
    const c = toChunk(ly.extent);
    return ly.features.map((ft) => ({ type: ft.type, props: ft.props, geom: ft.geom.map((r) => r.map(c)) }));
  };
  const occT = occupancy([...feats('building'), ...feats('water')], E / 8);
  const rm = new Rec(), sm = new Rec();
  // "Leito dos rios" desligado (gh0 = gh): o rebaixamento usa canvas 2D, que o Node não tem
  const real = buildRoads(model, { toChunk, E, m, gh, gh0: gh, gn, L, net: true, curb: true, occ: (xm, zm) => occT(xm / m, zm / m) }, rm, sm);
  const ox = i * S, oz = j * S;
  return {
    rm, sm, ox, oz, net: real.net, curb: real.curb, // curb: vagas da faixa de estacionamento [x, y, z, rumo, nx, nz], metros do BLOCO
 // net: eixos das vias para o trânsito (life/net.js), em metros do BLOCO
    gh: (x, z) => gh(x - ox, z - oz),
    holes: real.holes.filter((h) => h.pts).map((h) => ({ hw: h.hw * m, pts: h.pts.map((q) => [q[0] * m + ox, q[1] * m + oz]) })),
    blocks: real.blocks.map((b) => ({ ...b, x: b.x + ox, z: b.z + oz })),
  };
}
