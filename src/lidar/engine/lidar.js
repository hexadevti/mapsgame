// LiDAR da Prefeitura de São Paulo (GeoSampa / M3DC, voo 2017) como fonte de medidas do motor.
//
// Nuvem EPT pública na AWS, EPSG:31983 (SIRGAS 2000 / UTM 23S), altitudes ortométricas.
// Classes medidas nesta nuvem (histograma + altura sobre o solo em nós reais do centro):
//   2  solo nu (calçada, terra)           acima do solo: 0
//   20 pavimento viário (obras viárias)    acima do solo: −0,3…+0,9 m  → leito da rua
//   9  tabuleiro de viaduto (ex.: Minhocão) acima do solo: 7–8 m       → elevados
//   6  edificação · 5 vegetação · 19 outras estruturas
// Aqui viram rasters em pixels Web Mercator, no mesmo recorte dos tiles de relevo do motor:
//   chão (2 + 20, média por pixel, vazios preenchidos por multigrade);
//   no z14 também: telhados (máximo da classe 6, ≈ 2,2 m/px) e pavimento (contagem 2 × 20, ≈ 1,1 m/px).
//
// Roda dentro do worker do motor; a descompressão LAZ fica em workers clássicos aninhados (laz-perf).
import { fromUTM, toUTM, lngOf, latOf } from '../utm.js';

const EPT = 'https://ept-m3dc-pmsp.s3.sa-east-1.amazonaws.com/';
const B = [300545, 7343491, -35718, 373463, 7416409, 37200]; // cubo EPT (E, N, Z mín / máx)
const SPAN = B[3] - B[0];
const SIZE = 256;
export const PAD = 16;          // pixels de borda (mesmo recorte vizinho em todos os tiles: sem degraus)
const GROUND = new Set([2, 20]);
const RF = 4, ROOF = SIZE * RF;  // raster de telhados do z14: 1024² (≈ 2,2 m por pixel em SP)
// raster de pavimento do z14: 2048² (≈ 1,1 m/px), um byte por pixel: nibble baixo = pontos da classe 2
// (calçada, solo), nibble alto = pontos da classe 20 (leito viário). A nuvem tem ~0,08 pt/m² nessa
// profundidade: pixel isolado não diz nada, a largura sai da soma ao longo de toda a via (measureWidth).
const PF = 8, PAVE = SIZE * PF;

// ---------------------------------------------------------------- fila de rede
// Sem limite, um bloco pede centenas de nós de uma vez e o navegador recusa ("Failed to fetch") quando a cache
// ainda está vazia. Fila com poucos pedidos em voo por worker e novas tentativas com espera crescente.
const NET_MAX = 6;
let netBusy = 0;
const netQ = [];
function netSlot() { return netBusy < NET_MAX ? (netBusy++, Promise.resolve()) : new Promise((r) => netQ.push(r)); }
function netFree() { const n = netQ.shift(); if (n) n(); else netBusy--; }
async function queued(job) {
  for (let t = 0; ; t++) {
    await netSlot();
    try { return await job(); } catch (e) { if (t >= 3 || /HTTP 4/.test(e.message)) throw e; } finally { netFree(); }
    await new Promise((r) => setTimeout(r, 500 * 2 ** t + Math.random() * 300));
  }
}

// ---------------------------------------------------------------- hierarquia EPT
const hier = new Map();      // chave -> pontos (−1: sub-hierarquia ainda não lida)
const hierP = new Map();
function loadHier(key) {
  if (!hierP.has(key)) {
    hierP.set(key, queued(async () => {
      const r = await fetch(`${EPT}ept-hierarchy/${key}.json`);
      if (!r.ok) throw new Error(`hierarquia HTTP ${r.status}`);
      return r.json();
    }).then((j) => { for (const k in j) if (!(hier.get(k) > 0)) hier.set(k, j[k]); }).catch((e) => { hierP.delete(key); throw e; }));
  }
  return hierP.get(key);
}

