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
import { decodeTile, clipLine, polygons, TILEJSON } from './tiles.js';
import { DEM_MAX, demSampler, heightGrid, groundSampler } from './terrain.js';
import { Mesh, occupancy } from './mesh.js';
import { roadModel, buildRoads, parkLane } from './roads.js';
import { estimateHeights } from './heights.js';
import { overtureBuildings } from './overture.js';
import { parkingLots, parkedCars, streetCars } from './parking.js';
import { powerData, overhead, lightModel, streetLights, powerGrid, WIRE, POLE_H, level } from './lighting.js';
import { waterModel, inside, edgeDist } from './water.js';
import { airportModel } from './airport.js';
import { paveMap, paveFromLines, offPave } from './pave.js';
import { sidewalk, blockZone } from './sidewalk.js';
import { soft, softFail, chunkKey, loadChunk, saveChunk } from './chunkstore.js';
import { regionOf } from '../life/common.js';
import { satImage, classify, groundPaint, canopyMesh, singleTrees, freeGround, beachSand, greenPlants } from './vegetation.js';
import { archiSetup, archiBuilding, lotsFilter, dropHidden } from './archi.js';
import { groundVariation } from './groundtex.js';
import { biomeAt, treeKind, treeScale, plantKind, packKind } from './biome.js';

// rede sem resposta não prende o bloco: toda requisição feita no worker (tiles, relevo, satélite, Overture…)
// desiste em FETCH_MS. Vira falha de rede comum — o cache que guardava a promessa a descarta e o bloco sai com o
// dado reserva, sem ir para o disco.
const FETCH_MS = 25000, fetch0 = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => (init?.signal ? fetch0(input, init) : fetch0(input, { ...init, signal: AbortSignal.timeout(FETCH_MS) }));

// etapa do bloco em curso, para o painel de problemas (quanto tempo está em cada uma)
const stages = new Map(); // id -> { t, name, acc: [[etapa, ms]] }
const stage = (id, s) => {
  const now = performance.now(); let r = stages.get(id);
  if (!r) stages.set(id, (r = { t: now, name: s, acc: [] })); else { r.acc.push([r.name, now - r.t]); r.t = now; r.name = s; }
  globalThis.postMessage?.({ type: 'stage', id, stage: s });
};
// fim do bloco: se passou de 4 s, o console mostra quanto ficou em cada etapa (as mais longas primeiro). Dois
// blocos no mesmo worker se revezam: o tempo de uma etapa inclui a espera pelo outro.
const stageEnd = (id, label) => {
  const r = stages.get(id); stages.delete(id);
  if (!r) return;
  r.acc.push([r.name, performance.now() - r.t]);
  const sum = new Map(); let tot = 0;
  for (const [n, ms] of r.acc) { sum.set(n, (sum.get(n) || 0) + ms); tot += ms; }
  if (tot > 4000) console.info(`[bloco] ${label}: ${(tot / 1000).toFixed(1)} s — ` + [...sum].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, ms]) => `${n} ${(ms / 1000).toFixed(1)} s`).join(', '));
};

const MVT_MAX = 14;
const LAYERS = new Set(['transportation', 'building', 'water', 'waterway', 'landcover', 'landuse', 'park', 'poi', 'aeroway']);

const BLD_CAST = 15; // fora do bloco z16, só prédio com mais que isso de altura faz sombra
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
  water: '#93c0e3', rail: '#a39e98', blockPaint: '#c9c3b6',
};
// aeroportos (engine/airport.js), na ordem de pintura: cor e altura da malha sobre o chão (m)
const AERO = [['apron', '#c2c1bb', 0.04], ['taxi', '#8f9196', 0.05], ['tline', '#e2b93b', 0.06], ['rwy', '#7b7e84', 0.07], ['mark', '#eeebe2', 0.085]];
const AERO_PAVED = ['apron', 'taxi', 'rwy'];
const AERO_CLEAR = [...AERO_PAVED, 'clear'];   // piso + faixa de pista: sem árvore nem arbusto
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
// chão das áreas verdes pintado pela foto (sRGB 0-255), nos tons da paleta
const VEG_PAL = { grass: [186, 214, 152], under: [64, 90, 52], soil: [208, 192, 156], path: [224, 217, 201] };
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const NO_WALK = new Set(['motorway', 'service', 'track']); // vias sem calçada (engine/sidewalk.js, regra 2)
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

// o fundo sob a água fica abaixo do nível; na faixa de ~meia célula em volta, a margem desce até a água
// (riacho mais fino que a grade do chão continua aparecendo)
function sinkUnderWater(H, N, water, f, ox, oy) {
  const ext = water.ext, W = N + 1, cu = ext / (N * f), band = cu * 0.7;
  for (const poly of water.polys) {
    const x0 = poly.x0 - band, x1 = poly.x1 + band, y0 = poly.y0 - band, y1 = poly.y1 + band;
    const i0 = Math.max(0, Math.ceil(((x0 / ext) * f - ox) * N)), i1 = Math.min(N, Math.floor(((x1 / ext) * f - ox) * N));
    const j0 = Math.max(0, Math.ceil(((y0 / ext) * f - oy) * N)), j1 = Math.min(N, Math.floor(((y1 / ext) * f - oy) * N));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const u = ((i / N + ox) / f) * ext, v = ((j / N + oy) / f) * ext;
      let drop;
      if (inside(poly.rings, u, v)) drop = poly.cls === 'ocean' ? 3 : poly.S ? 1.6 : 1.2;
      else if (edgeDist(poly.rings, u, v) < band) drop = 0.15;
      else continue;
      const k = j * W + i, lv = water.level(poly, u, v) - drop;
      if (H[k] > lv) H[k] = lv;
    }
  }
}

// ---------------------------------------------------------------- malhas
// ---------------------------------------------------------------- montagem de um bloco
// Camadas "Tipos de via": cada via do mapa cai num tipo pela classe e em outro pela estrutura (alça, ponte,
// túnel). Com um dos tipos dela desligado (opts.roadSkip, lista separada por vírgula), a via sai do dado de
// origem: não entra no modelo das ruas, na pintura do chão, no trânsito nem no mapa de depuração.
const ROAD_CAT = { motorway: 'express', trunk: 'express', primary: 'primary', secondary: 'secondary', tertiary: 'local', minor: 'local', busway: 'local',
  service: 'service', track: 'service', path: 'service', rail: 'rail', transit: 'rail' };
// relevo do tile vetorial em unidades dele: vai para o modelo de ruas, que fica no cache. Criado aqui fora e não
// dentro de buildChunk: a closure prenderia o contexto do bloco que montou o modelo (ver roads.js, grade1Fn).
const tileRelief = (sample, px, py, ext, s) => (u, v) => sample((px + u / ext) * s - 0.5, (py + v / ext) * s - 0.5);

function skipRoads(layers, skip) {
  const t = layers?.transportation;
  if (!skip || !t) return layers;
  const off = new Set(skip.split(','));
  const keep = (p) => !(off.has(ROAD_CAT[p.class]) || (p.ramp && off.has('ramp')) || (p.brunnel === 'bridge' && off.has('bridge')) || (p.brunnel === 'tunnel' && off.has('tunnel')));
  return { ...layers, transportation: { ...t, features: t.features.filter((ft) => ft.type !== 2 || keep(ft.props)) } };
}

