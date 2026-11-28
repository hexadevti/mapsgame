// Monta um bloco do mundo (tile z/x/y) fora da thread principal.
// Entrada: tiles vetoriais OpenFreeMap (esquema OpenMapTiles) + relevo Terrarium suavizado.
// Saída: arrays prontos para BufferGeometry (transferidos sem cópia) + a textura do chão já pintada.
//
// Coordenadas de saída: metros, relativos ao canto noroeste do bloco; x = leste, y = altura, z = sul.
//
// Nível de detalhe por zoom do bloco:
//   16 (~550 m): ruas em malha 3D com faixas, prédios completos (com sombra de contato), árvores
//   15 (~1,1 km): ruas pintadas no chão, todos os prédios (simples)
//   14 (~2,2 km): ruas pintadas, só prédios altos (o resto pintado no chão)
//   13/12: só relevo + chão pintado (uso do solo, água, vias principais, quadras)

import earcut from 'https://unpkg.com/earcut@3.0.1/src/earcut.js';
import { decodeTile, clipLine, polygons } from './tiles.js';
import { groundTile } from './ground.js';
import { roadModel, buildRoads } from './roads.js';
import { estimateHeights } from './heights.js';
import { overtureBuildings } from './overture.js';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const MVT_MAX = 14;
const DEM_MAX = 14;
const LAYERS = new Set(['transportation', 'building', 'water', 'waterway', 'landcover', 'landuse', 'park']);

const LOD = {
  16: { N: 64, tex: 1024, roads: 'mesh', bld: 'full', trees: true },
  15: { N: 32, tex: 512, roads: 'paint', bld: 'simple' },
  14: { N: 32, tex: 512, roads: 'paint', bld: 'tall', paintBld: true },
  13: { N: 32, tex: 512, roads: 'major', paintBld: true },
  12: { N: 24, tex: 256, roads: 'major' },
};

// ---------------------------------------------------------------- paleta (sRGB)
const COL = {
  base: '#d3d4bd',
  residential: '#dedad0', commercial: '#e3dbd3', industrial: '#dad6d8', institutional: '#e2dcc8',
  cemetery: '#c3d2b0', park: '#b3d297', grass: '#bfd8a2', wood: '#93ba7f', farmland: '#dfe0b4',
  wetland: '#bcd4b8', sand: '#efe3bd', rock: '#d0cec8', ice: '#f2f6f8', pitch: '#a7cd8c',
  water: '#93c0e3', sidewalk: '#e9e5dc', rail: '#a39e98', blockPaint: '#c9c3b6',
};
const ROAD = {
  motorway: { w: 11, rank: 6, col: '#8b8e93' },
  trunk: { w: 10.5, rank: 5, col: '#8b8e93' },
  primary: { w: 10, rank: 4, col: '#8f9297' },
  secondary: { w: 9, rank: 3, col: '#93969b' },
  tertiary: { w: 8, rank: 2, col: '#96999e' },
  minor: { w: 6.5, rank: 1, col: '#9b9ea3' },
  busway: { w: 6.5, rank: 1, col: '#9b9ea3' },
  service: { w: 4, rank: 0, col: '#a2a4a8' },
  track: { w: 3, rank: 0, col: '#c4b597' },
  pedestrian: { w: 5, rank: 0, col: '#d8d1c3' },
};
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const WALLS = ['#f1ece3', '#e8e1d2', '#ddd5c5', '#efe5d6', '#d9d8d4', '#e5d2be', '#cfc6b7', '#eee8de', '#e2dccf', '#d6cbb9'];
const TOWERS = ['#cfd5dc', '#c0c9d3', '#d9dde2', '#b9c3cd', '#c9ccce', '#dcd8d0'];
const ROOF_FLAT = ['#c9c6bf', '#bdbab3', '#d2cfc8', '#b8b6b1'];
const ROOF_TILE = ['#c07a5b', '#b56f58', '#c98865', '#a8674f'];

const hexRgb = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linRgb = (h) => hexRgb(h).map(lin); // cores de vértice do three são lineares
const LIN = new Map();
const L = (h) => { let v = LIN.get(h); if (!v) { v = linRgb(h); LIN.set(h, v); } return v; };

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash2 = (x, y) => { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; };

// ---------------------------------------------------------------- dados
let templateP = null;
function template() {
  templateP ??= fetch(TILEJSON).then((r) => r.json()).then((j) => j.tiles[0]).catch((e) => { templateP = null; throw e; });
  return templateP;
}

const mvtCache = new Map();
function mvt(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let p = mvtCache.get(key);
  if (p) { mvtCache.delete(key); mvtCache.set(key, p); return p; }
  p = (async () => {
    const url = (await template()).replace('{z}', z).replace('{x}', x).replace('{y}', y);
    const res = await fetch(url);
    if (res.status === 404 || res.status === 204) return {};
    if (!res.ok) throw new Error(`tile HTTP ${res.status}`);
    return decodeTile(new Uint8Array(await res.arrayBuffer()), LAYERS);
  })();
  p.catch(() => mvtCache.delete(key));
  mvtCache.set(key, p);
  while (mvtCache.size > 24) mvtCache.delete(mvtCache.keys().next().value);
  return p;
}

// altura estimada dos prédios sem dado (camada "Altura estimada"): uma vez por tile vetorial, igual em todos
// os blocos e níveis de detalhe que usam o tile
const estCache = new WeakMap();
function estFor(layer, m, seed) {
  if (!layer) return null;
  let e = estCache.get(layer);
  if (e === undefined) { e = estimateHeights(layer, m, seed); estCache.set(layer, e); }
  return e;
}