/** nós até a profundidade maxD cujo quadrado XY cruza a caixa UTM */
async function nodesInBox(box, maxD) {
  await loadHier('0-0-0-0');
  const out = [];
  const walk = async (d, x, y, z) => {
    const key = `${d}-${x}-${y}-${z}`;
    let c = hier.get(key);
    if (c === undefined) return;
    if (c === -1) { await loadHier(key); c = hier.get(key); if (!(c > 0)) return; }
    const s = SPAN / 2 ** d, e0 = B[0] + x * s, n0 = B[1] + y * s;
    if (e0 > box.e1 || e0 + s < box.e0 || n0 > box.n1 || n0 + s < box.n0) return;
    out.push(key);
    if (d >= maxD) return;
    const kids = [];
    for (let k = 0; k < 8; k++) kids.push(walk(d + 1, 2 * x + (k & 1), 2 * y + ((k >> 1) & 1), 2 * z + (k >> 2)));
    await Promise.all(kids);
  };
  await walk(0, 0, 0, 0);
  return out;
}

// ---------------------------------------------------------------- descompressão (workers clássicos aninhados)
const pool = Array.from({ length: 3 }, () => {
  const w = new Worker(new URL('../worker.js', import.meta.url)); // clássico: o laz-perf usa importScripts
  w.jobs = new Map();
  w.onmessage = (e) => { const j = w.jobs.get(e.data.id); w.jobs.delete(e.data.id); if (e.data.error) j.reject(new Error(e.data.error)); else j.resolve(e.data); };
  return w;
});
let jobId = 0;
const nodePts = new Map();   // chave -> Promise<Float32Array [E−B0, N−B1, Z, classe]>
function decode(key) {
  if (!nodePts.has(key)) {
    nodePts.set(key, queued(() => new Promise((resolve, reject) => {
      const w = pool.reduce((a, b) => (a.jobs.size <= b.jobs.size ? a : b)), id = ++jobId;
      w.jobs.set(id, { resolve, reject });
      w.postMessage({ id, url: `${EPT}ept-data/${key}.laz`, origin: [B[0], B[1]], mode: 'raw' });
    })).then((r) => r.pts).catch((e) => { nodePts.delete(key); throw e; }));
    if (nodePts.size > 400) nodePts.delete(nodePts.keys().next().value); // LRU simples
  }
  return nodePts.get(key);
}

// ---------------------------------------------------------------- preenchimento de vazios (multigrade)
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
/** preenche os NaN da grade: pirâmide de médias 2×2, chute bilinear do nível grosso e relaxação de Laplace
 *  só nos vazios (o medido nunca muda). Erro validado: 5 cm num vazio de 300 m em encosta. */
export function fillHoles(h, W, H) {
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
}

// ---------------------------------------------------------------- rasters por tile Web Mercator
/** profundidade EPT para o zoom: o nó tem ~128 células no lado; z14 (pixel ≈ 8,8 m) pede nós de ~4,5 m (prof. 7) */
const depthFor = (z) => Math.max(2, Math.min(8, 7 - (14 - z)));

const rasters = new Map();
/** {ground: Float32Array 256² (m), frac: fração de pixels medidos} ou null fora da cobertura */
export function lidarTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!rasters.has(key)) {
    rasters.set(key, stored(key, z, x, y).catch((e) => { rasters.delete(key); throw e; }));
    if (rasters.size > 64) rasters.delete(rasters.keys().next().value);
  }
  return rasters.get(key);
}

/**
 * Altura fina do chão de um tile z14 (Uint16 2048², cm acima de 600 m, 0 = sem ponto) para o perfil das ruas.
 * Vem da prof. 8 (~1 pt/m², ~200 nós): pesado, por isso separado do raster do terreno e pedido só pelas ruas.
 */
const paves = new Map();
export function lidarPave(x, y) {
  const key = `pave/14/${x}/${y}`;
  if (!paves.has(key)) {
    const run = async () => {
      const url = `${location.origin}/__lidar__/${CACHE}/${key}`;
      const cache = await caches.open(CACHE).catch(() => null);
      const hit = cache && await cache.match(url);
      if (hit) { const b = await hit.arrayBuffer(); return b.byteLength ? new Uint16Array(b) : null; }
      const r = await build(14, x, y, true);
      if (cache && (!r || !r.failed)) await cache.put(url, new Response(r?.pave ? r.pave.buffer : new ArrayBuffer(0))).catch(() => {});
      return r?.pave || null;
    };
    paves.set(key, (navigator.locks ? navigator.locks.request(`lidar:${key}`, run) : run()).catch((e) => { paves.delete(key); throw e; }));
    if (paves.size > 8) paves.delete(paves.keys().next().value);
  }
  return paves.get(key);
}

