// Chão da área montada: pistas, calçadas, meio-fio e o miolo das quadras numa só superfície
// contínua, sem sobras nem buracos nas esquinas.
//
// Como funciona: numa grade de CELL metros calculamos campos de distância às vias:
//   R < 0  → pista (com o meio-fio das esquinas arredondado, raio FILLET);
//   W < 0  → calçada (toda via de carro tem calçada dos dois lados; caminhos de pedestre
//            viram piso de calçada);
//   resto  → quadra (lotes, quintais, praças).
// Cada célula da grade é recortada pelas curvas R = 0 e W = 0 (interpolação linear), o que dá
// bordas retas/curvas precisas; células inteiras são agrupadas em blocos maiores.
// O meio-fio (parede + capa + sarjeta) e os muros dos lotes saem das mesmas curvas.
//
// Antes disso, a largura de cada rua é ajustada aos prédios do OSM (rua estreita no centro
// velho fica estreita) e os prédios que ainda sobrarem dentro da calçada são empurrados
// para o alinhamento (ver pushRing).
import * as THREE from 'three';
import { texture, textureMean } from './textures.js';
import { pavedMaterial } from './pavement.js';
import { asphaltMaterial } from './asphalt.js';

export const CURB = 0.15;        // altura do meio-fio
export const ROAD_LIFT = 0.2;    // pista acima do terreno
const BLOCK_LIFT = ROAD_LIFT + CURB; // quadra no nível da calçada
const CELL = 1.5;                // m
const MACRO = 8;                 // células por bloco agrupado
const FILLET = 3.5;              // raio do meio-fio nas esquinas
const COS_DIFF = Math.cos((25 * Math.PI) / 180);
const FAR = 60;                  // "infinito" dos campos (mantém a interpolação finita)
const MIN_SW = 1.2;              // calçada mínima
const LOT_LEN = 10;              // m de frente de lote (cada lote tem o seu piso; ver pavement.js)
const DROP = 0.85;               // quanto do meio-fio some no rebaixamento (sobra ~2 cm)
const RAMP_D = 1.1;              // profundidade da rampa (m, a partir do meio-fio)
const frac = (v) => v - Math.floor(v);

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const hash2 = (a, b) => {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** Material com textura fotográfica (UV em metros) tingida até a cor pedida. */
export function texturedMaterial(name, color, offset = 0, roughness = 0.95, extra = {}) {
  const { map, normalMap } = texture(name);
  const want = new THREE.Color(color), m = textureMean(name);
  return new THREE.MeshStandardMaterial({
    map, normalMap, normalScale: new THREE.Vector2(0.7, 0.7), roughness, metalness: 0,
    color: new THREE.Color(Math.min(2.5, want.r / m.r), Math.min(2.5, want.g / m.g), Math.min(2.5, want.b / m.b)),
    side: THREE.DoubleSide, polygonOffset: offset !== 0, polygonOffsetFactor: offset, polygonOffsetUnits: offset * 2,
    ...extra,
  });
}

// ------------------------------------------------------------------ grade
/**
 * Grade da área (vértices a cada CELL m, quadrado de lado 2·radius) com o relevo e as máscaras
 * de prédios, água e parques.
 */
// lotRings: contornos das casas (térreas, sem loja): só na frente delas sai muro
export function makeGrid(radius, terrainAt, { buildingRings = [], lotRings = [], water = [], parks = [], coast = [], rivers = [] } = {}) {
  const NC = Math.ceil((2 * radius + 2 * CELL) / CELL / MACRO) * MACRO; // células por lado
  const NV = NC + 1;
  const X0 = -(NC * CELL) / 2;
  const T = new Float32Array(NV * NV);
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NV; i++) T[j * NV + i] = terrainAt(X0 + i * CELL, X0 + j * CELL) ?? 0;
  }
  const grid = { radius, NC, NV, X0, T, terrainAt };
  grid.bmask = new Uint8Array(NV * NV);
  for (const r of buildingRings) rasterLines(grid, grid.bmask, [r], true);
  grid.hmask = new Uint8Array(NV * NV);
  for (const r of lotRings) rasterLines(grid, grid.hmask, [r], true);
  grid.water = new Uint8Array(NV * NV);
  for (const lines of water) rasterLines(grid, grid.water, lines, false);
  for (const { line, width } of rivers) rasterBuffer(grid, grid.water, line, width / 2);
  rasterSea(grid, coast);
  grid.park = new Uint8Array(NV * NV);
  for (const lines of parks) rasterLines(grid, grid.park, lines, false);
  return grid;
}

/** Marca (par/ímpar) os vértices dentro do polígono formado pelas linhas de um elemento. */
function rasterLines(grid, mask, lines, close) {
  const { NV, X0 } = grid;
  const edges = [];
  let y0 = Infinity, y1 = -Infinity;
  for (const l of lines) {
    if (!l || l.length < 2) continue;
    const n = l.length;
    for (let k = 1; k < n + (close ? 1 : 0); k++) {
      const a = l[k - 1], b = l[k % n];
      edges.push(a[0], a[1], b[0], b[1]);
      y0 = Math.min(y0, a[1], b[1]); y1 = Math.max(y1, a[1], b[1]);
    }
  }
  if (!edges.length) return;
  const j0 = Math.max(0, Math.ceil((y0 - X0) / CELL)), j1 = Math.min(NV - 1, Math.floor((y1 - X0) / CELL));
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    const y = X0 + j * CELL;
    xs.length = 0;
    for (let e = 0; e < edges.length; e += 4) {
      const ay = edges[e + 1], by = edges[e + 3];
      if ((ay <= y) === (by <= y)) continue;
      xs.push(edges[e] + ((y - ay) * (edges[e + 2] - edges[e])) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - X0) / CELL)), i1 = Math.min(NV - 1, Math.floor((xs[k + 1] - X0) / CELL));
      for (let i = i0; i <= i1; i++) mask[j * NV + i] = 1;
    }
  }
}