// relevo: amostra bilinear em pixels globais do zoom dz (centros de pixel em i + 0,5)
async function demSampler(dz, gx0, gy0, gx1, gy1) {
  const n = 2 ** dz, tiles = new Map();
  const ty0 = Math.max(0, Math.floor(gy0) >> 8), ty1 = Math.min(n - 1, (Math.floor(gy1) + 1) >> 8);
  const tx0 = Math.floor(gx0) >> 8, tx1 = (Math.floor(gx1) + 1) >> 8;
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const wx = ((tx % n) + n) % n;
      jobs.push(groundTile(dz, wx, ty).catch(() => null).then((t) => tiles.set(`${tx}/${ty}`, t)));
    }
  }
  await Promise.all(jobs);
  const maxG = n * 256 - 1;
  const px = (gx, gy) => {
    gy = gy < 0 ? 0 : gy > maxG ? maxG : gy;
    const t = tiles.get(`${gx >> 8}/${gy >> 8}`);
    return t ? t[(gy & 255) * 256 + (gx & 255)] : 0;
  };
  return (gx, gy) => {
    const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy;
    const h = px(ix, iy) * (1 - fx) * (1 - fy) + px(ix + 1, iy) * fx * (1 - fy) + px(ix, iy + 1) * (1 - fx) * fy + px(ix + 1, iy + 1) * fx * fy;
    return h > 0 ? h : 0; // mar: o Terrarium traz o fundo do oceano
  };
}

async function heightGrid(z, x, y, N) {
  const dz = Math.min(z, DEM_MAX);
  const s = (2 ** dz * 256) / 2 ** z; // pixels do relevo por unidade de tile
  const sample = await demSampler(dz, x * s - 0.5, y * s - 0.5, (x + 1) * s - 0.5, (y + 1) * s - 0.5);
  const H = new Float32Array((N + 1) * (N + 1));
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) H[j * (N + 1) + i] = sample((x + i / N) * s - 0.5, (y + j / N) * s - 0.5);
  }
  return H;
}

// leito dos rios (camada "Leito dos rios"): o relevo afunda sob a água, com margem em rampa de ~1 célula.
// A máscara é desenhada numa grade alinhada ao mundo (pixel = 1/4 de célula), então blocos vizinhos calculam
// o mesmo valor nos vértices da emenda. Mar fica como está.
const BED = { river: 5, canal: 4, stream: 1.2 }, BED_AREA = { river: 5, canal: 4 }; // lagos, represas e lagoas: 2,5 m
function carveRivers(H, N, E, m, feats) {
  const K = 4, P = 2 * K, R = N * K + 2 * P, sc = (N * K) / E;
  let cv = null, ctx = null;
  const begin = () => {
    cv = new OffscreenCanvas(R, R); ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(sc, 0, 0, sc, P, P); ctx.globalCompositeOperation = 'lighten';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  };
  const tone = (d) => { const v = Math.round(d * 40); return `rgb(${v},${v},${v})`; };
  for (const ft of feats('water')) {
    if (ft.type !== 3 || ft.props.brunnel === 'tunnel' || ft.props.class === 'ocean') continue;
    if (!cv) begin();
    ctx.fillStyle = tone(BED_AREA[ft.props.class] ?? 2.5); ctx.beginPath();
    for (const r of ft.geom) { ctx.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]); ctx.closePath(); }
    ctx.fill('evenodd');
  }
  const WWW = { river: 14, canal: 9, stream: 3 };
  for (const ft of feats('waterway')) {
    const d = BED[ft.props.class];
    if (ft.type !== 2 || !d || ft.props.brunnel === 'tunnel') continue;
    if (!cv) begin();
    ctx.strokeStyle = tone(d); ctx.lineWidth = WWW[ft.props.class] / m; ctx.beginPath();
    for (const r of ft.geom) { ctx.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]); }
    ctx.stroke();
  }
  if (!cv) return;
  // janela de média com tamanho fixo em metros (~6 m): mesma profundidade em todos os níveis de detalhe
  const pxM = (E * m) / (N * K), rw = Math.min(P, Math.max(0, Math.round(6 / pxM)));
  const img = ctx.getImageData(0, 0, R, R).data, W = N + 1;
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const cx = P + i * K, cy = P + j * K;
      let s = 0, c = 0;
      for (let y = cy - rw; y <= cy + rw; y++) for (let x = cx - rw; x <= cx + rw; x++) { s += img[(y * R + x) * 4]; c++; }
      const d = s / c / 40;
      if (d > 0.02) H[j * W + i] -= d;
    }
  }
}

// ---------------------------------------------------------------- malhas
class Mesh {
  constructor(withColor = true, withUv = false) { this.p = []; this.n = []; this.c = withColor ? [] : null; this.uv = withUv ? [] : null; this.i = []; }
  v(x, y, z, nx, ny, nz, col) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz);
    if (this.c) this.c.push(col[0], col[1], col[2]);
    return this.p.length / 3 - 1;
  }
  // triângulo com a frente para o lado de (nx, ny, nz)
  tri(a, b, c, nx, ny, nz) {
    const p = this.p;
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az;
    const vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * nx + cy * ny + cz * nz >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
  }
  get empty() { return this.i.length === 0; }
  out(transfer) {
    if (this.empty) return null;
    const o = { pos: new Float32Array(this.p), nrm: new Float32Array(this.n), idx: new Uint32Array(this.i) };
    if (this.c) o.col = new Float32Array(this.c);
    if (this.uv) o.uv = new Float32Array(this.uv);
    for (const k of Object.keys(o)) transfer.push(o[k].buffer);
    return o;
  }
}