async function buildChunk({ id, z, x, y, S, opts }, disk = false) {
  const lod = LOD[Math.min(16, Math.max(12, z))];
  const N = lod.N, d = S / N;
  const mz = Math.min(z, MVT_MAX), f = 2 ** (z - mz);
  const px = x >> (z - mz), py = y >> (z - mz);
  // camada "Prédios Overture": troca só a camada de prédios; se o Overture falhar, ficam os do tile
  const ovP = opts?.overture && lod.bld ? overtureBuildings(mz, px, py).catch(softFail(null)) : null;
  // camada "Carros estacionados": áreas de estacionamento do Overture (tema base), só no bloco detalhado
  const parkP = opts?.parking && lod.trees ? parkingLots(z, x, y).catch(softFail(null)) : null;
  // camada "Iluminação pública": luminárias e linhas de energia do Overture (o mesmo tile dos estacionamentos)
  const powerP = opts?.lighting && lod.trees ? powerData(z, x, y).catch(softFail(null)) : null;
  const skip = opts?.roadSkip || '';
  const [H, base, ov, park, power] = await Promise.all([heightGrid(z, x, y, N), mvt(mz, px, py).then((l) => skipRoads(l, skip)).catch(softFail({})), ovP, parkP, powerP]);
  stage(id, 'montagem');
  const layers = ov ? { ...base, building: ov } : base;
  const E = 4096;
  // unidades do tile vetorial -> unidades do bloco [0, E]
  const ox = (x - px * f), oy = (y - py * f);
  const toChunk = (layerE) => (q) => [(q[0] / layerE * f - ox) * E, (q[1] / layerE * f - oy) * E];
  const m = S / E; // metros por unidade do bloco

  // altura no chão (mesma triangulação da malha do chão), u/v em metros do bloco
  const ghOf = (H) => groundSampler(H, N, d);
  const gh = ghOf(H);
  const gn = (xm, zm) => {
    const e = d * 0.5;
    const nx = -(gh(xm + e, zm) - gh(xm - e, zm)) / (2 * e), nz = -(gh(xm, zm + e) - gh(xm, zm - e)) / (2 * e);
    const l = Math.hypot(nx, 1, nz);
    return [nx / l, 1 / l, nz / l];
  };

  const transfer = [];
  const result = { N, S };

  // bioma do bloco (engine/biome.js): que árvores e plantas crescem aqui e como é a mata densa, pela latitude, longitude
  // e altitude do meio do bloco. Espécie e variação vão juntas no 5º campo de cada árvore/planta (packKind).
  const bio = (() => {
    const n = 2 ** z, lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180 / Math.PI, lng = ((x + 0.5) / n) * 360 - 180;
    return biomeAt(lat, lng, gh(S / 2, S / 2));
  })();
  const kindTrees = (list, ctxOf) => {
    for (let i = 0; i < list.length; i += 5) list[i + 4] = packKind(treeKind(bio, ctxOf(list[i], list[i + 2]), list[i] + x * S, list[i + 2] + y * S), list[i + 4] % 1);
    return list;
  };
  let greenShrubs = null;

  // ---- feições (todas convertidas para unidades do bloco)
  const feats = (name) => {
    const ly = layers[name];
    if (!ly) return [];
    const t = toChunk(ly.extent);
    return ly.features.map((ft) => ({ type: ft.type, props: ft.props, geom: ft.geom.map((r) => r.map(t)) }));
  };
  // ---- ruas realistas (camada): perfil por tile vetorial. Vem antes de tudo que mede o chão: a via larga
  // terraplena o relevo (plataforma plana; o relevo oscilando embaixo dela é erro do relevo)
  // ---- aeroportos (camada): pistas, taxiways e pátios do tile vetorial. A pista terraplena o relevo (plana na
  // largura, suave no comprimento) antes das ruas, que refazem a própria plataforma por cima se passarem ali
  let aero = null;
  if (opts?.airports && layers.aeroway) {
    const ext = layers.aeroway.extent, mRaw = (S * f) / ext, n = 2 ** mz;
    const am = await airportModel(`${mz}/${px}/${py}/${Math.round(mRaw * 1e4)}`, layers.aeroway,
      (dx, dy) => (py + dy < 0 || py + dy >= n ? null : mvt(mz, (((px + dx) % n) + n) % n, py + dy).then((l) => l.aeroway || null).catch(softFail(null))),
      mRaw, async (u0, v0, u1, v1) => {
        const dz = Math.min(mz, DEM_MAX), s = (2 ** dz * 256) / 2 ** mz;
        const sample = await demSampler(dz, (px + u0 / ext) * s - 1.5, (py + v0 / ext) * s - 1.5, (px + u1 / ext) * s + 0.5, (py + v1 / ext) * s + 0.5);
        return tileRelief(sample, px, py, ext, s);
      }).catch(softFail(null));
    if (am) {
      if (am.grade && z >= 15) {
        const W = N + 1;
        for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) H[j * W + i] = am.grade((i / N + ox) / f * ext, (j / N + oy) / f * ext, H[j * W + i], d);
      }
      const t = toChunk(ext), u0 = ox / f * ext, v0 = oy / f * ext, side = ext / f;
      aero = {};
      for (const kind of [...AERO.map((a) => a[0]), 'clear']) {
        aero[kind] = am.shapes[kind].filter((s) => s.x1 > u0 && s.y1 > v0 && s.x0 < u0 + side && s.y0 < v0 + side).map((s) => s.g.map((r) => r.map(t)));
        if (aero[kind].length) aero.any = true;
      }
      if (!aero.any) aero = null;
    }
  }
  // piso de aeroporto no caminho atual de um canvas (máscaras: ali não é chão livre nem nasce árvore)
  const aeroPath = (c, kinds = AERO_PAVED) => {
    c.beginPath();
    if (aero) for (const k of kinds) for (const g of aero[k]) for (const r of g) { c.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) c.lineTo(r[i][0], r[i][1]); c.closePath(); }
  };
  // faixa de pista (livre de obstáculos) como teste por ponto, em metros do bloco
  let aeroClear = null;
  if (aero?.clear.length) {
    const MS = 256, mc = new OffscreenCanvas(MS, MS).getContext('2d', { willReadFrequently: true });
    mc.setTransform(MS / E, 0, 0, MS / E, 0, 0);
    mc.fillStyle = '#fff'; aeroPath(mc, AERO_CLEAR); mc.fill();
    const md = mc.getImageData(0, 0, MS, MS).data;
    aeroClear = (xm, zm) => md[(Math.min(MS - 1, Math.max(0, Math.floor((zm / S) * MS))) * MS + Math.min(MS - 1, Math.max(0, Math.floor((xm / S) * MS)))) * 4] > 127;
  }
  const offStrip = (list) => { if (!aeroClear) return list; const o = []; for (let i = 0; i < list.length; i += 5) if (!aeroClear(list[i], list[i + 2])) o.push(list[i], list[i + 1], list[i + 2], list[i + 3], list[i + 4]); return o; };
  let model = null;
  // bloco grosso (z13–15) com a camada "Vida" ligada nele: o modelo das vias só para a rede do trânsito (o mesmo
  // modelo do z16: a chave do cache é a mesma) — sem terraplenar o relevo nem trocar a pintura das ruas
  const netOnly = lod.roads !== 'mesh' && !!opts?.life;
  if (opts?.realRoads && (lod.roads === 'mesh' || netOnly) && layers.transportation) {
    const ext = layers.transportation.extent, mRaw = (S * f) / ext;
    const getTiles = () => {
      const n = 2 ** mz, jobs = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ty = py + dy;
        if (ty < 0 || ty >= n) continue;
        jobs.push((dx || dy ? mvt(mz, (((px + dx) % n) + n) % n, ty).then((l) => skipRoads(l, skip)).catch(softFail({})) : Promise.resolve(layers)).then((l) => ({ dx, dy, layers: l })));
      }
      return Promise.all(jobs);
    };
    stage(id, 'modelo de ruas');
    model = await roadModel(`${mz}/${px}/${py}/${Math.round(mRaw * 1e4)}${skip && '/-' + skip}`, getTiles, mRaw, async () => {
      const dz = Math.min(mz, DEM_MAX), s = (2 ** dz * 256) / 2 ** mz, B = 1.1;
      const sample = await demSampler(dz, (px - B) * s - 0.5, (py - B) * s - 0.5, (px + 1 + B) * s - 0.5, (py + 1 + B) * s - 0.5);
      return tileRelief(sample, px, py, ext, s);
    });
    stage(id, 'montagem');
    if (model.grade && !netOnly) {
      // folga de 1,5 célula: todo vértice de célula tocada pela pista fica na cota da plataforma
      const W = N + 1, pad = d * 1.5;
      for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
        H[j * W + i] = model.grade((i / N + ox) / f * ext, (j / N + oy) / f * ext, H[j * W + i], pad);
      }
    }
  }
  // relevo antes do leito dos rios: as vias medem o rebaixamento real (e não confundem morro/vale com leito)
  // água com nível pela margem (engine/water.js): a superfície é plana e o fundo desce para baixo dela
  let water = null;
  if (layers.water) {
    const ext = layers.water.extent, dz = Math.min(mz, DEM_MAX), s = (2 ** dz * 256) / 2 ** mz, B = 0.1;
    water = await waterModel(`${mz}/${px}/${py}`, layers.water.features, ext, (S * f) / ext, async () => {
      const sample = await demSampler(dz, (px - B) * s - 0.5, (py - B) * s - 0.5, (px + 1 + B) * s - 0.5, (py + 1 + B) * s - 0.5);
      return tileRelief(sample, px, py, ext, s);
    });
    if (water) water.ext = ext;
  }
  let gh0 = gh;
  if (opts?.riverBeds || water) gh0 = ghOf(H.slice());
  if (water) sinkUnderWater(H, N, water, f, ox, oy);
  if (opts?.riverBeds) carveRivers(H, N, E, m, feats);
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
    // + a faixa de estacionamento de cada lado (roads.js, parkLane): a rua pintada tem a largura da realista
    const w = st.w * (p.ramp ? 0.65 : 1) + 2 * parkLane(key, p);
    roadsList.push({ key, st, w, geom: ft.geom, p });
  }

  stage(id, 'ruas: malha do bloco');
  // ---- ruas realistas (camada): perfil por tile vetorial + malhas deste bloco
  let real = null, rmReal = null, smReal = null, netArr = null;
  if (model && netOnly) {
    // só os eixos: as malhas são descartadas (a pista desses blocos continua pintada na textura)
    netArr = buildRoads(model, { toChunk, E, m, gh, gh0, gn, L, net: true }, new Mesh(true), new Mesh(true)).net;
  } else if (model) {
    rmReal = new Mesh(true); smReal = new Mesh(true);
    // área ocupada (prédio ou água): ali o aterro não cabe e a via elevada fica com muro de arrimo
    const occT = occupancy([...bldF, ...feats('water')], E / 8);
    real = buildRoads(model, { toChunk, E, m, gh, gh0, gn, L, net: !!opts?.life, curb: !!opts?.parking, walk: !!opts?.sidewalk, occ: (xm, zm) => occT(xm / m, zm / m) }, rmReal, smReal);
    // F1 (validação de fluxo): estrutura dentro do gabarito de uma pista é erro de projeto; avisa onde
    if (real.blocks.length) {
      console.warn(`[ruas] fluxo: ${real.blocks.length} bloqueio(s) no bloco ${z}/${x}/${y}`);
      const nm = (ln) => `${ln.key}${ln.kind ? '/' + ln.kind : ''}#${ln.seq}`;
      for (const b of real.blocks) {
        const my = (y + b.z / S) / 2 ** z, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180 / Math.PI, lng = (x + b.x / S) / 2 ** z * 360 - 180;
        console.warn(`  ${b.t}: ${lat.toFixed(6)},${lng.toFixed(6)} (entra ${b.d.toFixed(1)} m, ${b.h.toFixed(1)} m de altura; de ${nm(b.a)} em ${nm(b.b)})`);
      }
    }
  }

  // ---- pavimento (engine/pave.js): onde há asfalto de via nada nasce no chão — prédio recortado, árvore, arbusto,
  // copa e poste levados para o lugar livre mais perto. A pegada é a da malha das ruas realistas (o asfalto que se
  // vê) ou, sem ela, a das vias do mapa na largura em que são pintadas.
  const pm = lod.bld || lod.trees || (opts?.satVeg && z >= 14) ? paveMap(real?.pave?.length ? real.pave : paveFromLines(roadsList, m, gh), S, gh) : null;

  stage(id, 'estacionamentos');
  // ---- camada "Carros estacionados" (engine/parking.js): piso liso de asfalto na área de cada estacionamento,
  // vagas demarcadas e os carros. O piso é pintado na textura e, por cima, recortado em malha (nítido de perto).
  const PARK_Y = 0.045, PARK_COL = ROAD.service.col; // a cor dos corredores: piso e corredor são um asfalto só
  let parkLots = null, parkCars = null, parkMarks = null; // áreas em unidades do bloco; carros e linhas em metros
  let lotOut = null, lotAR = null; // lotes da frente dos prédios (engine/lots.js, camada de arquitetura)
  if (park?.lots.length) {
    const fb = 2 ** (z - park.z), bx = x - park.x * fb, by = y - park.y * fb, k = fb / park.extent;
    parkLots = park.lots.map((l) => l.rings.map((r) => r.map((q) => [(q[0] * k - bx) * E, (q[1] * k - by) * E])));
    const lots = park.lots.map((l, i) => ({ space: l.space, rings: parkLots[i].map((r) => r.map((q) => [q[0] * m, q[1] * m])) }));
    const roads = [];
    for (const r of roadsList) {
      if (r.p.brunnel === 'bridge') continue; // passa por cima
      const aisle = r.p.service === 'parking_aisle', hw = r.rail ? 2 : aisle ? 2.6 : r.w / 2 + 0.3;
      for (const g of r.geom) roads.push({ pts: g.map((q) => [q[0] * m, q[1] * m]), hw, aisle });
    }
    // no tile os prédios vêm fundidos em multipolígonos de milhares de vértices: um item por prédio
    const occB = occupancy(bldF.flatMap((ft) => (ft.type === 3 ? polygons(ft.geom).map((g) => ({ type: 3, geom: [g.outer, ...g.holes] })) : [])), E / 16);
    ({ cars: parkCars, marks: parkMarks } = parkedCars({ lots, roads, blocked: (xm, zm) => occB(xm / m, zm / m), S, seed: hash2(x, y) }));
  }
  // o piso no desenho `c` (com a cor que estiver nele): a textura e as máscaras de onde não nasce planta
  const parkFill = (c) => {
    if (parkLots) for (const g of parkLots) { c.beginPath(); for (const r of g) { c.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) c.lineTo(r[i][0], r[i][1]); } c.fill('evenodd'); }
  };

  stage(id, 'textura do chão');
  // ---- textura do chão
  const T = lod.tex;
  const cv = new OffscreenCanvas(T, T);
  const ctx = cv.getContext('2d', { willReadFrequently: disk }); // vai para o disco: canvas em memória, leitura dos pixels sem custo
  const sc = T / E; // px por unidade do bloco
  ctx.setTransform(sc, 0, 0, sc, 0, 0);
  const minW = 1 / sc;
  const wU = (meters) => Math.max(minW, meters / m);
  // camada "Calçada" (opts.blockGround, z14+): o chão livre dos quarteirões é gramado no bairro e concreto na área
  // urbana alta (engine/sidewalk.js, blockZone), não a cor do uso do solo do mapa
  const zone = opts?.blockGround ? blockZone({ bld: bldF, landuse: feats('landuse'), E, S }) : null;
  if (zone) {
    const zc = new OffscreenCanvas(T, T); zc.getContext('2d').putImageData(zone.paint(T), 0, 0);
    ctx.drawImage(zc, 0, 0, E, E);
  } else { ctx.fillStyle = COL.base; ctx.fillRect(0, 0, E, E); }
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
  const LU_KEEP = { cemetery: COL.cemetery, theme_park: COL.park, zoo: COL.park };   // com o chão dos quarteirões
  fillLayer('landuse', (p) => (zone ? LU_KEEP[p.class] : LU[p.class]));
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
  // chão livre (camada "Gramados pela foto"): onde não há prédio, via, água nem área verde, a foto de satélite diz
  // onde há claramente planta; ali o chão vira gramado e as plantas viram árvores e arbustos 3D (só perto). O resto
  // fica com a cor do mapa. Vem antes das vias e calçadas pintadas, que ficam por cima.
  let freeTrees = null, freeShrubs = null;
  let satP = null;
  const getSat = () => (satP ??= satImage(z, x, y, z + 1).catch(softFail(null)));
  // areia de praia (vegetation.js/beachSand): a faixa de areia junto à água é só areia. Vale para tudo que planta
  // ou pinta verde abaixo: chão livre, vegetação pela foto, árvores sorteadas e as áreas verdes em malha.
  const SM = 512;
  let sand = null;
  {
    const sandF = feats('landcover').filter((ft) => ft.type === 3 && ft.props.class === 'sand');
    const watF = feats('water').filter((ft) => ft.type === 3 && ft.props.brunnel !== 'tunnel');
    const photo = (opts?.satGround || opts?.satVeg) && z >= 14 && watF.length > 0;
    if (sandF.length || photo) {
      const mpp = S / SM, P = photo ? Math.min(160, Math.ceil(150 / mpp)) : 0, WP = SM + 2 * P;
      const mk = new OffscreenCanvas(WP, WP), mc = mk.getContext('2d', { willReadFrequently: true });
      mc.setTransform(SM / E, 0, 0, SM / E, P, P);
      mc.globalCompositeOperation = 'lighter';   // cada canal é uma máscara: R via/prédio, G areia do mapa, B água
      mc.lineCap = 'round'; mc.lineJoin = 'round';
      const mpath = (geom) => { mc.beginPath(); for (const r of geom) { mc.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) mc.lineTo(r[i][0], r[i][1]); } };
      mc.fillStyle = 'rgb(0,255,0)'; for (const ft of sandF) { mpath(ft.geom); mc.fill(); }
      mc.fillStyle = 'rgb(0,0,255)'; for (const ft of watF) { mpath(ft.geom); mc.fill(); }
      if (photo) {
        mc.fillStyle = mc.strokeStyle = 'rgb(255,0,0)';
        for (const r of roadsList) { mc.lineWidth = (r.rail ? 3 : r.w) / m; mpath(r.geom); mc.stroke(); }
        for (const ft of bldF) if (ft.type === 3) { mpath(ft.geom); mc.fill(); }
        aeroPath(mc); mc.fill();
      }
      sand = beachSand(photo ? await getSat() : null, mc.getImageData(0, 0, WP, WP).data, SM, P, mpp);
    }
  }
  const sandAt = (xm, zm) => sand !== null && sand[Math.min(SM - 1, Math.max(0, Math.floor((zm / S) * SM))) * SM + Math.min(SM - 1, Math.max(0, Math.floor((xm / S) * SM)))] === 1;
  if (opts?.satGround && z >= 14) {
    const sat = await getSat();
    if (sat) {
      const MS = sat.W, mk = new OffscreenCanvas(MS, MS), mc = mk.getContext('2d', { willReadFrequently: true });
      mc.setTransform(MS / E, 0, 0, MS / E, 0, 0);
      mc.fillStyle = '#fff'; mc.fillRect(0, 0, E, E);
      mc.fillStyle = mc.strokeStyle = '#000'; mc.lineCap = 'round'; mc.lineJoin = 'round';
      const mpath = (geom) => { mc.beginPath(); for (const r of geom) { mc.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) mc.lineTo(r[i][0], r[i][1]); } };
      const fill = (name, pick) => { for (const ft of feats(name)) if (ft.type === 3 && pick(ft.props)) { mpath(ft.geom); mc.fill(); } };
      fill('landcover', (p) => p.class === 'wood' || p.class === 'grass' || p.class === 'wetland');
      fill('park', () => true);
      fill('landuse', (p) => p.class === 'pitch' || p.class === 'playground' || p.class === 'track' || p.class === 'cemetery');
      fill('water', (p) => p.brunnel !== 'tunnel');
      for (const ft of feats('waterway')) { const w = WW[ft.props.class]; if (ft.type === 2 && w) { mc.lineWidth = w / m; mpath(ft.geom); mc.stroke(); } }
      for (const r of roadsList) { mc.lineWidth = ((r.rail ? 3 : r.w) + 1) / m; mpath(r.geom); mc.stroke(); }
      mc.lineWidth = 1.5 / m;
      for (const ft of bldF) if (ft.type === 3) { mpath(ft.geom); mc.fill(); mc.stroke(); }
      aeroPath(mc); mc.fill(); parkFill(mc);
      const md = mc.getImageData(0, 0, MS, MS).data, free = new Uint8Array(MS * MS);
      const sandM = sand && MS === SM ? sand : null;
      for (let i = 0; i < free.length; i++) free[i] = md[i * 4] > 127 && !(sandM && sandM[i]) && !(pm && pm.dist((((i % MS) + 0.5) / MS) * S, ((Math.floor(i / MS) + 0.5) / MS) * S) < 1) ? 1 : 0;
      const fg = freeGround(sat, free, S, gh, !!lod.trees);
      if (fg) {
        const gc = new OffscreenCanvas(fg.img.width, fg.img.width); gc.getContext('2d').putImageData(fg.img, 0, 0);
        ctx.imageSmoothingEnabled = false; ctx.drawImage(gc, 0, 0, E, E); ctx.imageSmoothingEnabled = true;   // bordas nítidas
        const ft = offStrip(fg.trees), fs = offStrip(fg.shrubs);
        if (ft.length) freeTrees = kindTrees(ft, () => 'park');
        for (let i = 0; i < fs.length; i += 5) fs[i + 4] = packKind(plantKind(bio, 'open', fs[i] + x * S, fs[i + 2] + y * S), fs[i + 4] % 1);
        if (fs.length) freeShrubs = fs;
      }
    }
  }
  if (sand) {   // a areia por cima do que foi pintado até aqui (áreas verdes do mapa, chão livre); as vias vêm depois
    const im = new ImageData(SM, SM), o = im.data, c = COL.sand;
    const cr = parseInt(c.slice(1, 3), 16), cg = parseInt(c.slice(3, 5), 16), cb = parseInt(c.slice(5, 7), 16);
    for (let i = 0; i < sand.length; i++) if (sand[i]) { o[i * 4] = cr; o[i * 4 + 1] = cg; o[i * 4 + 2] = cb; o[i * 4 + 3] = 255; }
    const gc = new OffscreenCanvas(SM, SM); gc.getContext('2d').putImageData(im, 0, 0);
    ctx.drawImage(gc, 0, 0, E, E);
  }
  // aeroportos: piso e sinalização pintados no chão (no bloco detalhado a malha recortada vem por cima, nítida)
  if (aero) for (const [kind, col] of AERO) { if (aero[kind].length) { ctx.fillStyle = col; aeroPath(ctx, [kind]); ctx.fill(); } }
  ctx.fillStyle = PARK_COL; parkFill(ctx);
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
  const flatBridges = (!!opts?.riverBeds || !!water) && lod.roads !== 'mesh';
  if (lod.roads !== 'mesh') { // com malha 3D nada é pintado: o chão fica como está sob o asfalto
    const major = lod.roads === 'major';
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
  // variação natural (engine/groundtex.js): manchas e grão por cima das cores chapadas do mapa
  { const im = ctx.getImageData(0, 0, T, T); groundVariation(im, x * S, y * S, S); ctx.putImageData(im, 0, 0); }

  stage(id, 'prédios (planta)');
  // ---- prédios
  const blds = [];
  if (lod.bld) {
    // Prédio que nasce no chão não fica em cima de rua aberta. O OSM marca o contorno das estações de metrô
    // (e de outras obras subterrâneas) como construção sem dizer que é subterrâneo; no tile vem sem etiqueta,
    // então a regra é geométrica: se uma parte grande do contorno (RUA_FRAC) cai sobre o leito de ruas de carros
    // (local ou maior, sem túnel nem viaduto, na largura nominal), aquilo não é prédio de superfície. Pega também
    // a caixa no canteiro entre as duas pistas de uma avenida, que não cruza o eixo de nenhuma delas.
    // Segunda prova: o contorno contém o ponto de uma estação de metrô marcada como subterrânea (layer < 0), o caso
    // da estação sob praça, que não cruza rua. As duas só valem para construção baixa (até 12 m) que nasce no chão.
    const RUA_FRAC = 0.3, CELL = 256, segGrid = new Map();
    for (const r of roadsList) {
      if (r.rail || r.st.rank < 1 || r.p.brunnel === 'bridge') continue;
      const hw = r.w / 2 / m;
      for (const g of r.geom) for (let k = 0; k < g.length - 1; k++) {
        const a = g[k], b = g[k + 1];
        const i0 = Math.floor((Math.min(a[0], b[0]) - hw) / CELL), i1 = Math.floor((Math.max(a[0], b[0]) + hw) / CELL);
        const j0 = Math.floor((Math.min(a[1], b[1]) - hw) / CELL), j1 = Math.floor((Math.max(a[1], b[1]) + hw) / CELL);
        if ((i1 - i0 + 1) * (j1 - j0 + 1) > 400) continue;
        const seg = [a[0], a[1], b[0], b[1], hw];
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const kk = i * 65536 + j; let l = segGrid.get(kk); if (!l) segGrid.set(kk, (l = [])); l.push(seg); }
      }
    }
    const inRing = (x, y, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
    const onRoad = (o) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of o) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
      const segs = new Set();
      for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (const sg of segGrid.get(i * 65536 + j) || []) {
        if (Math.max(sg[0], sg[2]) + sg[4] >= x0 && Math.min(sg[0], sg[2]) - sg[4] <= x1 && Math.max(sg[1], sg[3]) + sg[4] >= y0 && Math.min(sg[1], sg[3]) - sg[4] <= y1) segs.add(sg);
      }
      if (!segs.size) return false;
      const st = Math.max(1.5 / m, Math.sqrt((x1 - x0) * (y1 - y0)) / 24);
      let inside = 0, wet = 0;
      for (let y = y0 + st / 2; y < y1; y += st) for (let x = x0 + st / 2; x < x1; x += st) {
        if (!inRing(x, y, o)) continue;
        inside++;
        for (const [ax, ay, bx, by, hw] of segs) {
          const dx = bx - ax, dy = by - ay, t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
          if (Math.hypot(x - ax - dx * t, y - ay - dy * t) < hw) { wet++; break; }
        }
      }
      return inside > 0 && wet >= RUA_FRAC * inside;
    };
    const subSt = feats('poi').filter((p) => p.type === 1 && p.props.subclass === 'subway' && Number(p.props.layer) < 0).map((p) => p.geom[0][0]);
    const underground = (o) => subSt.some((q) => inRing(q[0], q[1], o)) || onRoad(o);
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
        // bloco z15 (de ~900 m em diante): casa e galpão pequenos (< 60 m², até 10 m) viram um ou dois pixels; ficam de fora
        if (lod.bld === 'simple' && h < 10 && mh < 3) {
          let a2 = 0;
          for (let i = 1; i < o.length; i++) a2 += o[i - 1][0] * o[i][1] - o[i][0] * o[i - 1][1];
          if (Math.abs(a2 / 2) * m * m < 60) continue;
        }
        let cx = 0, cy = 0;
        for (let i = 1; i < o.length; i++) { cx += o[i][0]; cy += o[i][1]; }
        cx /= o.length - 1; cy /= o.length - 1;
        if (cx < 0 || cy < 0 || cx >= E || cy >= E) continue; // cada prédio fica no bloco do seu centro
        if (mh < 3 && h <= 12 && underground(o)) continue;
        blds.push({ poly, h, mh, colour: ft.props.colour, cx, cy });
      }
    }
  }
  // prédio sobre o asfalto: o contorno perde a parte que pisa na pista (pavimento abaixo do topo dele; peça
  // suspensa a 4 m ou mais — passarela, prédio-ponte — passa por cima e fica inteira)
  if (pm && blds.length) {
    stage(id, 'prédios: recorte na pista');
    const area2 = (r) => { let a = 0; for (let k = 1; k < r.length; k++) a += r[k - 1][0] * r[k][1] - r[k][0] * r[k - 1][1]; return a; };
    const orient = (r, sg) => { const o = r.map((q) => [q[0] / m, q[1] / m]); return Math.sign(area2(o)) === sg ? o : o.reverse(); };
    const out = [];
    for (const b of blds) {
      if (b.mh >= 4) { out.push(b); continue; }
      const rings = [b.poly.outer, ...b.poly.holes].map((r) => r.map((q) => [q[0] * m, q[1] * m]));
      const parts = await pm.cut(rings, gh(b.cx * m, b.cy * m) + b.h);
      if (!parts) { out.push(b); continue; }
      const sg = Math.sign(area2(b.poly.outer)) || 1;
      for (const pg of parts) out.push({ ...b, poly: { outer: orient(pg[0], sg), holes: pg.slice(1).map((r) => orient(r, -sg)) } });
    }
    blds.length = 0; blds.push(...out);
  }
  // contorno repetido ou peça escondida dentro de outra mais alta: sai (as faces coplanares piscariam com a câmera)
  if (blds.length > 1) { const kept = dropHidden(blds, m, gh); if (kept.length !== blds.length) { blds.length = 0; blds.push(...kept); } }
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

  stage(id, 'malha do chão');
  // ---- malha do chão (grade + saia nas bordas para esconder emendas entre níveis)
  {
    const W = N + 1, skirt = 6 + S * 0.01;
    const g = new Mesh(false, true);
    g.part('ground');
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

  stage(id, 'ruas em 3D');
  // ---- ruas em 3D (asfalto, pontes, faixas)
  if (lod.roads === 'mesh') {
    const rm = rmReal ?? new Mesh(true);
    const MARK = L('#f2efe6');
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
              if (sandAt(mx, mz)) continue;   // faixa de areia: fica a areia pintada no chão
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
      if (p.class === 'wood') { rm.part('lc:wood'); drape(ft.geom, 0.02, COL.wood); }
      else if (p.class === 'grass') { rm.part('lc:grass'); drape(ft.geom, 0.025, p.subclass === 'park' || p.subclass === 'garden' ? COL.park : COL.grass); }
    }
    rm.part('park');
    for (const ft of feats('park')) if (ft.type === 3) drape(ft.geom, 0.03, COL.park);
    rm.part('landuse');
    for (const ft of feats('landuse')) if (ft.type === 3 && (ft.props.class === 'pitch' || ft.props.class === 'playground' || ft.props.class === 'track')) drape(ft.geom, 0.035, COL.pitch);
    if (aero) for (const [kind, col, yOff] of AERO) { rm.part('aero:' + kind); for (const g of aero[kind]) drape(g, yOff, col); }
    if (parkLots) {
      rm.part('parklot');
      for (const g of parkLots) drape(g, PARK_Y, PARK_COL);
      rm.part('parkmark');
      // demarcação das vagas: linha de 10 cm, um retângulo por linha (no sentido dos anéis externos do tile)
      const hw = 0.05 / m;
      for (let i = 0; i < parkMarks.length; i += 4) {
        const ax = parkMarks[i] / m, az = parkMarks[i + 1] / m, bx = parkMarks[i + 2] / m, bz = parkMarks[i + 3] / m;
        if (Math.max(ax, bx) < 0 || Math.max(az, bz) < 0 || Math.min(ax, bx) > E || Math.min(az, bz) > E) continue;
        const l = Math.hypot(bx - ax, bz - az) || 1, nx = ((bz - az) / l) * hw, nz = (-(bx - ax) / l) * hw;
        drape([[[ax + nx, az + nz], [bx + nx, bz + nz], [bx - nx, bz - nz], [ax - nx, az - nz], [ax + nx, az + nz]]], PARK_Y + 0.035, '#f2efe6');
      }
    }
    const onEdge = (q) => q[0] <= 0.01 || q[1] <= 0.01 || q[0] >= E - 0.01 || q[1] >= E - 0.01;
    if (!real) for (const r of sorted) {
      rm.part('simple:' + (r.p.class || 'via'));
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
  } else if (flatBridges) {
    // pontes dos blocos distantes: faixa reta entre as cabeceiras (por cima do leito rebaixado)
    const bm = new Mesh(true), major = lod.roads === 'major';
    bm.part('flatbridge');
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

  stage(id, 'água e mapa das vias');
  // ---- camada "Mapa das vias" (depuração): o dado de origem das ruas realistas — os eixos da camada
  // transportation do tile vetorial, como vêm — desenhado por cima do 3D. Fita na cor do tipo, quadrado escuro em
  // cada vértice do dado e seta a cada 15 m nas vias de mão única (no sentido do fluxo).
  if (opts?.roadMap && lod.roads === 'mesh') {
    const dm = new Mesh(true), HW = 0.35, UPY = 0.6, cV = L('#101010');
    dm.part('roadmap');
    const DC = { motorway: '#e02020', trunk: '#e02020', primary: '#ff8c1a', secondary: '#ffd21a', tertiary: '#ffffff', minor: '#ffffff', service: '#9a9a9a', track: '#9a7a50', path: '#9a7a50' };
    const P = (x, z) => [x, gh(x, z) + UPY, z];
    const poly = (pts, c) => { const i = dm.v(...P(pts[0][0], pts[0][1]), 0, 1, 0, c); for (let k = 1; k < pts.length; k++) dm.v(...P(pts[k][0], pts[k][1]), 0, 1, 0, c); for (let k = 1; k < pts.length - 1; k++) dm.tri(i, i + k, i + k + 1, 0, 1, 0); };
    const marks = [];
    for (const ft of trans) {
      if (ft.type !== 2) continue;
      const p = ft.props, rail = p.class === 'rail' || p.class === 'transit';
      const c = L(p.brunnel === 'tunnel' ? '#00c8ff' : p.brunnel === 'bridge' ? '#ff30d0' : rail ? '#7030c0' : p.ramp ? '#30d040' : DC[p.class] || '#606060');
      const ow = p.oneway === 1 || p.oneway === -1 ? p.oneway : 0;
      for (const r of ft.geom) {
        let acc = 0;
        for (let i = 0; i < r.length; i++) {
          const ax = r[i][0] * m, az = r[i][1] * m;
          if (ax >= 0 && ax <= S && az >= 0 && az <= S) marks.push([ax, az, i === 0 || i === r.length - 1 ? 0.9 : 0.5]);
          if (i === r.length - 1) break;
          const dx = r[i + 1][0] * m - ax, dz = r[i + 1][1] * m - az, len = Math.hypot(dx, dz);
          if (len < 1e-3) continue;
          // recorte do trecho no bloco (Liang–Barsky)
          let t0 = 0, t1 = 1;
          for (const [pp, qq] of [[-dx, ax], [dx, S - ax], [-dz, az], [dz, S - az]]) {
            if (pp === 0) { if (qq < 0) t0 = 2; continue; }
            const t = qq / pp; if (pp < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
          }
          if (t0 < t1) {
            const ux = dx / len, uz = dz / len, nx = -uz * HW, nz = ux * HW, ns = Math.max(1, Math.ceil(((t1 - t0) * len) / 10));
            for (let s = 0; s < ns; s++) {
              const a = t0 + ((t1 - t0) * s) / ns, b = t0 + ((t1 - t0) * (s + 1)) / ns, x0 = ax + dx * a, z0 = az + dz * a, x1 = ax + dx * b, z1 = az + dz * b;
              poly([[x0 + nx, z0 + nz], [x1 + nx, z1 + nz], [x1 - nx, z1 - nz], [x0 - nx, z0 - nz]], c);
            }
            if (ow) for (let d = 15 - (acc % 15); d < len; d += 15) {
              const t = d / len; if (t < t0 || t > t1) continue;
              const x = ax + dx * t, z = az + dz * t, fx = ux * ow, fz = uz * ow;
              poly([[x + fx * 1.6, z + fz * 1.6], [x - fx * 1.2 - fz * 1.3, z - fz * 1.2 + fx * 1.3], [x - fx * 1.2 + fz * 1.3, z - fz * 1.2 - fx * 1.3]], c);
            }
          }
          acc += len;
        }
      }
    }
    for (const [x, z, h] of marks) poly([[x - h, z - h], [x + h, z - h], [x + h, z + h], [x - h, z + h]], cV); // vértices por cima das fitas
    if (dm.i.length) result.dbg = dm.out(transfer);
  }

  // ---- água: superfície plana no nível da margem
  if (water) {
    const wm = new Mesh(true), col = L(COL.water), ext = water.ext;
    wm.part('water');
    const toM = (q) => [((q[0] / ext) * f - ox) * S, ((q[1] / ext) * f - oy) * S];
    const lvl = (poly, xm, zm) => water.level(poly, ((xm / S + ox) / f) * ext, ((zm / S + oy) / f) * ext);
    for (const poly of water.polys) {
      const bx0 = ((poly.x0 / ext) * f - ox) * S, bx1 = ((poly.x1 / ext) * f - ox) * S, bz0 = ((poly.y0 / ext) * f - oy) * S, bz1 = ((poly.y1 / ext) * f - oy) * S;
      if (bx1 <= 0 || bz1 <= 0 || bx0 >= S || bz0 >= S) continue;
      for (const pc of polygons(poly.rings)) {
        const flat = [], holes = [];
        for (const r of [pc.outer, ...pc.holes]) {
          if (r !== pc.outer) holes.push(flat.length / 2);
          for (let k = 0; k < r.length - 1; k++) flat.push(...toM(r[k]));
        }
        const tris = earcut(flat, holes.length ? holes : null);
        const put = (P) => {
          if (P.length < 3) return;
          const b0 = wm.p.length / 3;
          for (const q of P) wm.v(q[0], lvl(poly, q[0], q[1]), q[1], 0, 1, 0, col);
          for (let k = 1; k < P.length - 1; k++) wm.tri(b0, b0 + k, b0 + k + 1, 0, 1, 0);
        };
        for (let t = 0; t < tris.length; t += 3) {
          const T = [tris[t], tris[t + 1], tris[t + 2]].map((i) => [flat[i * 2], flat[i * 2 + 1]]);
          // água parada: um plano só (basta recortar no bloco); rio: pedaços por célula para o nível acompanhar o curso
          const c = poly.S ? d : S;
          const i0 = Math.max(0, Math.floor(Math.min(T[0][0], T[1][0], T[2][0]) / c)), i1 = Math.min(Math.ceil(S / c) - 1, Math.floor(Math.max(T[0][0], T[1][0], T[2][0]) / c));
          const j0 = Math.max(0, Math.floor(Math.min(T[0][1], T[1][1], T[2][1]) / c)), j1 = Math.min(Math.ceil(S / c) - 1, Math.floor(Math.max(T[0][1], T[1][1], T[2][1]) / c));
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
            let P = T;
            P = clipHalf(P, 1, 0, -i * c); P = clipHalf(P, 0, 1, -j * c);
            P = clipHalf(P, -1, 0, (i + 1) * c); P = clipHalf(P, 0, -1, (j + 1) * c);
            put(P);
          }
        }
      }
    }
    result.water = wm.out(transfer);
  }

  stage(id, 'prédios em 3D');
  // ---- prédios em 3D
  if (blds.length) {
    // janelas (camada "Janelas à noite"): por vértice [u, v, semente do prédio, tipo]. u conta vãos ao longo da
    // parede e v conta andares a partir do chão, sempre números inteiros de ponta a ponta — a grade cabe
    // exatamente na largura de cada parede e na altura do prédio. tipo: 0 sem janela, 1 residencial, 2 torre.
    const full = lod.bld === 'full';
    // Os prédios saem em várias malhas (result.blds), para as sombras custarem menos:
    // - bloco z16: 2×2 pedaços (~280 m) pelo centro do prédio. Cada cascata de sombra só redesenha os pedaços que
    //   a caixa dela pega (a de perto tem ~80 m de lado na rua), não o bloco de 560 m inteiro.
    // - blocos mais longe: os baixos (< BLD_CAST m) numa malha que não faz sombra; de longe ela nem aparece.
    const buckets = new Map();
    const bucket = (b) => {
      const k = full ? (b.cx >= E / 2 ? 1 : 0) + (b.cy >= E / 2 ? 2 : 0) : b.h - b.mh >= BLD_CAST ? 0 : 4;
      let B = buckets.get(k);
      if (!B) buckets.set(k, (B = { bm: new Mesh(true), win: [], arc: [], cast: k < 4 }));
      return B;
    };
    // camada "Arquitetura procedural": o prédio sai do gerador de estilos (archi.js) no lugar da caixa extrudada
    // e o lote da frente (lots.js): acesso de carro / rampa, caminho, degraus, muro, jardim — só no detalhe máximo
    if (opts?.archi && full) lotOut = { mesh: new Mesh(true), garden: [], trees: [], cars: [], holes: [], fences: [] };
    const AR = opts?.archi ? archiSetup({ P: opts.archi, earcut, blds, m, E, gh, full, z, x, y, roads: roadsList, landuse: feats('landuse'),
      lot: lotOut, lotCfg: { sidewalk: !!(opts?.sidewalk && pm), parking: !!opts?.parking } }) : null;
    if (AR?.lot) lotAR = AR; else lotOut = null;
    // paredes para colisão (modo dirigir livre, life/sim.js): cada lado do contorno [x0, z0, x1, z1, pé, topo] em m do bloco
    const WL = [];
    for (const b of blds) {
      const rings = [b.poly.outer, ...b.poly.holes];
      let gmin = Infinity, gsum = 0; const o = b.poly.outer;
      for (let k = 0; k < o.length - 1; k++) { const g = gh(o[k][0] * m, o[k][1] * m); if (g < gmin) gmin = g; gsum += g; }
      const gavg = gsum / Math.max(1, o.length - 1), yt = gavg + b.h, yb = b.mh > 0 ? gavg + b.mh : gmin - 1.2;
      for (const r of rings) for (let k = 0; k < r.length - 1; k++) WL.push(r[k][0] * m, r[k][1] * m, r[k + 1][0] * m, r[k + 1][1] * m, yb, yt);
    }
    if (WL.length) { result.walls = new Float32Array(WL); transfer.push(result.walls.buffer); }
    for (const b of blds) {
      if (AR) { archiBuilding(AR, b, bucket(b)); continue; }
      const { bm, win } = bucket(b);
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
      // prédio fino (largura média < 7 m, ou muito mais alto que largo: chaminé, torre de antena, muro) fica sem janelas
      let wPer = 0;
      for (let k = 1; k < outer.length; k++) wPer += Math.hypot(outer[k][0] - outer[k - 1][0], outer[k][1] - outer[k - 1][1]);
      const wWide = (4 * area) / Math.max(wPer, 1e-3); // lado do quadrado equivalente; num retângulo comprido ≈ 2 × o lado menor
      const wH = top - gavg, wKind = wH < 2.6 || wWide < 7 || wH > wWide * 6 ? 0 : b.h >= 30 ? 2 : 1;
      const wFloor = wH / Math.max(1, Math.round(wH / 3.1)), wSeed = (hsh % 1000) / 1000, wBay = wKind === 2 ? 3.4 : 2.8;
      // paredes
      bm.part('bld:wall');
      for (const r of rings) {
        for (let k = 0; k < r.length - 1; k++) {
          const [x0, z0] = r[k], [x1, z1] = r[k + 1];
          const len = Math.hypot(x1 - x0, z1 - z0);
          if (len < 0.05) continue;
          const nx = (z1 - z0) / len, nz = -(x1 - x0) / len; // para fora (lado direito no sentido do anel)
          const nb = len < 1.8 ? 0 : Math.max(1, Math.round(len / wBay)), wk = nb ? wKind : 0;
          const quad = (ya, yb2, ca, cb) => {
            const va = (ya - gavg) / wFloor, vb = (yb2 - gavg) / wFloor;
            win.push(0, va, wSeed, wk, nb, va, wSeed, wk, nb, vb, wSeed, wk, 0, vb, wSeed, wk);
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
      bm.part('bld:roof');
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
        for (let k = 0; k < flat.length; k += 2) { bm.v(flat[k], yy, flat[k + 1], 0, ny, 0, cc); win.push(0, 0, 0, 0); }
        for (let k = 0; k < tris.length; k += 3) bm.tri(i0 + tris[k], i0 + tris[k + 1], i0 + tris[k + 2], 0, ny, 0);
      }
    }
    result.blds = [];
    for (const B of buckets.values()) {
      const o = B.bm.out(transfer);
      if (!o) continue;
      o.win = new Float32Array(B.win); transfer.push(o.win.buffer);
      if (AR) { o.arc = new Float32Array(B.arc); transfer.push(o.arc.buffer); }
      o.cast = B.cast;
      result.blds.push(o);
    }
    if (!result.blds.length) result.blds = null;
  }


  stage(id, 'árvores');
  // ---- árvores (parques e matas), longe de ruas, prédios e água
  // Com "Vegetação (satélite)" ligada (z14+), a foto decide onde há copa, gramado, terra e trilha; as árvores
  // avulsas ficam só como reserva quando a foto falha.
  const satVeg = opts?.satVeg && z >= 14;
  let vegDone = false;
  if (lod.trees || satVeg) {
    const MS = satVeg ? 512 : 256, mk = new OffscreenCanvas(MS, MS), mc = mk.getContext('2d', { willReadFrequently: true });
    const s2 = MS / E;
    mc.setTransform(s2, 0, 0, s2, 0, 0);
    const mpath = (geom) => { mc.beginPath(); for (const r of geom) { mc.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) mc.lineTo(r[i][0], r[i][1]); } };
    const area = (name, pick) => { for (const ft of feats(name)) { if (ft.type !== 3) continue; const c = pick(ft.props); if (c) { mc.fillStyle = c; mpath(ft.geom); mc.fill(); } } };
    area('landcover', (p) => (p.class === 'wood' ? 'rgb(255,0,0)' : p.class === 'grass' && (p.subclass === 'park' || p.subclass === 'garden') ? 'rgb(70,0,0)' : null));
    area('park', (p) => (p.class === 'park' ? 'rgb(110,0,0)' : null));
    area('landuse', (p) => (p.class === 'cemetery' ? 'rgb(60,0,0)' : null));
    mc.fillStyle = mc.strokeStyle = 'rgb(0,255,0)'; mc.lineCap = 'round';
    area('water', () => 'rgb(0,255,0)');
    aeroPath(mc, AERO_CLEAR); mc.fill(); parkFill(mc); // aeroporto e piso de estacionamento: sem árvore
    area('landuse', (p) => (p.class === 'pitch' || p.class === 'playground' || p.class === 'track' ? 'rgb(0,255,0)' : null));
    for (const r of roadsList) { mc.lineWidth = ((r.w ?? 3) + 3) / m; mpath(r.geom); mc.stroke(); }
    mc.beginPath();
    for (const b of blds) { const o = b.poly.outer; mc.moveTo(o[0][0], o[0][1]); for (let i = 1; i < o.length; i++) mc.lineTo(o[i][0], o[i][1]); }
    mc.lineWidth = 2 / m; mc.fill(); mc.stroke();
    const img = mc.getImageData(0, 0, MS, MS).data;
    if (satVeg) {
      const green = new Uint8Array(MS * MS);
      let any = 0;
      for (let i = 0; i < MS * MS; i++) {
        const R = img[i * 4], G = img[i * 4 + 1];
        green[i] = G > 40 || R < 30 || (sand && sand[i]) || (pm && pm.dist((((i % MS) + 0.5) / MS) * S, ((Math.floor(i / MS) + 0.5) / MS) * S) < 1.5) ? 0 : R > 200 ? 2 : 1;
        if (green[i]) any++;
      }
      if (any > MS * MS * 0.005) {
        const sat = await getSat();
        const cls = sat && sat.W === MS ? classify(sat, green) : null;
        if (cls) {
          const gi = groundPaint(cls, green, bio.ground || VEG_PAL), gc = new OffscreenCanvas(MS, MS);
          gc.getContext('2d').putImageData(gi, 0, 0);
          ctx.drawImage(gc, 0, 0, E, E);
          const cm = new Mesh();
          cm.part('canopy');
          const tr = canopyMesh(cls, S, z >= 16 ? 3 : z === 15 ? 6 : 12, gh, (xm, zm) => green[Math.min(MS - 1, Math.floor((zm / S) * MS)) * MS + Math.min(MS - 1, Math.floor((xm / S) * MS))] === 2, cm, x * S, y * S, z >= 16, bio.canopy);
          result.canopy = cm.out(transfer);
          if (result.canopy) {   // altura sobre o chão por vértice (desenho dos troncos no lado da mata)
            const p = result.canopy.pos, ah = new Float32Array(p.length / 3);
            for (let i = 0; i < ah.length; i++) ah[i] = p[i * 3 + 1] - gh(p[i * 3], p[i * 3 + 2]);
            result.canopy.ah = ah; transfer.push(ah.buffer);
          }
          if (tr.length) { result.trunks = new Float32Array(tr); transfer.push(result.trunks.buffer); }
          if (lod.trees) {
            const gAt = (xm, zm) => green[Math.min(MS - 1, Math.floor((zm / S) * MS)) * MS + Math.min(MS - 1, Math.floor((xm / S) * MS))];
            const st = kindTrees(singleTrees(cls, S, gh), (xm, zm) => (gAt(xm, zm) === 2 ? 'wood' : 'park'));
            if (st.length) { result.trees = new Float32Array(st); transfer.push(result.trees.buffer); }
            // plantas baixas das áreas verdes: canteiros, moitas e sub-bosque, alternando as espécies do bioma
            const gp = greenPlants(green, cls.tree, cls.core, MS, S, gh, bio, x * S, y * S, true);
            if (gp.length) greenShrubs = gp;
          }
          vegDone = true;
        }
      }
    }
  }
  if (lod.trees && !vegDone) {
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
    aeroPath(mc, AERO_CLEAR); mc.fill(); parkFill(mc); // aeroporto e piso de estacionamento: sem árvore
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
        if (G > 40 || R < 30 || sandAt(tx, tz)) { rand(); continue; }
        const prob = R > 200 ? 0.72 : R > 90 ? 0.2 : 0.12;
        if (rand() > prob) continue;
        const wx = tx + x * S, wz = tz + y * S, kind = treeKind(bio, R > 200 ? 'wood' : 'park', wx, wz);
        out.push(tx, gh(tx, tz), tz, treeScale(bio, kind, wx, wz), packKind(kind, rand()));
      }
    }
    if (out.length) { result.trees = new Float32Array(out); transfer.push(result.trees.buffer); }
    // plantas baixas: a mata do mapa vale como copa (sem foto)
    const green = new Uint8Array(MS * MS);
    for (let i = 0; i < MS * MS; i++) {
      const R = img[i * 4], G = img[i * 4 + 1];
      green[i] = G > 40 || R < 30 || sandAt((((i % MS) + 0.5) / MS) * S, ((Math.floor(i / MS) + 0.5) / MS) * S) ? 0 : R > 200 ? 2 : 1;
    }
    const gp = greenPlants(green, null, null, MS, S, gh, bio, x * S, y * S, true);
    if (gp.length) greenShrubs = gp;
  }

  // plantas do chão livre (camada "Gramados pela foto") somam às árvores das áreas verdes
  if (freeTrees) { const t = result.trees ? [...result.trees, ...freeTrees] : freeTrees; result.trees = new Float32Array(t); transfer.push(result.trees.buffer); }
  if (freeShrubs || greenShrubs) { result.shrubs = new Float32Array([...(freeShrubs || []), ...(greenShrubs || [])]); transfer.push(result.shrubs.buffer); }
  // nenhuma planta no asfalto: árvore a ≥ 1,5 m da pista e arbusto a ≥ 0,8 m, no lugar livre mais perto (até 8 m);
  // tronco de copa fica embaixo da copa dele (sai se cai na pista)
  if (pm) for (const [k, clear, R] of [['trees', 1.5, 8], ['shrubs', 0.8, 8], ['trunks', 1, 0]]) {
    if (!result[k]) continue;
    const a = offPave(pm, result[k], 5, clear, R, gh);
    if (a.length === result[k].length && a.every((v, i) => v === result[k][i])) continue;
    if (!a.length) { delete result[k]; continue; }
    result[k] = new Float32Array(a); transfer.push(result[k].buffer);
  }
  // lotes: a árvore do jardim da frente entra; nenhuma planta no piso da garagem, do caminho ou dos degraus
  if (lotAR) {
    if (lod.trees && lotOut.trees.length) {
      const lt = [];
      for (let i = 0; i < lotOut.trees.length; i += 3) {
        const tx = lotOut.trees[i], tz = lotOut.trees[i + 1], wx = tx + x * S, wz = tz + y * S, kind = treeKind(bio, 'park', wx, wz);
        lt.push(tx, gh(tx, tz), tz, treeScale(bio, kind, wx, wz) * 0.85, packKind(kind, lotOut.trees[i + 2]));
      }
      result.trees = new Float32Array(result.trees ? [...result.trees, ...lt] : lt); transfer.push(result.trees.buffer);
    }
    for (const k of ['trees', 'shrubs', 'trunks']) {
      if (!result[k]) continue;
      const a = lotsFilter(lotAR, result[k], 5, false);
      if (a === result[k]) continue;
      if (!a.length) { delete result[k]; continue; }
      result[k] = new Float32Array(a); transfer.push(result[k].buffer);
    }
  }

  // CALÇADA (camada "Calçada", opts.sidewalk): faixa de concreto de 2 m na borda do asfalto, pintada no chão, com
  // buraco em volta das árvores (engine/sidewalk.js). Malha própria (result.walk), desenhada com matWalk (world.js).
  if (opts?.sidewalk && pm) {
    stage(id, 'calçada');
    const sat = await getSat();
    const mpath = (c, geom) => { c.beginPath(); for (const r of geom) { c.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) c.lineTo(r[i][0], r[i][1]); } };
    const wm = new Mesh(true);
    const garden = sidewalk({ zoneAt: zone?.at ?? null,
      D: pm.D, R: pm.R, cs: pm.cs, S, m, gh, gn, sat, mesh: wm, col: L('#bcb8af'),
      trees: [result.trees, result.trunks],
      drawBlock: (c) => {
        for (const ft of feats('water')) if (ft.type === 3 && ft.props.brunnel !== 'tunnel') { mpath(c, ft.geom); c.fill(); }
        for (const ft of bldF) if (ft.type === 3) { mpath(c, ft.geom); c.fill(); }
        parkFill(c); aeroPath(c); c.fill();
      },
      drawExcl: (c) => {   // vias sem calçada: expressa, alça, serviço, trilha
        let any = false;
        for (const r of roadsList) {
          if (r.rail || !(NO_WALK.has(r.key) || r.p.ramp) || r.p.brunnel === 'bridge' || r.p.brunnel === 'tunnel') continue;
          c.lineWidth = r.w / m; mpath(c, r.geom); c.stroke(); any = true;
        }
        return any;
      },
    });
    if (!wm.empty) result.walk = wm.out(transfer);
    if (garden.length) { result.garden = new Float32Array(garden); transfer.push(result.garden.buffer); }   // jardim na frente dos lotes
  }
  // LOTES (lots.js): chão pintado do lote (malha própria, matWalk, fica com a calçada desligada), plantas do jardim
  // no lugar das da calçada que caíam dentro do lote, e o furo da rampa da garagem no chão
  if (lotAR) {
    if (!lotOut.mesh.empty) result.lot = lotOut.mesh.out(transfer);
    const g0 = result.garden ? lotsFilter(lotAR, result.garden, 6, true) : [];
    if (lotOut.garden.length || g0 !== result.garden) {
      const g = new Float32Array(g0.length + lotOut.garden.length);
      g.set(g0); g.set(lotOut.garden, g0.length);
      if (g.length) { result.garden = g; transfer.push(g.buffer); } else delete result.garden;
    }
    if (lotOut.holes.length) {
      ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = '#000';
      for (const h of lotOut.holes) { path([h]); ctx.fill(); }
      ctx.restore();
      result.holes = true;
    }
    if (lotOut.cars.length) parkCars = parkCars ? [...parkCars, ...lotOut.cars] : lotOut.cars;
    if (lotOut.fences.length) { const w = new Float32Array((result.walls ? result.walls.length : 0) + lotOut.fences.length); if (result.walls) w.set(result.walls); w.set(lotOut.fences, w.length - lotOut.fences.length); result.walls = w; transfer.push(w.buffer); }   // muros e cercas dos lotes: colisão, com os prédios
  }

  // furo da trincheira dos túneis (o chão some ali; os muros de contenção fecham as bordas)
  if (real?.holes.length) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'butt'; ctx.lineJoin = 'round'; ctx.strokeStyle = ctx.fillStyle = '#000';
    for (const h of real.holes) {
      if (h.poly) { path([h.poly]); ctx.fill(); continue; } // cantos e pontas arredondadas das pistas
      if (h.pts.length < 2) continue;
      ctx.lineWidth = h.hw * 2; path([h.pts]); ctx.stroke();
    }
    ctx.restore();
    result.holes = true;
  }
  if (real?.net) netArr = real.net;
  if (netArr) {
    // PONTOS DE ÔNIBUS do mapa (poi bus/bus_stop) que caem NESTE bloco (o tile repete na margem os dos vizinhos):
    // vão no fim da rede como pedaços de 1 vértice, classe 20 — o trânsito prende cada um à via e ao sentido
    const st = [];
    for (const p of feats('poi')) {
      if (p.type !== 1 || p.props.class !== 'bus' || p.props.subclass !== 'bus_stop') continue;
      const q = p.geom[0][0];
      if (q[0] >= 0 && q[0] < E && q[1] >= 0 && q[1] < E) st.push(1, 20, 0, 0, 0, 0, 0, 0, q[0] * m, 0, q[1] * m, 1, 1, 0, 0);
    }
    if (st.length) { const a = new Float32Array(netArr.length + st.length); a.set(netArr); a.set(st, netArr.length); netArr = a; }
  }
  if (netArr) { result.net = netArr; transfer.push(result.net.buffer); } // camada "Vida": eixos das vias
  // camada "Carros estacionados": [x, y, z, rumo, nx, nz, tipo, ordem] por carro, em cima do piso do
  // estacionamento ou, na faixa de estacionamento da rua, do pavimento (a cota já vem da pista)
  const street = real?.curb?.length ? streetCars(real.curb, hash2(x, y)) : [];
  if (parkCars?.length || street.length) {
    const nl = parkCars ? parkCars.length / 5 : 0, a = new Float32Array((nl + street.length / 8) * 8);
    a.set(street, nl * 8);
    for (let i = 0, o = 0; i < nl * 5; i += 5, o += 8) {
      const n = gn(parkCars[i], parkCars[i + 1]);
      a[o] = parkCars[i]; a[o + 1] = gh(parkCars[i], parkCars[i + 1]) + PARK_Y; a[o + 2] = parkCars[i + 1]; a[o + 3] = parkCars[i + 2];
      a[o + 4] = n[0]; a[o + 5] = n[2]; a[o + 6] = parkCars[i + 3]; a[o + 7] = parkCars[i + 4];
    }
    result.parked = a; transfer.push(a.buffer);
  }
  stage(id, 'iluminação');
  // ---- camada "Iluminação pública" (engine/lighting.js): postes [x, y, z, ax, az, tipo, H, nx, nz] e fios
  // [x0, y0, z0, x1, y1, z1, tipo, H, ax0, az0, ax1, az1, v0, v1] (y = chão no pé de cada apoio; (ax, az) = braço do
  // poste em cada ponta e v = rede vertical nele, só no fio de rua), em metros do bloco
  if (opts?.lighting && lod.trees) {
    const TM = S * f, X0 = ox * S, Z0 = oy * S, n = 2 ** mz;
    const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (py + 0.5)) / n))) * 180 / Math.PI, lng = ((px + 0.5) / n) * 360 - 180;
    const over = overhead(lat, lng, power?.poles || 0);
    // ponto do tile do Overture -> metros do tile do mapa
    const fb = power ? 2 ** (mz - power.z) : 1, pk = power ? fb / power.extent : 0;
    const toTile = (q) => [(q[0] * pk - (px - power.x * fb)) * TM, (q[1] * pk - (py - power.y * fb)) * TM];
    const lm = lightModel(`${mz}/${px}/${py}/${skip}/${opts.overture ? 1 : 0}/${Math.round(TM)}`, () => {
      const lamps = [];
      if (power) for (const q of power.lamps) { const t = toTile(q); if (t[0] > -20 && t[0] < TM + 20 && t[1] > -20 && t[1] < TM + 20) lamps.push(t); }
      const tr = layers.transportation, bl = layers.building;
      return streetLights({ transportation: tr, building: bl, k: TM / (tr?.extent || E), kb: TM / (bl?.extent || E), lamps, over, left: regionOf(lat, lng).left });
    });
    // chão fora do bloco (a outra ponta de um fio): o do bloco na borda + o desnível do relevo dali até o ponto
    const dz = Math.min(z, DEM_MAX), ds = (2 ** dz * 256) / 2 ** z;
    const dem = await demSampler(dz, (x - 1) * ds - 0.5, (y - 1) * ds - 0.5, (x + 2) * ds + 0.5, (y + 2) * ds + 0.5), demAt = (xm, zm) => dem((x + Math.min(2, Math.max(-1, xm / S))) * ds - 0.5, (y + Math.min(2, Math.max(-1, zm / S))) * ds - 0.5); // vão de transmissão mais longo que isso: relevo da borda do que foi lido
    const ghFar = (xm, zm) => {
      const cx = Math.min(S, Math.max(0, xm)), cz = Math.min(S, Math.max(0, zm));
      return cx === xm && cz === zm ? gh(xm, zm) : gh(cx, cz) + demAt(xm, zm) - demAt(cx, cz);
    };
    const P = [], Wr = [];
    const post = (xm, zm, ax, az, type, h) => { const nn = gn(xm, zm); P.push(xm, gh(xm, zm), zm, ax, az, type, h, nn[0], nn[2]); };
    const wire = (x0, z0, x1, z1, type, h, a0x = 0, a0z = 0, a1x = 0, a1z = 0, v0 = 0, v1 = 0) => Wr.push(x0, ghFar(x0, z0), z0, x1, ghFar(x1, z1), z1, type, h, a0x, a0z, a1x, a1z, v0, v1);
    // poste no asfalto vai para o lugar livre mais perto (a ≥ 0,4 m da pista, até 6 m); sem lugar, sai com os
    // fios dele. Só os apoios deste bloco: o do vizinho fica onde o vizinho o põe.
    const moved = new Map();
    const place = (xm, zm) => {
      if (!pm || xm < 0 || zm < 0 || xm >= S || zm >= S) return [xm, zm];
      const k = xm + ',' + zm;
      if (!moved.has(k)) moved.set(k, pm.free(xm, zm, 0.4, 6));
      return moved.get(k);
    };
    const A = lm.posts, own = (i) => A[i * 6] >= X0 && A[i * 6] < X0 + S && A[i * 6 + 1] >= Z0 && A[i * 6 + 1] < Z0 + S;
    for (let i = 0; i < A.length / 6; i++) if (own(i)) { const q = place(A[i * 6] - X0, A[i * 6 + 1] - Z0); if (q) post(q[0], q[1], A[i * 6 + 2], A[i * 6 + 3], A[i * 6 + 4], A[i * 6 + 5]); }
    for (let s = 0; s < lm.spans.length; s += 2) {
      const i = lm.spans[s], j = lm.spans[s + 1];
      if (!own(i)) continue;
      const a = place(A[i * 6] - X0, A[i * 6 + 1] - Z0), b = place(A[j * 6] - X0, A[j * 6 + 1] - Z0);
      if (a && b) wire(a[0], a[1], b[0], b[1], WIRE.STREET, POLE_H, A[i * 6 + 2], A[i * 6 + 3], A[j * 6 + 2], A[j * 6 + 3], level(A[i * 6 + 4]), level(A[j * 6 + 4]));
    }
    if (power?.lines.length) {
      const g = powerGrid({ lines: power.lines, extent: power.extent, S, map: (q) => { const t = toTile(q); return [t[0] - X0, t[1] - Z0]; } });
      for (let i = 0; i < g.posts.length; i += 6) { const q = place(g.posts[i], g.posts[i + 1]); if (q) post(q[0], q[1], g.posts[i + 2], g.posts[i + 3], g.posts[i + 4], g.posts[i + 5]); }
      for (let i = 0; i < g.wires.length; i += 6) {
        const a = place(g.wires[i], g.wires[i + 1]), b = place(g.wires[i + 2], g.wires[i + 3]);
        if (a && b) wire(a[0], a[1], b[0], b[1], g.wires[i + 4], g.wires[i + 5]);
      }
    }
    if (P.length) { result.lights = new Float32Array(P); transfer.push(result.lights.buffer); }
    if (Wr.length) { result.wires = new Float32Array(Wr); transfer.push(result.wires.buffer); }
  }
  let texBlob = null; // pixels da textura do chão, para guardar o bloco em disco (crus: codificar PNG leva ~1 s)
  if (disk) try { texBlob = ctx.getImageData(0, 0, cv.width, cv.height); } catch { /* sem leitura: não guarda */ }
  result.tex = cv.transferToImageBitmap();
  transfer.push(result.tex);
  return { result, transfer, texBlob };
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
      stage(msg.id, 'dados');
      // bloco já montado antes (mesmo código, mesmas opções) volta do disco
      const key = msg.opts?.disk === false ? null : await chunkKey(import.meta.url, msg), hit = key && await loadChunk(key);
      if (hit) { self.postMessage({ type: 'chunk', id: msg.id, ok: true, disk: true, ...hit.result }, hit.transfer); return; }
      const s0 = soft.n, { result, transfer, texBlob } = await buildChunk(msg, !!key);
      if (key && texBlob && soft.n === s0) await saveChunk(key, result, texBlob); // montado com dado faltando não é guardado
      self.postMessage({ type: 'chunk', id: msg.id, ok: true, soft: soft.n - s0, ...result }, transfer);
    } else if (msg.type === 'height') {
      self.postMessage({ type: 'height', id: msg.id, ok: true, h: await heightAt(msg.lng, msg.lat) });
    }
  } catch (err) {
    self.postMessage({ type: msg.type, id: msg.id, ok: false, error: String(err?.stack || err) });
  } finally {
    if (msg.type === 'chunk') stageEnd(msg.id, `${msg.z}/${msg.x}/${msg.y}`);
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