/** Marca os vértices a até r metros da linha (rio/canal desenhado só como linha). */
function rasterBuffer(grid, mask, line, r) {
  const { NV, X0 } = grid;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], b = line[k];
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
    const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - X0) / CELL)), i1 = Math.min(NV - 1, Math.ceil((Math.max(a[0], b[0]) + r - X0) / CELL));
    const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - X0) / CELL)), j1 = Math.min(NV - 1, Math.ceil((Math.max(a[1], b[1]) + r - X0) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = X0 + i * CELL, y = X0 + j * CELL;
      const f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2));
      if (Math.hypot(x - a[0] - dx * f, y - a[1] - dy * f) <= r) mask[j * NV + i] = 1;
    }
  }
}

/**
 * Mar: o OSM não tem o polígono do oceano, só a linha de costa (terra à esquerda, água à direita).
 * Marca os dois lados numa faixa junto da linha e espalha os rótulos pela grade (BFS).
 * Sem linha de costa na área, vale o relevo: o Terrarium tem batimetria (< 0 m no mar).
 */
function rasterSea(grid, coast) {
  const { NV, X0, T } = grid;
  const N2 = NV * NV;
  grid.sea = new Uint8Array(N2);
  if (!coast.length) {
    let below = 0;
    for (let v = 0; v < N2; v++) if (T[v] < -2) below++;
    if (below > N2 * 0.02) for (let v = 0; v < N2; v++) if (T[v] < -1) grid.water[v] = grid.sea[v] = 1;
    return;
  }
  const lab = new Uint8Array(N2); // 0 = ?, 1 = terra, 2 = mar
  const best = new Float32Array(N2).fill(Infinity);
  const r = CELL * 1.6;
  for (const line of coast) {
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1], b = line[k];
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      if (l2 < 1e-6) continue;
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - X0) / CELL)), i1 = Math.min(NV - 1, Math.ceil((Math.max(a[0], b[0]) + r - X0) / CELL));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - X0) / CELL)), j1 = Math.min(NV - 1, Math.ceil((Math.max(a[1], b[1]) + r - X0) / CELL));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = X0 + i * CELL, y = X0 + j * CELL, v = j * NV + i;
        const f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2));
        const d = Math.hypot(x - a[0] - dx * f, y - a[1] - dy * f);
        if (d > r || d >= best[v]) continue;
        best[v] = d;
        lab[v] = dx * (y - a[1]) - dy * (x - a[0]) < 0 ? 2 : 1;
      }
    }
  }
  const queue = new Int32Array(N2);
  let qh = 0, qt = 0;
  for (let v = 0; v < N2; v++) if (lab[v]) queue[qt++] = v;
  if (!qt) return;
  while (qh < qt) {
    const v = queue[qh++], i = v % NV, j = (v - i) / NV;
    for (const u of [i > 0 ? v - 1 : -1, i < NV - 1 ? v + 1 : -1, j > 0 ? v - NV : -1, j < NV - 1 ? v + NV : -1]) {
      if (u < 0 || lab[u]) continue;
      lab[u] = lab[v];
      queue[qt++] = u;
    }
  }
  for (let v = 0; v < N2; v++) if (lab[v] === 2) grid.water[v] = grid.sea[v] = 1;
}

const maskAt = (grid, mask, x, y) => {
  const i = Math.round((x - grid.X0) / CELL), j = Math.round((y - grid.X0) / CELL);
  if (i < 0 || j < 0 || i >= grid.NV || j >= grid.NV) return 0;
  return mask[j * grid.NV + i];
};

function pointAt(dp, s) {
  s = Math.max(0, Math.min(dp[dp.length - 1].s, s));
  for (let k = 0; k < dp.length - 1; k++) {
    const a = dp[k], b = dp[k + 1];
    if (s <= b.s || k === dp.length - 2) {
      const len = b.s - a.s || 1, f = (s - a.s) / len;
      return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), dx: (b.x - a.x) / len, dy: (b.y - a.y) / len };
    }
  }
  return null;
}

/**
 * Ajusta calçadas (e, se preciso, a pista) ao espaço que os prédios do OSM deixam:
 * mede, dos dois lados da via, a distância até a primeira parede.
 */
export function adaptWidths(grid, ways) {
  let narrowed = 0;
  for (const w of ways) {
    if (w.kind !== 'drive' || w.struct || w.minor || w.length < 12) continue;
    let hwCap = Infinity;
    for (const side of [1, -1]) {
      const sw = side > 0 ? w.swL : w.swR;
      const need = w.hw + sw;
      const hits = [];
      let samples = 0;
      for (let s = 3; s < w.length - 3; s += 3) {
        const p = pointAt(w.dp, s);
        const nx = -p.dy * side, ny = p.dx * side;
        samples++;
        for (let o = w.hw * 0.6; o <= need + 1.5; o += 0.5) {
          if (maskAt(grid, grid.bmask, p.x + nx * o, p.y + ny * o)) { hits.push(o); break; }
        }
      }
      if (hits.length < Math.max(2, samples * 0.25)) continue;
      hits.sort((a, b) => a - b);
      const avail = hits[Math.floor(hits.length * 0.2)] - 0.2;
      if (avail >= need) continue;
      const nsw = Math.max(MIN_SW, Math.min(sw, avail - w.hw));
      if (side > 0) w.swL = nsw; else w.swR = nsw;
      if (avail - nsw < w.hw) hwCap = Math.min(hwCap, avail - nsw);
      narrowed++;
    }
    if (hwCap < w.hw) w.hw = Math.max(w.hw * 0.72, hwCap, 1.6);
  }
  return narrowed;
}

// ------------------------------------------------------------------ recorte de polígonos
let clipId = 0;
// Sutherland–Hodgman contra o campo `key` (mantém < 0 se neg, senão >= 0), interpolando R e W
function clip(poly, key, neg) {
  const id = ++clipId;
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const ia = neg ? a[key] < 0 : a[key] >= 0;
    const ib = neg ? b[key] < 0 : b[key] >= 0;
    if (ia) out.push(a);
    if (ia !== ib) {
      const t = a[key] / (a[key] - b[key]);
      out.push({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), R: lerp(a.R, b.R, t), W: lerp(a.W, b.W, t), c: id });
    }
  }
  out.id = id;
  return out;
}