// Cada raster é montado UMA vez: a trava (Web Locks) impede os vários workers do motor de baixarem e
// descomprimirem os mesmos ~100 nós ao mesmo tempo, e o Cache Storage guarda o resultado entre visitas.
const CACHE = 'lidar-rasters-v6';
async function stored(key, z, x, y) {
  const url = `${location.origin}/__lidar__/${CACHE}/${key}`;
  const run = async () => {
    const cache = await caches.open(CACHE).catch(() => null);
    const hit = cache && await cache.match(url);
    // pacote: Float32 [frac, nós, tem telhado, 0, chão 256², telhado 1024²?]
    const g = SIZE * SIZE, R = ROOF * ROOF;
    if (hit) {
      const buf = await hit.arrayBuffer();
      if (!buf.byteLength) return null;
      const h = new Float32Array(buf, 0, 4), nf = 4 + g + (h[2] ? R : 0);
      const a = new Float32Array(buf, 0, nf);
      return { frac: h[0], nodes: h[1], ground: a.slice(4, 4 + g), roof: h[2] ? a.slice(4 + g, 4 + g + R) : null,
        };
    }
    const r = await build(z, x, y);
    let buf = new ArrayBuffer(0);
    if (r) {
      const nf = 4 + g + (r.roof ? R : 0);
      buf = new ArrayBuffer(nf * 4);
      const a = new Float32Array(buf, 0, nf);
      a[0] = r.frac; a[1] = r.nodes; a[2] = r.roof ? 1 : 0; a[3] = 0;
      a.set(r.ground, 4); if (r.roof) a.set(r.roof, 4 + g);
    }
    if (cache && (!r || !r.failed)) await cache.put(url, new Response(buf)).catch(() => {});
    return r;
  };
  return navigator.locks ? navigator.locks.request(`lidar:${key}`, run) : run();
}