// ---------------------------------------------------------------- montagem de um bloco
async function buildChunk({ z, x, y, S, opts }) {
  const lod = LOD[Math.min(16, Math.max(12, z))];
  const N = lod.N, d = S / N;
  const mz = Math.min(z, MVT_MAX), f = 2 ** (z - mz);
  const px = x >> (z - mz), py = y >> (z - mz);
  // camada "Prédios Overture": troca só a camada de prédios; se o Overture falhar, ficam os do tile
  const ovP = opts?.overture && lod.bld ? overtureBuildings(mz, px, py).catch(() => null) : null;
  const [H, base, ov] = await Promise.all([heightGrid(z, x, y, N), mvt(mz, px, py).catch(() => ({})), ovP]);
  const layers = ov ? { ...base, building: ov } : base;
  const E = 4096;
  // unidades do tile vetorial -> unidades do bloco [0, E]
  const ox = (x - px * f), oy = (y - py * f);
  const toChunk = (layerE) => (q) => [(q[0] / layerE * f - ox) * E, (q[1] / layerE * f - oy) * E];
  const m = S / E; // metros por unidade do bloco

  // altura no chão (mesma triangulação da malha do chão), u/v em metros do bloco
  const ghOf = (H) => (xm, zm) => {
    let u = xm / d, v = zm / d;
    u = u < 0 ? 0 : u > N ? N : u; v = v < 0 ? 0 : v > N ? N : v;
    let i = Math.floor(u), j = Math.floor(v);
    if (i >= N) i = N - 1; if (j >= N) j = N - 1;
    const fx = u - i, fy = v - j, W = N + 1;
    const h00 = H[j * W + i], h10 = H[j * W + i + 1], h01 = H[(j + 1) * W + i], h11 = H[(j + 1) * W + i + 1];
    return fx + fy <= 1 ? h00 + fx * (h10 - h00) + fy * (h01 - h00) : h11 + (1 - fx) * (h01 - h11) + (1 - fy) * (h10 - h11);
  };
  const gh = ghOf(H);
  const gn = (xm, zm) => {
    const e = d * 0.5;
    const nx = -(gh(xm + e, zm) - gh(xm - e, zm)) / (2 * e), nz = -(gh(xm, zm + e) - gh(xm, zm - e)) / (2 * e);
    const l = Math.hypot(nx, 1, nz);
    return [nx / l, 1 / l, nz / l];
  };

  const transfer = [];
  const result = { N, S };

  // ---- feições (todas convertidas para unidades do bloco)
  const feats = (name) => {
    const ly = layers[name];
    if (!ly) return [];
    const t = toChunk(ly.extent);
    return ly.features.map((ft) => ({ type: ft.type, props: ft.props, geom: ft.geom.map((r) => r.map(t)) }));
  };
  // ---- ruas realistas (camada): perfil por tile vetorial. Vem antes de tudo que mede o chão: a via larga
  // terraplena o relevo (plataforma plana; o relevo oscilando embaixo dela é erro do relevo)
  let model = null;
  if (opts?.realRoads && lod.roads === 'mesh' && layers.transportation) {
    const ext = layers.transportation.extent, mRaw = (S * f) / ext;
    const getTiles = () => {
      const n = 2 ** mz, jobs = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ty = py + dy;
        if (ty < 0 || ty >= n) continue;
        jobs.push((dx || dy ? mvt(mz, (((px + dx) % n) + n) % n, ty).catch(() => ({})) : Promise.resolve(layers)).then((l) => ({ dx, dy, layers: l })));
      }
      return Promise.all(jobs);
    };
    model = await roadModel(`${mz}/${px}/${py}/${Math.round(mRaw * 1e4)}`, getTiles, mRaw, async () => {
      const dz = Math.min(mz, DEM_MAX), s = (2 ** dz * 256) / 2 ** mz, B = 1.1;
      const sample = await demSampler(dz, (px - B) * s - 0.5, (py - B) * s - 0.5, (px + 1 + B) * s - 0.5, (py + 1 + B) * s - 0.5);
      return (u, v) => sample((px + u / ext) * s - 0.5, (py + v / ext) * s - 0.5);
    });
    if (model.grade) {
      // folga de 1,5 célula: todo vértice de célula tocada pela pista fica na cota da plataforma
      const W = N + 1, pad = d * 1.5;
      for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
        H[j * W + i] = model.grade((i / N + ox) / f * ext, (j / N + oy) / f * ext, H[j * W + i], pad);
      }
    }
  }
  // relevo antes do leito dos rios: as vias medem o rebaixamento real (e não confundem morro/vale com leito)
  let gh0 = gh;
  if (opts?.riverBeds) { gh0 = ghOf(H.slice()); carveRivers(H, N, E, m, feats); }
  const trans = feats('transportation'), bldF = feats('building');
  const roadsList = [];
  for (const ft of trans) {
    if (ft.type !== 2) continue;
    const p = ft.props;
    if (p.brunnel === 'tunnel') continue;
    let key = p.class;
    if (key === 'path') key = p.subclass === 'pedestrian' ? 'pedestrian' : null;
    if (key === 'rail' || key === 'transit') { roadsList.push({ rail: true, geom: ft.geom, p }); continue; }
    const st = key && ROAD[key];
    if (!st) continue;
    const w = st.w * (p.ramp ? 0.65 : 1);
    roadsList.push({ key, st, w, geom: ft.geom, p });
  }

  // ---- ruas realistas (camada): perfil por tile vetorial + malhas deste bloco
  let real = null, rmReal = null, smReal = null;
  if (model) {
    rmReal = new Mesh(true); smReal = new Mesh(true);
    real = buildRoads(model, { toChunk, E, m, gh, gh0, gn, L }, rmReal, smReal);
  }

  // ---- textura do chão
  const T = lod.tex;
  const cv = new OffscreenCanvas(T, T);
  const ctx = cv.getContext('2d');
  const sc = T / E; // px por unidade do bloco
  ctx.setTransform(sc, 0, 0, sc, 0, 0);
  const minW = 1 / sc;
  const wU = (meters) => Math.max(minW, meters / m);
  ctx.fillStyle = COL.base; ctx.fillRect(0, 0, E, E);
  const path = (geom) => {
    ctx.beginPath();
    for (const r of geom) { ctx.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]); }
  };
  const fillLayer = (name, pick) => {
    for (const ft of feats(name)) {
      if (ft.type !== 3) continue;
      const c = pick(ft.props);
      if (!c) continue;
      ctx.fillStyle = c; path(ft.geom); ctx.fill();
    }
  };
  const LU = {
    residential: COL.residential, suburb: COL.residential, quarter: COL.residential, neighbourhood: COL.residential,
    commercial: COL.commercial, retail: COL.commercial, industrial: COL.industrial, railway: COL.industrial, garages: COL.industrial,
    school: COL.institutional, university: COL.institutional, college: COL.institutional, kindergarten: COL.institutional,
    hospital: COL.institutional, library: COL.institutional, military: COL.institutional, bus_station: COL.industrial,
    cemetery: COL.cemetery, stadium: COL.institutional, theme_park: COL.park, zoo: COL.park,
  };
  fillLayer('landuse', (p) => LU[p.class]);
  const LC = { wood: COL.wood, grass: COL.grass, farmland: COL.farmland, wetland: COL.wetland, sand: COL.sand, rock: COL.rock, ice: COL.ice };
  fillLayer('landcover', (p) => (p.class === 'grass' && (p.subclass === 'park' || p.subclass === 'garden') ? COL.park : LC[p.class]));
  fillLayer('park', () => COL.park);
  fillLayer('landuse', (p) => (p.class === 'pitch' || p.class === 'playground' || p.class === 'track' ? COL.pitch : null));
  fillLayer('water', (p) => (p.brunnel === 'tunnel' ? null : COL.water));
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const WW = { river: 14, canal: 9, stream: 2.5, drain: 1.5, ditch: 1.2 };
  for (const ft of feats('waterway')) {
    const w = WW[ft.props.class];
    if (ft.type !== 2 || !w || ft.props.brunnel === 'tunnel') continue;
    ctx.strokeStyle = COL.water; ctx.lineWidth = wU(w); path(ft.geom); ctx.stroke();
  }
  // quadras (prédios pintados no chão) onde não haverá prédio 3D
  if (lod.paintBld) {
    ctx.fillStyle = COL.blockPaint;
    ctx.beginPath();
    for (const ft of bldF) {
      if (ft.type !== 3 || ft.props.hide_3d) continue;
      for (const r of ft.geom) { ctx.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]); }
    }
    ctx.fill();
  }
  // vias
  const sorted = roadsList.filter((r) => !r.rail).sort((a, b) => a.st.rank - b.st.rank);
  const flatBridges = !!opts?.riverBeds && lod.roads !== 'mesh';
  if (lod.roads === 'mesh') {
    // só a calçada/acostamento: o asfalto é malha 3D
    if (real) {
      // só onde a via está no nível do chão (nada pintado embaixo de viaduto)
      ctx.strokeStyle = COL.sidewalk;
      for (const r of real.paint) { ctx.lineWidth = wU(r.w + 4.5); path([r.pts]); ctx.stroke(); }
    } else for (const r of sorted) {
      if (r.key === 'track' || r.key === 'pedestrian' || r.key === 'service') continue;
      ctx.strokeStyle = COL.sidewalk; ctx.lineWidth = wU(r.w + 4.5); path(r.geom); ctx.stroke();
    }
  } else {
    const major = lod.roads === 'major';
    for (const r of sorted) {
      if (major && !MAJOR.has(r.key)) continue;
      if (flatBridges && r.p.brunnel === 'bridge') continue;
      if (!major && r.key !== 'track' && r.key !== 'pedestrian') { ctx.strokeStyle = COL.sidewalk; ctx.lineWidth = wU(r.w + 4.5); path(r.geom); ctx.stroke(); }
    }
    for (const r of sorted) {
      if (major && !MAJOR.has(r.key)) continue;
      if (flatBridges && r.p.brunnel === 'bridge') continue; // vira faixa reta (abaixo), não afunda no leito
      ctx.strokeStyle = r.st.col; ctx.lineWidth = wU(r.w); path(r.geom); ctx.stroke();
    }
  }
  if (!real) for (const r of roadsList) {
    if (!r.rail || r.p.brunnel === 'tunnel' || (r.p.service && lod.roads !== 'mesh')) continue;
    if (flatBridges && r.p.brunnel === 'bridge') continue;
    ctx.strokeStyle = COL.rail; ctx.lineWidth = wU(3); path(r.geom); ctx.stroke();
  }

  // ---- prédios
  const blds = [];
  if (lod.bld) {
    const est = opts?.estHeights ? estFor(layers.building, (S * f) / (layers.building?.extent || E), px * 31 + py) : null;
    for (let fi = 0; fi < bldF.length; fi++) {
      const ft = bldF[fi];
      if (ft.type !== 3 || ft.props.hide_3d) continue;
      const h0 = Number(ft.props.render_height) || 0, mh = Number(ft.props.render_min_height) || 0;
      if (h0 <= mh) continue;
      const eh = est?.[fi]; // só nas feições sem dado de altura; mesma ordem de polígonos (a conversão não inverte anéis)
      if (!eh && lod.bld === 'tall' && h0 < 18) continue;
      const polys = polygons(ft.geom);
      for (let pi = 0; pi < polys.length; pi++) {
        const poly = polys[pi], h = eh?.[pi] || h0;
        if (lod.bld === 'tall' && h < 18) continue;
        const o = poly.outer;
        let cx = 0, cy = 0;
        for (let i = 1; i < o.length; i++) { cx += o[i][0]; cy += o[i][1]; }
        cx /= o.length - 1; cy /= o.length - 1;
        if (cx < 0 || cy < 0 || cx >= E || cy >= E) continue; // cada prédio fica no bloco do seu centro
        blds.push({ poly, h, mh, colour: ft.props.colour, cx, cy });
      }
    }
  }
  // sombra de contato dos prédios no chão (oclusão "assada")
  if (lod.bld === 'full' && blds.length) {
    ctx.save();
    ctx.filter = `blur(${Math.max(1, Math.round(2.2 * T / S))}px)`;
    ctx.fillStyle = 'rgba(70,66,56,0.42)';
    ctx.beginPath();
    for (const b of blds) {
      if (b.mh > 0) continue;
      for (const r of [b.poly.outer]) { ctx.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]); }
    }
    ctx.fill();
    ctx.restore();
  }

  // ---- malha do chão (grade + saia nas bordas para esconder emendas entre níveis)
  {
    const W = N + 1, skirt = 6 + S * 0.01;
    const g = new Mesh(false, true);
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const xm = i * d, zm = j * d, h = H[j * W + i];
        const hl = H[j * W + Math.max(0, i - 1)], hr = H[j * W + Math.min(N, i + 1)];
        const hu = H[Math.max(0, j - 1) * W + i], hd = H[Math.min(N, j + 1) * W + i];
        const sx = (i > 0 && i < N) ? 2 * d : d, sz = (j > 0 && j < N) ? 2 * d : d;
        let nx = -(hr - hl) / sx, nz = -(hd - hu) / sz; const l = Math.hypot(nx, 1, nz);
        g.p.push(xm, h, zm); g.n.push(nx / l, 1 / l, nz / l); g.uv.push(i / N, j / N);
      }
    }
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = j * W + i, b = (j + 1) * W + i, c = a + 1, e = b + 1;
        g.i.push(a, b, c, c, b, e);
      }
    }
    const edge = [];
    for (let i = 0; i <= N; i++) edge.push([i, 0]);
    for (let j = 1; j <= N; j++) edge.push([N, j]);
    for (let i = N - 1; i >= 0; i--) edge.push([i, N]);
    for (let j = N - 1; j >= 1; j--) edge.push([0, j]);
    const base = g.p.length / 3;
    for (const [i, j] of edge) {
      const k = j * W + i;
      g.p.push(i * d, H[k] - skirt, j * d); g.n.push(g.n[k * 3], g.n[k * 3 + 1], g.n[k * 3 + 2]); g.uv.push(i / N, j / N);
    }
    for (let e = 0; e < edge.length; e++) {
      const e2 = (e + 1) % edge.length;
      const a = edge[e][1] * W + edge[e][0], b = edge[e2][1] * W + edge[e2][0];
      g.i.push(a, base + e, b, b, base + e, base + e2);
    }
    result.ground = g.out(transfer);
  }

  // ---- ruas em 3D (asfalto, pontes, faixas)
  if (lod.roads === 'mesh') {
    const rm = rmReal ?? new Mesh(true);
    const MARK = L('#f2efe6');
    const streets = []; // eixos onde o pedestre pode aparecer: x0,z0,x1,z1,meia-largura
    // áreas vetoriais (bordas nítidas de perto): cada triângulo é recortado pelos triângulos da grade do chão,
    // então cada pedaço fica exatamente no plano do relevo. A textura continua com a versão pintada por baixo.
    const drape = (geom, yOff, hex) => {
      const col = L(hex);
      for (const poly of polygons(geom)) {
        const rings = [poly.outer, ...poly.holes].map((r) => r.map((q) => [q[0] * m, q[1] * m]));
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (const q of rings[0]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1]; }
        if (x1 <= 0 || z1 <= 0 || x0 >= S || z0 >= S) continue;
        const flat = [], holes = [];
        for (let ri = 0; ri < rings.length; ri++) {
          if (ri > 0) holes.push(flat.length / 2);
          for (let k = 0; k < rings[ri].length - 1; k++) flat.push(rings[ri][k][0], rings[ri][k][1]);
        }
        const tris = earcut(flat, holes.length ? holes : null);
        for (let t = 0; t < tris.length; t += 3) {
          const A = [flat[tris[t] * 2], flat[tris[t] * 2 + 1]], B = [flat[tris[t + 1] * 2], flat[tris[t + 1] * 2 + 1]], C = [flat[tris[t + 2] * 2], flat[tris[t + 2] * 2 + 1]];
          const i0 = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0]) / d)), i1 = Math.min(N - 1, Math.floor(Math.max(A[0], B[0], C[0]) / d));
          const j0 = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1]) / d)), j1 = Math.min(N - 1, Math.floor(Math.max(A[1], B[1], C[1]) / d));
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
            const cx = i * d, cz = j * d;
            // as duas metades da célula, separadas pela diagonal u+v=1 (a mesma do chão)
            for (const lower of [true, false]) {
              let P = [A, B, C];
              P = clipHalf(P, 1, 0, -cx); P = clipHalf(P, 0, 1, -cz);
              P = clipHalf(P, -1, 0, cx + d); P = clipHalf(P, 0, -1, cz + d);
              P = lower ? clipHalf(P, -1, -1, cx + cz + d) : clipHalf(P, 1, 1, -(cx + cz + d));
              if (P.length < 3) continue;
              const mx = P.reduce((a, q) => a + q[0], 0) / P.length, mz = P.reduce((a, q) => a + q[1], 0) / P.length;
              const nr = gn(mx, mz), base = rm.p.length / 3;
              for (const q of P) rm.v(q[0], gh(q[0], q[1]) + yOff, q[1], nr[0], nr[1], nr[2], col);
              for (let k = 1; k < P.length - 1; k++) rm.tri(base, base + k, base + k + 1, 0, 1, 0);
            }
          }
        }
      }
    };
    for (const ft of feats('landcover')) {
      if (ft.type !== 3) continue;
      const p = ft.props;
      if (p.class === 'wood') drape(ft.geom, 0.02, COL.wood);
      else if (p.class === 'grass') drape(ft.geom, 0.025, p.subclass === 'park' || p.subclass === 'garden' ? COL.park : COL.grass);
    }
    for (const ft of feats('park')) if (ft.type === 3) drape(ft.geom, 0.03, COL.park);
    for (const ft of feats('landuse')) if (ft.type === 3 && (ft.props.class === 'pitch' || ft.props.class === 'playground' || ft.props.class === 'track')) drape(ft.geom, 0.035, COL.pitch);
    for (const ft of feats('water')) if (ft.type === 3 && ft.props.brunnel !== 'tunnel') drape(ft.geom, 0.045, COL.water);
    const onEdge = (q) => q[0] <= 0.01 || q[1] <= 0.01 || q[0] >= E - 0.01 || q[1] >= E - 0.01;
    if (real) for (const v of real.streets) streets.push(v);
    else for (const r of sorted) {
      const col = L(r.st.col), yOff = 0.22 + r.st.rank * 0.035, half = r.w / 2;
      const bridge = r.p.brunnel === 'bridge';
      const marks = r.st.rank >= 2 && r.st.rank <= 5 && !r.p.ramp && r.p.oneway !== 1 && r.p.oneway !== -1 && r.w >= 7;
      for (const src of r.geom) {
        for (const piece of clipLine(src, E)) {
          // metros + pontos a cada <= 8 m para acompanhar o relevo
          const P = [];
          for (let k = 0; k < piece.length; k++) {
            const q = [piece[k][0] * m, piece[k][1] * m];
            if (k > 0) {
              const pr = P[P.length - 1], len = Math.hypot(q[0] - pr[0], q[1] - pr[1]);
              if (len < 0.05) continue;
              const nseg = Math.ceil(len / 8);
              for (let s = 1; s < nseg; s++) P.push([pr[0] + (q[0] - pr[0]) * s / nseg, pr[1] + (q[1] - pr[1]) * s / nseg]);
            }
            P.push(q);
          }
          if (P.length < 2) continue;
          const n = P.length;
          if (!r.p.brunnel && r.w < 10.5) for (let k = 0; k < n - 1; k++) streets.push(P[k][0], P[k][1], P[k + 1][0], P[k + 1][1], half);
          let hs;
          if (bridge) {
            // ponta cortada na borda do bloco cai no leito: usa a altura da outra cabeceira
          const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-3 && Math.abs(p[1] - q[1]) < 1e-3;
          const in0 = same(piece[0], src[0]) || same(piece[0], src[src.length - 1]);
          const in1 = same(piece[piece.length - 1], src[0]) || same(piece[piece.length - 1], src[src.length - 1]);
          let h0 = gh(P[0][0], P[0][1]), h1 = gh(P[n - 1][0], P[n - 1][1]);
          if (!in0 && in1) h0 = h1; else if (in0 && !in1) h1 = h0; else if (!in0 && !in1) h0 = h1 = Math.max(h0, h1);
            let tot = 0; const acc = [0];
            for (let k = 1; k < n; k++) { tot += Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]); acc.push(tot); }
            hs = P.map((q, k) => Math.max(h0 + (h1 - h0) * (acc[k] / (tot || 1)), gh(q[0], q[1])) + yOff);
          } else hs = P.map((q) => gh(q[0], q[1]) + yOff);
          const first = rm.p.length / 3;
          for (let k = 0; k < n; k++) {
            const a = P[Math.max(0, k - 1)], b = P[k], c = P[Math.min(n - 1, k + 1)];
            let d1x = b[0] - a[0], d1z = b[1] - a[1], d2x = c[0] - b[0], d2z = c[1] - b[1];
            const l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
            d1x /= l1; d1z /= l1; d2x /= l2; d2z /= l2;
            if (k === 0) { d1x = d2x; d1z = d2z; } if (k === n - 1) { d2x = d1x; d2z = d1z; }
            let tx = d1x + d2x, tz = d1z + d2z; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
            const nx = -tz, nz = tx; // normal no plano
            const miter = Math.min(2.5, 1 / Math.max(0.35, nx * -d1z + nz * d1x));
            const o = half * miter, nrm = gn(b[0], b[1]);
            rm.v(b[0] + nx * o, hs[k], b[1] + nz * o, nrm[0], nrm[1], nrm[2], col);
            rm.v(b[0] - nx * o, hs[k], b[1] - nz * o, nrm[0], nrm[1], nrm[2], col);
          }
          for (let k = 0; k < n - 1; k++) {
            const a = first + k * 2;
            rm.tri(a, a + 1, a + 2, 0, 1, 0); rm.tri(a + 2, a + 1, a + 3, 0, 1, 0);
          }
          // pontas arredondadas (cobrem os encontros de ruas)
          for (const k of [0, n - 1]) {
            if (onEdge([P[k][0] / m, P[k][1] / m])) continue;
            const c0 = rm.v(P[k][0], hs[k] - 0.004, P[k][1], 0, 1, 0, col);
            const seg = 10;
            for (let s = 0; s <= seg; s++) {
              const ang = (s / seg) * Math.PI * 2;
              rm.v(P[k][0] + Math.cos(ang) * half, hs[k] - 0.004, P[k][1] + Math.sin(ang) * half, 0, 1, 0, col);
              if (s > 0) rm.tri(c0, c0 + s, c0 + s + 1, 0, 1, 0);
            }
          }
          // faixa central tracejada
          if (marks) {
            let dist = 0;
            for (let k = 0; k < n - 1; k++) {
              const a = P[k], b = P[k + 1];
              const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
              const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len, wx = -uz * 0.09, wz = ux * 0.09;
              let t = 0;
              while (t < len) {
                const ph = (dist + t) % 8; // 3 m pintado, 5 m vazio
                if (ph < 3) {
                  const t1 = Math.min(len, t + (3 - ph));
                  const ya = hs[k] + (hs[k + 1] - hs[k]) * (t / len) + 0.04, yb = hs[k] + (hs[k + 1] - hs[k]) * (t1 / len) + 0.04;
                  const ax = a[0] + ux * t, az = a[1] + uz * t, bx = a[0] + ux * t1, bz = a[1] + uz * t1;
                  const i0 = rm.v(ax + wx, ya, az + wz, 0, 1, 0, MARK);
                  rm.v(ax - wx, ya, az - wz, 0, 1, 0, MARK);
                  rm.v(bx + wx, yb, bz + wz, 0, 1, 0, MARK);
                  rm.v(bx - wx, yb, bz - wz, 0, 1, 0, MARK);
                  rm.tri(i0, i0 + 1, i0 + 2, 0, 1, 0); rm.tri(i0 + 2, i0 + 1, i0 + 3, 0, 1, 0);
                  t = t1;
                } else t += 8 - ph;
              }
              dist += len;
            }
          }
        }
      }
    }
    result.roads = rm.out(transfer);
    if (smReal) result.struct = smReal.out(transfer);
    if (streets.length) { result.streets = new Float32Array(streets); transfer.push(result.streets.buffer); }
  } else if (flatBridges) {
    // pontes dos blocos distantes: faixa reta entre as cabeceiras (por cima do leito rebaixado)
    const bm = new Mesh(true), major = lod.roads === 'major';
    for (const r of roadsList) {
      if (r.p.brunnel !== 'bridge' || (major && !r.rail && !MAJOR.has(r.key)) || (r.rail && r.p.service)) continue;
      const col = L(r.rail ? COL.rail : r.st.col), half = (r.rail ? 3 : r.w) / 2 + minW * m * 0.25, yOff = 0.3;
      for (const src of r.geom) {
        for (const piece of clipLine(src, E)) {
          const P = piece.map((q) => [q[0] * m, q[1] * m]), n = P.length;
          if (n < 2) continue;
          // cabeceiras: relevo nas pontas reais da ponte (no corte do bloco, o relevo original ali)
          const h0 = gh(P[0][0], P[0][1]), h1 = gh(P[n - 1][0], P[n - 1][1]);
          let tot = 0; const acc = [0];
          for (let k = 1; k < n; k++) { tot += Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]); acc.push(tot); }
          const first = bm.p.length / 3;
          for (let k = 0; k < n; k++) {
            const a = P[Math.max(0, k - 1)], c = P[Math.min(n - 1, k + 1)];
            let tx = c[0] - a[0], tz = c[1] - a[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
            const h = Math.max(h0 + (h1 - h0) * (acc[k] / (tot || 1)), gh(P[k][0], P[k][1])) + yOff;
            bm.v(P[k][0] - tz * half, h, P[k][1] + tx * half, 0, 1, 0, col);
            bm.v(P[k][0] + tz * half, h, P[k][1] - tx * half, 0, 1, 0, col);
          }
          for (let k = 0; k < n - 1; k++) { const a = first + k * 2; bm.tri(a, a + 1, a + 2, 0, 1, 0); bm.tri(a + 2, a + 1, a + 3, 0, 1, 0); }
        }
      }
    }
    result.roads = bm.out(transfer);
  }

  // ---- prédios em 3D
  if (blds.length) {
    const bm = new Mesh(true);
    const full = lod.bld === 'full';
    const walls = full ? (real ? real.walls.slice() : []) : null; // segmentos de parede para colisão do pedestre: x0,z0,x1,z1,base,topo
    for (const b of blds) {
      const rings = [b.poly.outer, ...b.poly.holes].map((r) => r.map((q) => [q[0] * m, q[1] * m]));
      const outer = rings[0];
      let gmin = Infinity, gsum = 0;
      for (let k = 0; k < outer.length - 1; k++) { const g = gh(outer[k][0], outer[k][1]); if (g < gmin) gmin = g; gsum += g; }
      const gavg = gsum / (outer.length - 1);
      const top = gavg + b.h, base = b.mh > 0 ? gavg + b.mh : gmin - 1.2;
      if (top - base < 1) continue;
      let area = 0;
      for (let k = 1; k < outer.length; k++) area += outer[k - 1][0] * outer[k][1] - outer[k][0] * outer[k - 1][1];
      area = Math.abs(area / 2);
      const hsh = hash2(Math.round(b.cx), Math.round(b.cy));
      let wall = L(b.h >= 30 ? TOWERS[hsh % TOWERS.length] : WALLS[hsh % WALLS.length]);
      if (typeof b.colour === 'string' && /^#[0-9a-f]{6}$/i.test(b.colour)) {
        const c = linRgb(b.colour); wall = wall.map((v, i) => v * 0.6 + c[i] * 0.4);
      }
      const roofHex = b.h <= 10 && area < 350 && (hsh >>> 8) % 10 < 6 ? ROOF_TILE[(hsh >>> 4) % ROOF_TILE.length] : ROOF_FLAT[(hsh >>> 4) % ROOF_FLAT.length];
      const roof = L(roofHex);
      const dark = wall.map((v) => v * 0.5), topC = wall.map((v) => Math.min(1, v * 1.05));
      const band = full && b.mh === 0 && top - base > 5;
      const yb = Math.min(top - 0.5, gavg + 3);
      // paredes
      for (const r of rings) {
        for (let k = 0; k < r.length - 1; k++) {
          const [x0, z0] = r[k], [x1, z1] = r[k + 1];
          const len = Math.hypot(x1 - x0, z1 - z0);
          if (len < 0.05) continue;
          if (walls) walls.push(x0, z0, x1, z1, base, top);
          const nx = (z1 - z0) / len, nz = -(x1 - x0) / len; // para fora (lado direito no sentido do anel)
          const quad = (ya, yb2, ca, cb) => {
            const i0 = bm.v(x0, ya, z0, nx, 0, nz, ca);
            bm.v(x1, ya, z1, nx, 0, nz, ca);
            bm.v(x1, yb2, z1, nx, 0, nz, cb);
            bm.v(x0, yb2, z0, nx, 0, nz, cb);
            bm.tri(i0, i0 + 1, i0 + 2, nx, 0, nz); bm.tri(i0, i0 + 2, i0 + 3, nx, 0, nz);
          };
          if (band) { quad(base, yb, dark, wall); quad(yb, top, wall, topC); } else quad(base, top, wall, full ? topC : wall);
        }
      }
      // telhado plano (e fundo, se a peça é suspensa)
      const flat = [], holes = [];
      for (let ri = 0; ri < rings.length; ri++) {
        if (ri > 0) holes.push(flat.length / 2);
        for (let k = 0; k < rings[ri].length - 1; k++) flat.push(rings[ri][k][0], rings[ri][k][1]);
      }
      const tris = earcut(flat, holes.length ? holes : null);
      if (!tris.length) continue;
      const faces = b.mh > 0 ? [[top, 1, roof], [base, -1, dark]] : [[top, 1, roof]];
      for (const [yy, ny, cc] of faces) {
        const i0 = bm.p.length / 3;
        for (let k = 0; k < flat.length; k += 2) bm.v(flat[k], yy, flat[k + 1], 0, ny, 0, cc);
        for (let k = 0; k < tris.length; k += 3) bm.tri(i0 + tris[k], i0 + tris[k + 1], i0 + tris[k + 2], 0, ny, 0);
      }
    }
    result.bld = bm.out(transfer);
    if (walls?.length) { result.walls = new Float32Array(walls); transfer.push(result.walls.buffer); }
  }

  if (!blds.length && real?.walls.length) { result.walls = new Float32Array(real.walls); transfer.push(result.walls.buffer); }

  // ---- árvores (parques e matas), longe de ruas, prédios e água
  if (lod.trees) {
    const MS = 256, mk = new OffscreenCanvas(MS, MS), mc = mk.getContext('2d', { willReadFrequently: true });
    const s2 = MS / E;
    mc.setTransform(s2, 0, 0, s2, 0, 0);
    const mpath = (geom) => { mc.beginPath(); for (const r of geom) { mc.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) mc.lineTo(r[i][0], r[i][1]); } };
    const area = (name, pick) => { for (const ft of feats(name)) { if (ft.type !== 3) continue; const c = pick(ft.props); if (c) { mc.fillStyle = c; mpath(ft.geom); mc.fill(); } } };
    area('landcover', (p) => (p.class === 'wood' ? 'rgb(255,0,0)' : p.class === 'grass' && (p.subclass === 'park' || p.subclass === 'garden') ? 'rgb(70,0,0)' : null));
    area('park', (p) => (p.class === 'park' ? 'rgb(110,0,0)' : null));
    area('landuse', (p) => (p.class === 'cemetery' ? 'rgb(60,0,0)' : null));
    mc.fillStyle = mc.strokeStyle = 'rgb(0,255,0)'; mc.lineCap = 'round';
    area('water', () => 'rgb(0,255,0)');
    area('landuse', (p) => (p.class === 'pitch' || p.class === 'playground' || p.class === 'track' ? 'rgb(0,255,0)' : null));
    for (const r of roadsList) { mc.lineWidth = ((r.w ?? 3) + 3) / m; mpath(r.geom); mc.stroke(); }
    mc.beginPath();
    for (const b of blds) { const o = b.poly.outer; mc.moveTo(o[0][0], o[0][1]); for (let i = 1; i < o.length; i++) mc.lineTo(o[i][0], o[i][1]); }
    mc.lineWidth = 2 / m; mc.fill(); mc.stroke();
    const img = mc.getImageData(0, 0, MS, MS).data;
    const rand = rng(hash2(x * 31 + z, y));
    const step = 6.5, out = [];
    for (let zz = step / 2; zz < S; zz += step) {
      for (let xx = step / 2; xx < S; xx += step) {
        const tx = xx + (rand() - 0.5) * step * 0.9, tz = zz + (rand() - 0.5) * step * 0.9;
        const pxi = Math.min(MS - 1, Math.max(0, Math.floor((tx / S) * MS))), pyi = Math.min(MS - 1, Math.max(0, Math.floor((tz / S) * MS)));
        const o = (pyi * MS + pxi) * 4, R = img[o], G = img[o + 1];
        if (G > 40 || R < 30) { rand(); continue; }
        const prob = R > 200 ? 0.72 : R > 90 ? 0.2 : 0.12;
        if (rand() > prob) continue;
        out.push(tx, gh(tx, tz), tz, 0.75 + rand() * 0.6, rand());
      }
    }
    if (out.length) { result.trees = new Float32Array(out); transfer.push(result.trees.buffer); }
  }

  // furo da trincheira dos túneis (o chão some ali; os muros de contenção fecham as bordas)
  if (real?.holes.length) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'butt'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#000';
    for (const h of real.holes) {
      if (h.pts.length < 2) continue;
      ctx.lineWidth = h.hw * 2; path([h.pts]); ctx.stroke();
    }
    ctx.restore();
    result.holes = true;
  }
  result.tex = cv.transferToImageBitmap();
  transfer.push(result.tex);
  return { result, transfer };
}