// malha indexada com vértices deduplicados pela posição
class Builder {
  // attrOf(x, y, extra) → [8 floats] (opcional): atributos aSt e aSf da calçada (pavement.js)
  constructor(zOf, attrOf = null) { this.zOf = zOf; this.attrOf = attrOf; this.att = []; this.pos = []; this.idx = []; this.map = new Map(); }
  v(x, y, extra) {
    const key = Math.round((x + 4000) * 1000) * 8388608 + Math.round((y + 4000) * 1000);
    let k = this.map.get(key);
    if (k === undefined) {
      k = this.pos.length / 3;
      this.pos.push(x, y, this.zOf(x, y, extra));
      if (this.attrOf) this.att.push(...this.attrOf(x, y, extra));
      this.map.set(key, k);
    }
    return k;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  get empty() { return this.idx.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    const uv = new Float32Array((this.pos.length / 3) * 2);
    for (let i = 0, j = 0; i < this.pos.length; i += 3, j += 2) { uv[j] = this.pos[i]; uv[j + 1] = this.pos[i + 1]; }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (this.attrOf) {
      const a = new Float32Array(this.att), n = a.length / 8, st = new Float32Array(n * 4), sf = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) { st[i * 4 + c] = a[i * 8 + c]; sf[i * 4 + c] = a[i * 8 + 4 + c]; }
      g.setAttribute('aSt', new THREE.BufferAttribute(st, 4));
      g.setAttribute('aSf', new THREE.BufferAttribute(sf, 4));
    }
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

// malha simples (quads soltos) com cor por vértice opcional
class Quads {
  constructor() { this.pos = []; this.uv = []; this.col = []; this.idx = []; }
  quad(P, U, c) {
    const b = this.pos.length / 3;
    for (let k = 0; k < 4; k++) {
      this.pos.push(...P[k]); this.uv.push(...U[k]);
      if (c) this.col.push(c.r, c.g, c.b);
    }
    this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  get empty() { return this.idx.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

const WALL_COLORS = ['#efe9dc', '#e9dcc0', '#d9c6a5', '#f0d9b5', '#c9b8a6', '#e4e1d8', '#d6cdbd', '#cfd6cf',
  '#e8cfa0', '#bfb4a2', '#f2efe8', '#d4b896'];
const GATE_COLORS = ['#2f3336', '#3d4246', '#5a5f63', '#2e4436', '#6b4a33', '#e8e8e4'];
// só ruas de bairro: nas avenidas (primary/secondary/tertiary) os prédios térreos viram lojas
const MURO_ROADS = new Set(['residential', 'living_street', 'unclassified', 'road']);

// ------------------------------------------------------------------ chão
/**
 * @param grid  makeGrid(...)
 * @param ways  vias de buildWorld (com dp, hw, swL/swR, minor, capFlatA/B, struct)
 * @param opts  { walls: muros de lote (América Latina); holes: [{a, b, r}] trechos sem chão (bocas de túnel) }
 */
// ramps: [{x, y, dx, dy}] pontos do meio-fio onde há faixa de pedestres (rampa de acessibilidade)
export function buildGround(grid, ways, { walls = false, holes = [], ramps = [] } = {}) {
  const t0 = performance.now();
  const { NC, NV, X0, T, radius } = grid;
  const NV2 = NV * NV;
  const A1 = new Float32Array(NV2).fill(FAR), A2 = new Float32Array(NV2).fill(FAR);
  const D1x = new Float32Array(NV2), D1y = new Float32Array(NV2);
  const P1x = new Float32Array(NV2).fill(1e6), P1y = new Float32Array(NV2).fill(1e6);
  const Bf = new Float32Array(NV2).fill(FAR), Wm = new Float32Array(NV2).fill(FAR), W = new Float32Array(NV2).fill(FAR);
  const ZD = new Float32Array(NV2).fill(FAR), ZN = new Float32Array(NV2), TN = new Float32Array(NV2);
  const SWN = new Float32Array(NV2).fill(2);
  const NW = new Int32Array(NV2).fill(-1);
  for (let v = 0; v < NV2; v++) { ZN[v] = T[v] + ROAD_LIFT; TN[v] = T[v]; }

  // ---- campos de distância
  ways.forEach((w, wi) => {
    if (w.struct) return;
    const dp = w.dp;
    const kind = w.kind === 'path' ? 'path' : w.minor ? 'minor' : 'major';
    const ext = w.hw + Math.max(w.swL, w.swR) + FILLET + 1.5;
    for (let k = 1; k < dp.length; k++) {
      const a = dp[k - 1], b = dp[k];
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      if (l2 < 1e-6) continue;
      const len = Math.sqrt(l2), ux = dx / len, uy = dy / len;
      const capA = k === 1 && w.capFlatA, capB = k === dp.length - 1 && w.capFlatB;
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - ext - X0) / CELL));
      const i1 = Math.min(NV - 1, Math.ceil((Math.max(a.x, b.x) + ext - X0) / CELL));
      const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - ext - X0) / CELL));
      const j1 = Math.min(NV - 1, Math.ceil((Math.max(a.y, b.y) + ext - X0) / CELL));
      for (let j = j0; j <= j1; j++) {
        const y = X0 + j * CELL;
        for (let i = i0; i <= i1; i++) {
          const x = X0 + i * CELL;
          const fr = ((x - a.x) * dx + (y - a.y) * dy) / l2;
          if ((fr < 0 && capA) || (fr > 1 && capB)) continue;
          const f = fr < 0 ? 0 : fr > 1 ? 1 : fr;
          const px = a.x + dx * f, py = a.y + dy * f;
          const d = Math.hypot(x - px, y - py);
          if (d > ext) continue;
          const v = j * NV + i;
          const av = d - w.hw;
          if (av < ZD[v]) { ZD[v] = av; ZN[v] = lerp(a.z, b.z, f); TN[v] = lerp(a.t, b.t, f); }
          if (kind === 'path') { if (av < W[v]) W[v] = av; continue; }
          const sw = dx * (y - a.y) - dy * (x - a.x) >= 0 ? w.swL : w.swR;
          const wv = av - sw;
          if (wv < W[v]) W[v] = wv;
          if (kind === 'minor') { if (av < Bf[v]) Bf[v] = av; continue; }
          if (wv < Wm[v]) Wm[v] = wv;
          // dois "melhores" de direções diferentes: o meio-fio da esquina vira um arco
          const dot = Math.abs(ux * D1x[v] + uy * D1y[v]);
          const apart = (px - P1x[v]) ** 2 + (py - P1y[v]) ** 2 > 0.25;
          if (av < A1[v]) {
            if (dot < COS_DIFF && apart) A2[v] = A1[v];
            A1[v] = av; D1x[v] = ux; D1y[v] = uy; P1x[v] = px; P1y[v] = py; NW[v] = wi; SWN[v] = Math.max(1, sw);
          } else if (av < A2[v] && dot < COS_DIFF && apart) A2[v] = av;
        }
      }
    }
  });

  const R = new Float32Array(NV2);
  for (let v = 0; v < NV2; v++) {
    const a1 = A1[v], a2 = A2[v];
    const af = a1 < FILLET && a2 < FILLET ? FILLET - Math.hypot(FILLET - a1, FILLET - a2) : a1;
    // via de serviço (garagem, estacionamento) não corta a calçada das ruas
    R[v] = Math.min(af, Math.max(Bf[v], -Wm[v]));
  }
  const valid = new Uint8Array(NV2);
  const R2 = radius * radius;
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NV; i++) {
      const x = X0 + i * CELL, y = X0 + j * CELL, v = j * NV + i;
      valid[v] = x * x + y * y <= R2 && !(grid.water[v] && R[v] >= 0 && W[v] >= 0) ? 1 : 0;
    }
  }

  for (const { a, b, r } of holes) {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - r - X0) / CELL)), i1 = Math.min(NV - 1, Math.ceil((Math.max(a.x, b.x) + r - X0) / CELL));
    const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - r - X0) / CELL)), j1 = Math.min(NV - 1, Math.ceil((Math.max(a.y, b.y) + r - X0) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = X0 + i * CELL, y = X0 + j * CELL;
      const f = clamp01(((x - a.x) * dx + (y - a.y) * dy) / l2);
      if (Math.hypot(x - a.x - dx * f, y - a.y - dy * f) < r) valid[j * NV + i] = 0;
    }
  }

  // ---- amostragem bilinear
  const bil = (arr, x, y) => {
    let fx = (x - X0) / CELL, fy = (y - X0) / CELL;
    let i = Math.floor(fx), j = Math.floor(fy);
    if (i < 0) { i = 0; fx = 0; } else if (i > NV - 2) { i = NV - 2; fx = NV - 1; }
    if (j < 0) { j = 0; fy = 0; } else if (j > NV - 2) { j = NV - 2; fy = NV - 1; }
    const tx = fx - i, ty = fy - j, v = j * NV + i;
    return (arr[v] * (1 - tx) + arr[v + 1] * tx) * (1 - ty) + (arr[v + NV] * (1 - tx) + arr[v + NV + 1] * tx) * ty;
  };
  const roadZ = (x, y) => bil(ZN, x, y);

  // ---- rebaixamentos do meio-fio (rampas)
  // Carro: onde uma via de serviço (garagem, estacionamento) cruza a calçada e na frente das garagens
  // dos lotes (casa recuada, ou prédio recuado), cada lote de LOT_LEN m com no máximo uma entrada.
  // Pedestre: nas faixas de pedestres mapeadas.
  const nearV = (x, y) => {
    const i = Math.max(0, Math.min(NV - 1, Math.round((x - X0) / CELL))), j = Math.max(0, Math.min(NV - 1, Math.round((y - X0) / CELL)));
    return j * NV + i;
  };
  // referencial da rua mais próxima: direção canônica, ponto do eixo, lado, semente da rua
  const frame = (x, y) => {
    const v = nearV(x, y), wi = NW[v];
    if (wi < 0 || P1x[v] > 1e5) return null;
    let dx = D1x[v], dy = D1y[v];
    if (dx < -1e-4 || (Math.abs(dx) <= 1e-4 && dy < 0)) { dx = -dx; dy = -dy; }
    const nx = -dy, ny = dx;
    const side = (x - P1x[v]) * nx + (y - P1y[v]) * ny >= 0 ? 1 : -1;
    return { v, wi, dx, dy, nx, ny, side, px: P1x[v], py: P1y[v], seed: hash2(wi, 991) };
  };
  const DRIVE_OK = new Set(['residential', 'living_street', 'unclassified', 'road', 'tertiary', 'secondary', 'primary', 'service']);
  const lotCache = new Map();
  const driveway = (f, k) => {
    const key = ((f.wi * 2 + (f.side > 0 ? 1 : 0)) * 4096) + k + 2048;
    if (lotCache.has(key)) return lotCache.get(key);
    let out = null;
    const w = ways[f.wi], sw = SWN[f.v];
    const off = frac(f.seed * 7.3 + f.side * 0.37) * LOT_LEN;
    // "quando couber": calçada com espaço para a rampa
    if (walls !== null && DRIVE_OK.has(w.cls) && sw >= 1.4) {
      const sc = (k + 0.5) * LOT_LEN - off; // meio do lote (coordenada ao longo da rua)
      const sp = f.px * f.dx + f.py * f.dy;
      const o = f.side * (w.hw + sw);
      const bx = f.px + f.dx * (sc - sp) + f.nx * o, by = f.py + f.dy * (sc - sp) + f.ny * o; // alinhamento
      let d = -1, house = false;
      for (let t = 0.4; t <= 14; t += 0.8) {
        if (!maskAt(grid, grid.bmask, bx + f.nx * f.side * t, by + f.ny * f.side * t)) continue;
        d = t; house = !!maskAt(grid, grid.hmask, bx + f.nx * f.side * t, by + f.ny * f.side * t);
        break;
      }
      // "quando for necessário": tem onde guardar o carro (recuo na frente da casa / do prédio)
      const p = house && d >= 2.6 ? 0.7 : d >= 4.5 && w.cls !== 'primary' ? 0.3 : 0;
      const r = hash2(f.wi * 31 + k, f.side * 17 + 5);
      if (r < p && !maskAt(grid, grid.park, bx + f.nx * f.side * 2, by + f.ny * f.side * 2)) {
        const wd = 2.6 + hash2(k, f.wi) * 0.8;
        const a = k * LOT_LEN - off + 1 + hash2(k + 3, f.wi + 7) * (LOT_LEN - 2 - wd);
        out = { a, b: a + wd };
      }
    }
    lotCache.set(key, out);
    return out;
  };
  const RB = 20, rampBuckets = new Map();
  for (const rp of ramps) {
    const k = Math.floor(rp.x / RB) * 100003 + Math.floor(rp.y / RB);
    if (!rampBuckets.has(k)) rampBuckets.set(k, []);
    rampBuckets.get(k).push(rp);
  }
  /** Rebaixamento em (x, y): { car, ped } de 0 a 1. */
  const dropAt = (x, y) => {
    let car = clamp01((1.0 - bil(Bf, x, y)) / 0.9); // via de serviço cruzando a calçada
    const f = frame(x, y);
    if (f && car < 1) {
      const s = x * f.dx + y * f.dy, off = frac(f.seed * 7.3 + f.side * 0.37) * LOT_LEN;
      const k = Math.floor((s + off) / LOT_LEN);
      for (const kk of [k - 1, k, k + 1]) {
        const d = driveway(f, kk);
        if (d) car = Math.max(car, clamp01(1 - Math.max(0, d.a - s, s - d.b) / 0.7));
      }
    }
    let ped = 0;
    if (ramps.length) {
      const bi = Math.floor(x / RB), bj = Math.floor(y / RB);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const list = rampBuckets.get((bi + a) * 100003 + bj + b);
        if (!list) continue;
        for (const rp of list) {
          const ex = x - rp.x, ey = y - rp.y;
          const along = Math.abs(ex * rp.dx + ey * rp.dy), across = Math.abs(ey * rp.dx - ex * rp.dy);
          if (across > 3 || along > 1.6) continue;
          ped = Math.max(ped, clamp01(1 - Math.max(0, along - 0.9) / 0.6));
        }
      }
    }
    return { car, ped };
  };
  const dropK = (x, y) => { const d = dropAt(x, y); return Math.max(d.car, d.ped); };
  const walkZ = (x, y, r) => {
    const rr = r ?? bil(R, x, y);
    const k = dropK(x, y) * DROP * clamp01(1 - rr / RAMP_D);
    return bil(ZN, x, y) + CURB * (1 - k) + (bil(T, x, y) - bil(TN, x, y)) * clamp01(rr / bil(SWN, x, y));
  };
  // atributos da calçada para o shader dos pisos: aSt = (direção da rua, ponto do eixo), aSf = (R, W, rampa, semente)
  const walkAttr = (x, y, r) => {
    const f = frame(x, y), d = dropAt(x, y);
    const drop = d.car >= d.ped ? d.car : -d.ped;
    const rr = r ?? bil(R, x, y), ww = bil(W, x, y);
    if (!f) return [1, 0, 0, 0, rr, ww, drop, hash2(Math.round(x / 40), Math.round(y / 40))];
    return [f.dx, f.dy, f.px, f.py, rr, ww, drop, f.seed];
  };
  const blockZ = (x, y) => bil(T, x, y) + BLOCK_LIFT;
  // atributos da pista para o shader dos pisos (asphalt.js): aSt = (direção da via, ponto do eixo),
  // aSf = (livre, meia largura, tipo de piso, semente da via)
  const roadAttr = (x, y) => {
    const f = frame(x, y);
    if (!f) return [1, 0, x, y, 0, 3, 0, hash2(Math.round(x / 40), Math.round(y / 40))];
    const w = ways[f.wi];
    return [f.dx, f.dy, f.px, f.py, 0, w.hw || 3, w.surface || 0, f.seed];
  };

  // ---- malhas
  const road = new Builder(roadZ, roadAttr), walk = new Builder((x, y, r) => walkZ(x, y, r), walkAttr), block = new Builder(blockZ);
  const curb = new Quads(), gutter = new Quads(), muro = new Quads(), gate = new Quads(), drain = new Quads();
  let drains = 0;
  const classV = (v) => (R[v] < 0 ? 2 : W[v] < 0 ? 1 : 0);
  const builders = [block, walk, road];
  const corner = (i, j) => {
    const v = j * NV + i;
    return { x: X0 + i * CELL, y: X0 + j * CELL, R: R[v], W: W[v], c: 0 };
  };
  const fan = (b, poly) => {
    if (poly.length < 3) return;
    const ids = poly.map((p) => b.v(p.x, p.y, p.R));
    for (let k = 1; k + 1 < ids.length; k++) b.tri(ids[0], ids[k], ids[k + 1]);
  };
  let curbLen = 0, muroLen = 0;

  // meio-fio: parede, capa de concreto do lado da calçada e sarjeta do lado da pista
  const curbEdge = (p, q) => {
    const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
    if (len < 0.02) return;
    const nx = dy / len, ny = -dx / len; // para fora da pista
    const zp = roadZ(p.x, p.y), zq = roadZ(q.x, q.y);
    const kp = dropK(p.x, p.y), kq = dropK(q.x, q.y);
    const hp = CURB * (1 - DROP * kp), hq = CURB * (1 - DROP * kq); // meio-fio rebaixado nas rampas
    const s0 = p.x + p.y, s1 = s0 + len;
    curb.quad([[p.x, p.y, zp - 0.02], [q.x, q.y, zq - 0.02], [q.x, q.y, zq + hq + 0.012], [p.x, p.y, zp + hp + 0.012]],
      [[s0, 0], [s1, 0], [s1, hq], [s0, hp]]);
    const cw = 0.18;
    const cz = (x, y, h0) => Math.max(h0, walkZ(x, y) - roadZ(x, y)); // capa acompanha a rampa
    curb.quad([[p.x, p.y, zp + hp + 0.012], [q.x, q.y, zq + hq + 0.012],
      [q.x + nx * cw, q.y + ny * cw, zq + cz(q.x + nx * cw, q.y + ny * cw, hq) + 0.012], [p.x + nx * cw, p.y + ny * cw, zp + cz(p.x + nx * cw, p.y + ny * cw, hp) + 0.012]],
    [[s0, 0.2], [s1, 0.2], [s1, 0.2 + cw], [s0, 0.2 + cw]]);
    // boca de lobo: abertura no meio-fio e tampa de concreto na calçada (uma a cada ~40-60 m)
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
    if (len > 0.5 && kp < 0.02 && kq < 0.02 && hash2(Math.round(mx * 0.7) + 5, Math.round(my * 0.7) - 9) < 0.03 && bil(W, mx, my) < -1.3) {
      const ux = dx / len, uy = dy / len, L2 = 0.5;
      const ax = mx - ux * L2, ay = my - uy * L2, bx = mx + ux * L2, by = my + uy * L2;
      const za = roadZ(ax, ay), zb = roadZ(bx, by);
      const dark = new THREE.Color(0.02, 0.02, 0.02), lid = new THREE.Color(0.36, 0.35, 0.33);
      const e = -0.006; // um pouco para fora da face do meio-fio
      drain.quad([[ax + nx * e, ay + ny * e, za + 0.02], [bx + nx * e, by + ny * e, zb + 0.02],
        [bx + nx * e, by + ny * e, zb + CURB - 0.035], [ax + nx * e, ay + ny * e, za + CURB - 0.035]], [[0, 0], [1, 0], [1, 1], [0, 1]], dark);
      const t0 = cw + 0.02, t1 = cw + 0.62;
      const P = (x, y, t) => [x + nx * t, y + ny * t, walkZ(x + nx * t, y + ny * t) + 0.012];
      drain.quad([P(ax, ay, t0), P(bx, by, t0), P(bx, by, t1), P(ax, ay, t1)], [[0, 0], [1, 0], [1, 1], [0, 1]], lid);
      drains++;
    }
    const gw = 0.35;
    gutter.quad([[p.x - nx * gw, p.y - ny * gw, zp + 0.006], [q.x - nx * gw, q.y - ny * gw, zq + 0.006],
      [q.x, q.y, zq + 0.006], [p.x, p.y, zp + 0.006]],
    [[p.x - nx * gw, p.y - ny * gw], [q.x - nx * gw, q.y - ny * gw], [q.x, q.y], [p.x, p.y]]);
    curbLen += len;
  };

  // muro no alinhamento do lote: só em rua de bairro, na frente de uma casa recuada (2,5 a 12 m).
  // Prédio colado na calçada, loja, prédio maior, terreno vazio ou sem prédio mapeado: sem muro.
  const muroEdge = (p, q) => {
    const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
    if (len < 0.1) return;
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
    const lx = -dy / len, ly = dx / len; // para dentro do lote
    if (bil(Wm, mx, my) > 0.3 || bil(Bf, mx, my) < 2.5) return; // não é alinhamento de rua / entrada de garagem
    const vi = Math.round((mx - X0) / CELL), vj = Math.round((my - X0) / CELL);
    const wi = NW[Math.max(0, Math.min(NV2 - 1, vj * NV + vi))];
    if (wi < 0 || !MURO_ROADS.has(ways[wi].cls)) return;
    let house = false;
    for (let d = 0.4; d <= 12; d += 0.8) {
      if (!maskAt(grid, grid.bmask, mx + lx * d, my + ly * d)) continue;
      if (d < 2.6) return; // prédio no alinhamento
      house = !!maskAt(grid, grid.hmask, mx + lx * d, my + ly * d); // o primeiro prédio atrás é uma casa?
      break;
    }
    if (!house) return;
    if (maskAt(grid, grid.bmask, p.x + lx, p.y + ly) || maskAt(grid, grid.bmask, q.x + lx, q.y + ly)) return;
    if (maskAt(grid, grid.park, mx + lx * 2, my + ly * 2)) return; // praça/parque: aberto
    // cada "lote" (~9 m) tem altura, cor e portão próprios
    const li = Math.floor((mx + my * 0.37) / 9), lj = Math.floor((my - mx * 0.37) / 9);
    const r = hash2(li, lj), r2 = hash2(li + 77, lj - 31);
    const h = 1.6 + r * 0.9;
    const za = blockZ(p.x, p.y) - 0.15, zb = blockZ(q.x, q.y) - 0.15;
    const s0 = p.x * 0.7 + p.y * 0.7, s1 = s0 + len;
    const o0 = 0.03, o1 = 0.17;
    const P = (pt, o) => [pt.x + lx * o, pt.y + ly * o];
    // portão da garagem na frente da rampa de carro; fora dela, de vez em quando um portãozinho
    const isGate = dropAt(mx - lx * 0.3, my - ly * 0.3).car > 0.5 || hash2(Math.round(mx * 0.66), Math.round(my * 0.66)) < 0.06;
    if (isGate) {
      const c = new THREE.Color(GATE_COLORS[Math.floor(r2 * GATE_COLORS.length)]);
      const [ax, ay] = P(p, 0.1), [bx, by] = P(q, 0.1);
      gate.quad([[ax, ay, za + 0.1], [bx, by, zb + 0.1], [bx, by, zb + Math.min(h, 2.1)], [ax, ay, za + Math.min(h, 2.1)]],
        [[s0, 0], [s1, 0], [s1, 2], [s0, 2]], c);
    } else {
      const want = new THREE.Color(WALL_COLORS[Math.floor(r2 * WALL_COLORS.length)]);
      const c = tintFor('plaster', want);
      for (const o of [o0, o1]) {
        const [ax, ay] = P(p, o), [bx, by] = P(q, o);
        muro.quad([[ax, ay, za], [bx, by, zb], [bx, by, zb + h], [ax, ay, za + h]], [[s0, za], [s1, zb], [s1, zb + h], [s0, za + h]], c);
      }
      // capa (um pouco mais larga)
      const [ax, ay] = P(p, o0 - 0.03), [bx, by] = P(q, o0 - 0.03), [cx, cy] = P(q, o1 + 0.03), [ex, ey] = P(p, o1 + 0.03);
      const cap = c.clone().multiplyScalar(0.92);
      muro.quad([[ax, ay, za + h + 0.06], [bx, by, zb + h + 0.06], [cx, cy, zb + h + 0.06], [ex, ey, za + h + 0.06]],
        [[s0, 0], [s1, 0], [s1, 0.2], [s0, 0.2]], cap);
      for (const o of [o0 - 0.03, o1 + 0.03]) {
        const [fx, fy] = P(p, o), [gx, gy] = P(q, o);
        muro.quad([[fx, fy, za + h], [gx, gy, zb + h], [gx, gy, zb + h + 0.06], [fx, fy, za + h + 0.06]],
          [[s0, 0], [s1, 0], [s1, 0.06], [s0, 0.06]], cap);
      }
    }
    muroLen += len;
  };

  const cutEdges = (poly, fn) => {
    const n = poly.length;
    for (let k = 0; k < n; k++) {
      const a = poly[k], b = poly[(k + 1) % n];
      if (a.c === poly.id && b.c === poly.id) fn(a, b);
    }
  };

  const doCell = (i, j) => {
    const v = j * NV + i;
    if (!valid[v] || !valid[v + 1] || !valid[v + NV] || !valid[v + NV + 1]) return;
    const c0 = classV(v);
    if (c0 === classV(v + 1) && c0 === classV(v + NV) && c0 === classV(v + NV + 1)) {
      const b = builders[c0];
      const x0 = X0 + i * CELL, y0 = X0 + j * CELL;
      const ext = (x, y, vv) => (c0 === 1 ? R[vv] : undefined);
      const a = b.v(x0, y0, ext(0, 0, v)), bb = b.v(x0 + CELL, y0, ext(0, 0, v + 1));
      const c = b.v(x0 + CELL, y0 + CELL, ext(0, 0, v + NV + 1)), d = b.v(x0, y0 + CELL, ext(0, 0, v + NV));
      b.tri(a, bb, c); b.tri(a, c, d);
      return;
    }
    const sq = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
    const rd = clip(sq, 'R', true);
    if (rd.length >= 3) { fan(road, rd); cutEdges(rd, curbEdge); }
    const non = clip(sq, 'R', false);
    if (non.length >= 3) {
      fan(walk, clip(non, 'W', true));
      const bl = clip(non, 'W', false);
      if (bl.length >= 3) { fan(block, bl); if (walls) cutEdges(bl, muroEdge); }
    }
  };

  // bloco de uma classe só: um leque com vértices a cada CELL na borda (sem frestas com os vizinhos);
  // senão divide em quatro até chegar às células
  const block2 = (mi, mj, n) => {
    let uniform = true;
    const c0 = classV(mj * NV + mi);
    for (let j = mj; j <= mj + n && uniform; j++) {
      for (let i = mi; i <= mi + n; i++) {
        const v = j * NV + i;
        if (!valid[v] || classV(v) !== c0) { uniform = false; break; }
      }
    }
    if (!uniform) {
      if (n <= 2) { for (let j = mj; j < mj + n; j++) for (let i = mi; i < mi + n; i++) doCell(i, j); return; }
      const h = n / 2;
      block2(mi, mj, h); block2(mi + h, mj, h); block2(mi, mj + h, h); block2(mi + h, mj + h, h);
      return;
    }
    const b = builders[c0];
    const ring = [];
    for (let i = mi; i < mi + n; i++) ring.push([i, mj]);
    for (let j = mj; j < mj + n; j++) ring.push([mi + n, j]);
    for (let i = mi + n; i > mi; i--) ring.push([i, mj + n]);
    for (let j = mj + n; j > mj; j--) ring.push([mi, j]);
    const ids = ring.map(([i, j]) => b.v(X0 + i * CELL, X0 + j * CELL, c0 === 1 ? R[j * NV + i] : undefined));
    const cx = X0 + (mi + n / 2) * CELL, cy = X0 + (mj + n / 2) * CELL;
    const ctr = b.v(cx, cy, c0 === 1 ? bil(R, cx, cy) : undefined);
    for (let k = 0; k < ids.length; k++) b.tri(ctr, ids[k], ids[(k + 1) % ids.length]);
  };
  for (let mj = 0; mj < NC; mj += MACRO) for (let mi = 0; mi < NC; mi += MACRO) block2(mi, mj, MACRO);

  // ---- objetos three.js
  const group = new THREE.Group();
  group.name = 'ground';
  const materials = {
    road: asphaltMaterial(texturedMaterial('asphalt', 0x4a4c50, 1, 0.9)),
    walk: pavedMaterial(texturedMaterial('sidewalk', 0xb6b4ae, 1)),
    block: texturedMaterial('roof', 0x8f8b82, 1),
    curb: texturedMaterial('roof', 0xd6d2ca, 0),
    gutter: texturedMaterial('roof', 0x6d6c69, -2, 0.95),
    muro: (() => { const m = texturedMaterial('plaster', 0xffffff, 0, 0.95, { vertexColors: true }); m.color.set(1, 1, 1); return m; })(),
    gate: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.45, side: THREE.DoubleSide }),
  };
  const add = (geoSrc, key, cast = false) => {
    if (geoSrc.empty) return;
    const mesh = new THREE.Mesh(geoSrc.geometry(), materials[key]);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    if (cast) mesh.castShadow = true; else mesh.userData.noShadow = true;
    group.add(mesh);
  };
  add(road, 'road'); add(walk, 'walk'); add(block, 'block');
  const water = waterMesh(grid, valid);
  if (water) { group.add(water); materials.water = water.material; }
  add(curb, 'curb'); add(gutter, 'gutter');
  add(muro, 'muro', true); add(gate, 'gate', true);
  materials.drain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  add(drain, 'drain');

  // ---- consultas
  const inside = (x, y) => x > X0 && y > X0 && x < X0 + NC * CELL && y < X0 + NC * CELL && x * x + y * y <= R2;
  /** 2 = pista, 1 = calçada, 0 = quadra, -1 = fora da área. */
  const classAt = (x, y) => {
    if (!inside(x, y)) return -1;
    return bil(R, x, y) < 0 ? 2 : bil(W, x, y) < 0 ? 1 : 0;
  };
  const zAt = (x, y) => {
    const c = classAt(x, y);
    if (c === 2) return roadZ(x, y);
    if (c === 1) return walkZ(x, y);
    if (c === 0) return blockZ(x, y);
    return null;
  };
  /** Distância (m) até o alinhamento das ruas de carro: < 0 = dentro da calçada/pista. */
  const frontage = (x, y) => (inside(x, y) ? bil(Wm, x, y) : FAR);
  const roadField = (x, y) => (inside(x, y) ? bil(A1, x, y) : FAR);

  /**
   * Tira o contorno de um prédio de cima da calçada/pista: densifica as arestas que cruzam
   * o alinhamento e empurra os vértices para fora. Devolve o anel novo, o mesmo anel
   * (nada a fazer) ou null (não dá para corrigir sem deformar demais).
   */
  const pushRing = (ring) => {
    let need = false;
    for (const [x, y] of ring) if (frontage(x, y) < 0) { need = true; break; }
    const dense = [];
    const n = ring.length;
    for (let k = 0; k < n; k++) {
      const [ax, ay] = ring[k], [bx, by] = ring[(k + 1) % n];
      dense.push([ax, ay, true]);
      const len = Math.hypot(bx - ax, by - ay);
      const m = Math.floor(len / 1.5);
      if (m < 2) continue;
      let cross = false;
      for (let q = 1; q < m; q++) if (frontage(lerp(ax, bx, q / m), lerp(ay, by, q / m)) < 0) { cross = true; break; }
      if (!cross) continue;
      need = true;
      for (let q = 1; q < m; q++) dense.push([lerp(ax, bx, q / m), lerp(ay, by, q / m), false]);
    }
    if (!need) return ring;
    let maxMove = 0;
    for (const p of dense) {
      const ox = p[0], oy = p[1];
      for (let it = 0; it < 10; it++) {
        const f = frontage(p[0], p[1]);
        if (f >= 0.05) break;
        const e = 0.4;
        let gx = frontage(p[0] + e, p[1]) - frontage(p[0] - e, p[1]);
        let gy = frontage(p[0], p[1] + e) - frontage(p[0], p[1] - e);
        const gl = Math.hypot(gx, gy);
        if (gl < 1e-4) break;
        gx /= gl; gy /= gl;
        p[0] += gx * (0.08 - f); p[1] += gy * (0.08 - f);
      }
      maxMove = Math.max(maxMove, Math.hypot(p[0] - ox, p[1] - oy));
    }
    if (maxMove > 7) return null;
    // tira pontos colineares que sobraram da densificação
    const out = [];
    for (let k = 0; k < dense.length; k++) {
      const p = dense[k];
      if (!p[2]) {
        const a = out[out.length - 1] ?? dense[dense.length - 1], b = dense[(k + 1) % dense.length];
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
        if (Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / l < 0.05) continue;
      }
      out.push([p[0], p[1]]);
    }
    return out.length >= 3 ? out : null;
  };

  /** Água (rio, lago, mar) sem chão por cima. */
  const waterAt = (x, y) => inside(x, y) && !!maskAt(grid, grid.water, x, y) && classAt(x, y) === 0;
  return {
    group,
    classAt,
    zAt,
    waterAt,
    frontage,
    roadField,
    /** Rebaixamento do meio-fio em (x, y): { car, ped } (0 a 1) — carro estacionado não fica na frente. */
    dropAt: (x, y) => (inside(x, y) ? dropAt(x, y) : { car: 0, ped: 0 }),
    pushRing,
    stats: { cells: NC * NC, curb: Math.round(curbLen), muro: Math.round(muroLen), drains, ramps: ramps.length,
      tris: Math.round((road.idx.length + walk.idx.length + block.idx.length) / 3), ms: Math.round(performance.now() - t0) },
    dispose() {
      group.traverse((o) => o.geometry?.dispose());
      Object.values(materials).forEach((m) => m.dispose());
    },
  };
}