async function build(z, x, y, paveOnly = false) {
  const n = 2 ** z, W = SIZE + 2 * PAD;
  // caixa UTM do tile com a borda
  let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity;
  for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const [e, nn] = toUTM(lngOf((x + a - PAD / SIZE * (a ? -1 : 1)) / n), latOf((y + b - PAD / SIZE * (b ? -1 : 1)) / n));
    if (e < e0) e0 = e; if (e > e1) e1 = e; if (nn < n0) n0 = nn; if (nn > n1) n1 = nn;
  }
  if (e1 < B[0] || e0 > B[3] || n1 < B[1] || n0 > B[4]) return null;
  const keys = await nodesInBox({ e0, n0, e1, n1 }, paveOnly ? 8 : depthFor(z));
  if (!keys.length) return null;
  let failed = 0;
  const sets = await Promise.all(keys.map((k) => decode(k).catch((e) => { failed++; console.warn('[lidar] nó', k, e.message); return null; })));

  const sum = new Float64Array(W * W), cnt = new Uint32Array(W * W);
  const scale = n * SIZE;
  // telhados (só no z14): ponto mais alto da classe 6 (edificação) por pixel de RF× a resolução do chão
  const roof = z === 14 && !paveOnly ? new Float32Array(ROOF * ROOF).fill(NaN) : null;
  const pS = paveOnly ? new Float32Array(PAVE * PAVE) : null, pC = paveOnly ? new Uint8Array(PAVE * PAVE) : null;
  for (const p of sets) {
    if (!p) continue;
    for (let k = 0; k < p.length; k += 4) {
      const c = p[k + 3], isB = roof && c === 6;
      if (!isB && !GROUND.has(c)) continue;
      const E = p[k] + B[0], N = p[k + 1] + B[1];
      if (E < e0 || E > e1 || N < n0 || N > n1) continue;
      const [lng, lat] = fromUTM(E, N);
      const gx = ((lng + 180) / 360) * scale - x * SIZE + PAD;
      const s = Math.sin((lat * Math.PI) / 180);
      const gy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale - y * SIZE + PAD;
      if (isB) {
        const ri = Math.floor((gx - PAD) * RF), rj = Math.floor((gy - PAD) * RF);
        if (ri >= 0 && rj >= 0 && ri < ROOF && rj < ROOF) { const q = rj * ROOF + ri, v = roof[q]; if (!(v >= p[k + 2])) roof[q] = p[k + 2]; }
        continue;
      }
      if (pS) {
        const pi = Math.floor((gx - PAD) * PF), pj = Math.floor((gy - PAD) * PF);
        if (pi >= 0 && pj >= 0 && pi < PAVE && pj < PAVE) { const q = pj * PAVE + pi; if (pC[q] < 255) { pS[q] += p[k + 2]; pC[q]++; } }
      }
      const i = Math.floor(gx), j = Math.floor(gy);
      if (i < 0 || j < 0 || i >= W || j >= W) continue;
      sum[j * W + i] += p[k + 2]; cnt[j * W + i]++;
    }
  }
  const h = new Float32Array(W * W).fill(NaN);
  let meas = 0, measIn = 0;
  for (let c = 0; c < h.length; c++) if (cnt[c]) {
    h[c] = sum[c] / cnt[c]; meas++;
    const i = c % W, j = (c / W) | 0;
    if (i >= PAD && j >= PAD && i < PAD + SIZE && j < PAD + SIZE) measIn++;
  }
  if (!meas) return null;
  // altura fina do chão (~1,1 m) em cm acima de 600 m, para o perfil das ruas (guia)
  let pave = null;
  if (pS) { pave = new Uint16Array(PAVE * PAVE); for (let q = 0; q < pave.length; q++) if (pC[q]) pave[q] = Math.max(1, Math.min(65535, Math.round((pS[q] / pC[q] - 600) * 100))); }
  fillHoles(h, W, W);
  const ground = new Float32Array(SIZE * SIZE);
  for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) ground[j * SIZE + i] = h[(j + PAD) * W + i + PAD];
  return { ground, roof, pave, frac: measIn / (SIZE * SIZE), nodes: keys.length, failed };
}

// ---------------------------------------------------------------- altura medida de um prédio
/** Cota do telhado (m) de um contorno, ou NaN se a nuvem não cobre o prédio.
 *  ring: anel externo em pixels do raster de telhados (z14 × RF); pxM: metros por pixel.
 *  Regra: só pixels a ≥ 1,5 m (ou 1/4 da largura, se menor) para dentro do contorno (desalinhamento OSM × LiDAR de 1–2 m não puxa a parede
 *  do vizinho), percentil 85 dos máximos por pixel (antena/platibanda não contam, beiral não puxa para baixo),
 *  e cobertura mínima: ≥ 3 pixels e ≥ 25% dos pixels internos medidos (senão o prédio é posterior a 2017
 *  ou o contorno está errado, e vale o dado do OSM). */
export function roofTop(roof, ring, pxM) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of ring) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
  const i0 = Math.max(0, Math.floor(x0)), i1 = Math.min(ROOF - 1, Math.ceil(x1)), j0 = Math.max(0, Math.floor(y0)), j1 = Math.min(ROOF - 1, Math.ceil(y1));
  // recuo: 1,5 m, mas no máximo 1/4 da largura equivalente (2·área/perímetro) — casa estreita não some
  let A = 0, P = 0;
  for (let k = 1; k < ring.length; k++) { A += ring[k - 1][0] * ring[k][1] - ring[k][0] * ring[k - 1][1]; P += Math.hypot(ring[k][0] - ring[k - 1][0], ring[k][1] - ring[k - 1][1]); }
  const wEq = P ? (2 * Math.abs(A / 2)) / P : 0;
  const inset = Math.min(1.5 / pxM, wEq * 0.25), vals = [];
  let inside = 0;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const px = i + 0.5, py = j + 0.5;
    let inn = false, dmin = Infinity;
    for (let k = 0, l = ring.length - 1; k < ring.length; l = k++) {
      const [ax, ay] = ring[l], [bx, by] = ring[k];
      if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inn = !inn;
      const ex = bx - ax, ey = by - ay, L2 = ex * ex + ey * ey;
      const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / L2)) : 0;
      const d = Math.hypot(px - ax - t * ex, py - ay - t * ey);
      if (d < dmin) dmin = d;
    }
    if (!inn || dmin < inset) continue;
    inside++;
    const v = roof[j * ROOF + i];
    if (v === v) vals.push(v);
  }
  if (vals.length < 3 || vals.length < inside * 0.25) return NaN;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(0.85 * (vals.length - 1))];
}
export const ROOF_RF = RF;

