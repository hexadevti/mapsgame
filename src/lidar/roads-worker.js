// Worker (módulo) das ruas 3D do visualizador LiDAR: guarda as grades de chão por tile z14 e monta os blocos
// z16 de ruas com o modelo da engine (roads-core.js).
import { decodeTile } from '../engine/tiles.js';
import { MZ, groundGrid, sampleGrid, buildRoadChunk } from './roads-core.js';
import { toUTM, lngOf, latOf } from './utm.js';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const LAYERS = new Set(['transportation', 'building', 'water']);
const CELL = 8; // m entre nós da grade de chão (os pontos do nível usado vêm a ~10 m)

let templateP = null;
const template = () => (templateP ??= fetch(TILEJSON).then((r) => r.json()).then((j) => j.tiles[0]).catch((e) => { templateP = null; throw e; }));
const mvtCache = new Map();
function mvt(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let p = mvtCache.get(key);
  if (p) return p;
  p = (async () => {
    const res = await fetch((await template()).replace('{z}', z).replace('{x}', x).replace('{y}', y));
    if (res.status === 404 || res.status === 204) return {};
    if (!res.ok) throw new Error(`tile HTTP ${res.status}`);
    return decodeTile(new Uint8Array(await res.arrayBuffer()), LAYERS);
  })();
  p.catch(() => mvtCache.delete(key));
  mvtCache.set(key, p);
  while (mvtCache.size > 40) mvtCache.delete(mvtCache.keys().next().value);
  return p;
}

const grids = new Map(); // "tx/ty" (z14) -> grade
function heightMerc(mx, my) {
  const n = 2 ** MZ, tx = Math.floor(mx * n), ty = Math.floor(my * n);
  let g = grids.get(`${tx}/${ty}`);
  if (!g || !g.measured) {
    // fora das grades pedidas (não deveria acontecer) ou sem cobertura LiDAR: vizinho mais próximo com dados
    let best = Infinity;
    for (const [k, c] of grids) {
      if (!c.measured) continue;
      const [a, b] = k.split('/').map(Number), d = Math.abs(a - tx) + Math.abs(b - ty);
      if (d < best) { best = d; g = c; }
    }
    if (!g || !g.measured) return 760;
  }
  const [e, nn] = toUTM(lngOf(mx), latOf(my));
  return sampleGrid(g, e, nn);
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'ground') {
    const g = groundGrid(msg.box, CELL, msg.pts, msg.origin);
    grids.set(msg.key, g);
    self.postMessage({ type: 'ground', key: msg.key, measured: g.measured, nodes: g.W * g.H });
    return;
  }
  if (msg.type === 'chunk') {
    try {
      const transfer = [];
      const out = await buildRoadChunk(msg.z, msg.x, msg.y, msg.origin, { mvt, heightMerc }, transfer);
      self.postMessage({ type: 'chunk', id: msg.id, ok: true, ...(out || {}) }, transfer);
    } catch (err) {
      self.postMessage({ type: 'chunk', id: msg.id, ok: false, error: String(err?.stack || err) });
    }
  }
};