/**
 * Superfície da água onde a grade é água e não há chão (rios, lagos, mar).
 * Altura = mínimo local do relevo (as margens ficam acima), suavizado; o mar fica no nível 0.
 * Avança 2 células por baixo do chão vizinho para não abrir fresta na margem.
 */
function waterMesh(grid, valid) {
  const { NV, X0, T } = grid;
  const N2 = NV * NV;
  // M: 1 = rio/lago, 2 = mar (plano no nível 0)
  let M = new Uint8Array(N2);
  let any = false;
  for (let v = 0; v < N2; v++) if (grid.water[v] && !valid[v]) { M[v] = grid.sea[v] ? 2 : 1; any = true; }
  if (!any) return null;
  for (let it = 0; it < 2; it++) {
    const D = new Uint8Array(M);
    for (let j = 1; j < NV - 1; j++) for (let i = 1; i < NV - 1; i++) {
      const v = j * NV + i;
      if (!M[v]) D[v] = Math.max(M[v - 1], M[v + 1], M[v - NV], M[v + NV]);
    }
    M = D;
  }
  // mínimo local e depois média (raio 6 células) do relevo
  const R = 6;
  const pass = (src, horiz, isMin) => {
    const out = new Float32Array(N2);
    for (let j = 0; j < NV; j++) for (let i = 0; i < NV; i++) {
      let acc = isMin ? Infinity : 0, n = 0;
      for (let k = -R; k <= R; k++) {
        const ii = horiz ? i + k : i, jj = horiz ? j : j + k;
        if (ii < 0 || jj < 0 || ii >= NV || jj >= NV) continue;
        const val = src[jj * NV + ii];
        if (isMin) acc = Math.min(acc, val); else { acc += val; n++; }
      }
      out[j * NV + i] = isMin ? acc : acc / n;
    }
    return out;
  };
  const Z = pass(pass(pass(pass(T, true, true), false, true), true, false), false, false);
  const pos = [], idx = [], vid = new Int32Array(N2).fill(-1);
  const vert = (v) => {
    if (vid[v] < 0) {
      const i = v % NV, j = (v - i) / NV;
      vid[v] = pos.length / 3;
      const z = Z[v] - 0.5;
      pos.push(X0 + i * CELL, X0 + j * CELL, M[v] === 2 ? 0 : z);
    }
    return vid[v];
  };
  for (let j = 0; j < NV - 1; j++) for (let i = 0; i < NV - 1; i++) {
    const v = j * NV + i;
    if (!M[v] && !M[v + 1] && !M[v + NV] && !M[v + NV + 1]) continue;
    const a = vert(v), b = vert(v + 1), c = vert(v + NV), d = vert(v + NV + 1);
    idx.push(a, b, d, a, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0x2e5566, roughness: 0.12, metalness: 0.05, envMapIntensity: 1.2 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'water';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.userData.noShadow = true;
  return mesh;
}

const tintCache = new Map();
function tintFor(kind, want) {
  const key = kind + want.getHexString();
  if (tintCache.has(key)) return tintCache.get(key).clone();
  const m = textureMean(kind);
  const c = new THREE.Color(Math.min(3, want.r / m.r), Math.min(3, want.g / m.g), Math.min(3, want.b / m.b));
  tintCache.set(key, c);
  return c.clone();
}