// ---------------------------------------------------------------- largura medida de uma via
/**
 * Largura da pista de uma rua pelo degrau da guia (meio-fio, ~15 cm em SP): perfil transversal médio da altura do
 * chão ao longo da linha toda, relativo ao centro da pista em cada amostra (tira a rampa longitudinal). A borda é
 * onde o perfil sobe ≥ 6 cm acima do ponto mais baixo já visto (a sarjeta) e continua em cima no passo seguinte.
 * pave: Uint16 2048² com a altura média do chão em cm acima de 600 m (0 = sem ponto); pts em pixels desse raster.
 */
export function measureWidth(pave, pts, pxM, wMax) {
  const BIN = 0.5, NB = Math.ceil(Math.min(30, wMax / 2 + 3) / BIN), step = 1 / pxM, NC = Math.round(1.5 / BIN);
  const sum = new Float64Array(2 * NB + 1), num = new Uint32Array(2 * NB + 1), row = new Float32Array(2 * NB + 1);
  let len = 0, samples = 0;
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = pts[k - 1], [bx, by] = pts[k], L = Math.hypot(bx - ax, by - ay);
    if (!L) continue;
    const tx = (bx - ax) / L, ty = (by - ay) / L, nx = -ty, ny = tx;
    for (let s = (len % step ? step - (len % step) : 0); s < L; s += step) {
      const cx = ax + tx * s, cy = ay + ty * s;
      let zc = 0, nc = 0;
      for (let b = -NB; b <= NB; b++) {
        const o = (b * BIN) / pxM, i = Math.floor(cx + nx * o), j = Math.floor(cy + ny * o);
        const v = i < 0 || j < 0 || i >= PAVE || j >= PAVE ? 0 : pave[j * PAVE + i];
        row[b + NB] = v;
        if (v && Math.abs(b) <= NC) { zc += v; nc++; }
      }
      if (!nc) continue;
      zc /= nc; samples++;
      for (let b = 0; b <= 2 * NB; b++) if (row[b]) { sum[b] += row[b] - zc; num[b]++; }
    }
    len += L;
  }
  if (len * pxM < 8 || samples < 6) return NaN;
  const minN = Math.max(4, samples * 0.08); // ~1 pt/m² em células de 1,1 m: cada faixa de 0,5 m recebe ponto em ~1/4 das amostras
  const pr = (b) => (num[b + NB] >= minN ? sum[b + NB] / num[b + NB] / 100 : NaN);
  const edge = (dir) => {
    let lo = pr(0);
    if (!Number.isFinite(lo)) return NaN;
    let gap = 0;
    for (let b = 1; b < NB; b++) {
      const z = pr(dir * b);
      if (!Number.isFinite(z)) { if (++gap > 3) return NaN; continue; } // > 1,5 m sem chão: muro, prédio — não dá para afirmar
      gap = 0;
      // calçada: o 1,5 m depois do degrau fica em média ≥ 10 cm acima da sarjeta (guia de verdade, não ondulação)
      let up = 0, nu = 0;
      for (let c = b + 1; c <= Math.min(NB, b + 3); c++) { const v = pr(dir * c); if (Number.isFinite(v)) { up += v; nu++; } }
      const z2 = nu >= 2 ? up / nu : NaN;
      if (z < lo - 0.6) return NaN;                         // despenca: talude, viaduto
      if (z - lo >= 0.05 && z2 - lo >= 0.1) return (b - 0.5) * BIN;
      if (z < lo) lo = z;
    }
    return NaN;
  };
  const l = edge(-1), r = edge(1);
  return l + r;
}
export const PAVE_F = PF;

export { nodesInBox, decode, B as EPT_B };