async function heightAt(lng, lat) {
  const DEG = Math.PI / 180;
  const mx = (lng + 180) / 360, my = (1 - Math.log(Math.tan(lat * DEG) + 1 / Math.cos(lat * DEG)) / Math.PI) / 2;
  const s = 2 ** DEM_MAX * 256, gx = mx * s - 0.5, gy = my * s - 0.5;
  const sample = await demSampler(DEM_MAX, gx, gy, gx + 1, gy + 1);
  return sample(gx, gy);
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'chunk') {
      const { result, transfer } = await buildChunk(msg);
      self.postMessage({ type: 'chunk', id: msg.id, ok: true, ...result }, transfer);
    } else if (msg.type === 'height') {
      self.postMessage({ type: 'height', id: msg.id, ok: true, h: await heightAt(msg.lng, msg.lat) });
    }
  } catch (err) {
    self.postMessage({ type: msg.type, id: msg.id, ok: false, error: String(err?.stack || err) });
  }
};

// recorte de Sutherland–Hodgman de um polígono convexo pelo semiplano a·x + b·z + c >= 0
function clipHalf(P, a, b, c) {
  if (P.length < 3) return P;
  const out = [];
  for (let k = 0; k < P.length; k++) {
    const p = P[k], q = P[(k + 1) % P.length];
    const fp = a * p[0] + b * p[1] + c, fq = a * q[0] + b * q[1] + c;
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) { const t = fp / (fp - fq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return out;
}
