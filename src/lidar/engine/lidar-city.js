// Cidade medida pelo LiDAR (GeoSampa 2017), para os blocos próximos (z16): prédios e árvores saem da nuvem
// na densidade cheia (~4–5 pt/m² até a profundidade 9 do EPT), não do OSM.
//
// Prédios — regra: um prédio low-poly é um conjunto de prismas, um por plano de telhado.
//   1. grade de ~1,1 m no bloco (+ 24 m de borda): cota máxima da classe 6 por célula e chão (classes 2 + 20).
//   2. altura sobre o chão; fechamento (célula vazia cercada por telhado vira telhado) e mediana 3×3.
//   3. crescimento de regiões: vizinhas (4-conexas) com diferença < 1,5 m ficam no mesmo plano — telhado em
//      água (declive de ~0,5 m por célula) vira um plano só; degrau de pavimento, torre sobre embasamento e
//      casa de máquinas viram planos distintos. Região com amplitude > 6 m (vazou por uma borda inclinada)
//      é refeita com 0,5 m.
//   4. regiões < 6 m² somem dentro da vizinha com mais divisa (antena, ruído); as maiores ficam como estão
//      (caixa d'água, casa de máquinas: é o que dá cara de cidade de verdade).
//   5. contorno de cada região pelas arestas das células (furo preenchido quando é ocupado por um plano mais
//      alto: a torre atravessa o embasamento sem fresta), simplificado por Douglas–Peucker (0,8 m).
//   6. prisma do chão até a cota do plano (percentil 80: platibanda conta, antena não).
//   Cor do telhado: média da foto de satélite (z18) dentro da região.
// Árvores — copas: máximos locais da altura da vegetação (classe 5 sobre o chão) numa janela que cresce com
//   a altura; cada célula de copa vai para o topo mais próximo (até 8 m); raio = √(área/π), altura = topo.
//
// Resultado em metros do bloco (x para leste, z para o sul, como o resto do motor), cotas absolutas.
// Guardado no Cache Storage por bloco (trava por Web Locks: os vários workers não montam o mesmo bloco).
import { fromUTM, toUTM, lngOf, latOf } from '../utm.js';
import { nodesInBox, decode, EPT_B as B, fillHoles } from './lidar.js';
import { satImage } from './vegetation.js';

const DEPTH = 9, CELLS = 512, MARGIN = 24;
const CACHE = 'lidar-city-v4';

const memo = new Map();
/** {blds: [{rings, top, h, roof}], trees: [x, z, H, r, ...]} ou null fora da nuvem */
export function lidarCity(z, x, y, S) {
  const key = `${z}/${x}/${y}`;
  if (!memo.has(key)) {
    memo.set(key, stored(key, z, x, y, S).catch((e) => { memo.delete(key); throw e; }));
    if (memo.size > 32) memo.delete(memo.keys().next().value);
  }
  return memo.get(key);
}

async function stored(key, z, x, y, S) {
  const url = `${location.origin}/__lidar__/${CACHE}/${key}`;
  const run = async () => {
    const cache = await caches.open(CACHE).catch(() => null);
    const hit = cache && await cache.match(url);
    if (hit) return hit.json();
    const r = await build(z, x, y, S);
    if (cache && !r?.failed) await cache.put(url, new Response(JSON.stringify(r))).catch(() => {});
    return r;
  };
  return navigator.locks ? navigator.locks.request(`lidar-city:${key}`, run) : run();
}

const r2 = (v) => Math.round(v * 100) / 100;

async function build(z, x, y, S) {
  const n = 2 ** z, G = S / CELLS, MC = Math.ceil(MARGIN / G), W = CELLS + 2 * MC;
  // célula (i, j) do bloco <- Web Mercator; UTM -> célula por afim (num quadrado de 600 m o erro é de mm)
  const cellOf = (lng, lat) => {
    const s = Math.sin((lat * Math.PI) / 180);
    const fx = ((lng + 180) / 360) * n - x, fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - y;
    return [fx * CELLS + MC, fy * CELLS + MC];
  };
  let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity;
  for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const [e, nn] = toUTM(lngOf((x + (a ? 1 + MC / CELLS : -MC / CELLS)) / n), latOf((y + (b ? 1 + MC / CELLS : -MC / CELLS)) / n));
    if (e < e0) e0 = e; if (e > e1) e1 = e; if (nn < n0) n0 = nn; if (nn > n1) n1 = nn;
  }
  if (e1 < B[0] || e0 > B[3] || n1 < B[1] || n0 > B[4]) return null;
  const keys = await nodesInBox({ e0, n0, e1, n1 }, DEPTH);
  if (!keys.length) return null;
  let failed = 0;
  const [sets, sat] = await Promise.all([
    Promise.all(keys.map((k) => decode(k).catch(() => { failed++; return null; }))),
    satImage(z, x, y, z + 2).catch(() => null),
  ]);
  const [ci0, cj0] = cellOf(...fromUTM(e0, n0)), [ci1, cj1] = cellOf(...fromUTM(e1, n0)), [ci2, cj2] = cellOf(...fromUTM(e0, n1));
  const ie = (ci1 - ci0) / (e1 - e0), je = (cj1 - cj0) / (e1 - e0), in_ = (ci2 - ci0) / (n1 - n0), jn = (cj2 - cj0) / (n1 - n0);

  const bTop = new Float32Array(W * W).fill(NaN), vTop = new Float32Array(W * W).fill(NaN);
  const gS = new Float64Array(W * W), gC = new Uint16Array(W * W);
  for (const p of sets) {
    if (!p) continue;
    for (let k = 0; k < p.length; k += 4) {
      const c = p[k + 3];
      if (c !== 2 && c !== 20 && c !== 6 && c !== 5) continue;
      const dE = p[k] + B[0] - e0, dN = p[k + 1] + B[1] - n0;
      const i = Math.floor(ci0 + ie * dE + in_ * dN), j = Math.floor(cj0 + je * dE + jn * dN);
      if (i < 0 || j < 0 || i >= W || j >= W) continue;
      const q = j * W + i, Z = p[k + 2];
      if (c === 6) { if (!(bTop[q] >= Z)) bTop[q] = Z; } else if (c === 5) { if (!(vTop[q] >= Z)) vTop[q] = Z; } else { gS[q] += Z; gC[q]++; }
    }
  }
  const g = new Float32Array(W * W).fill(NaN);
  let any = 0;
  for (let q = 0; q < g.length; q++) if (gC[q]) { g[q] = gS[q] / gC[q]; any++; }
  if (!any) return null;
  fillHoles(g, W, W);

  const blds = buildings(bTop, g, W, G, MC, sat, S);
  const trees = canopy(vTop, g, W, G, MC);
  console.info(`[lidar] cidade ${z}/${x}/${y}: ${keys.length} nós, ${blds.length} prédios, ${trees.length / 4} árvores`);
  return { blds, trees, failed };
}

// ---------------------------------------------------------------- prédios
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const N8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const median = (a) => { a.sort((u, v) => u - v); return a[a.length >> 1]; };
const pct = (a, f) => { a.sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(f * a.length))]; };

function buildings(bTop, g, W, G, MC, sat, S) {
  // altura sobre o chão (só ≥ 2 m: classe 6 rente ao chão é muro/ruído)
  let h = new Float32Array(W * W).fill(NaN);
  for (let q = 0; q < h.length; q++) { const v = bTop[q] - g[q]; if (v >= 2) h[q] = v; }
  // fechamento/abertura: vazio cercado vira telhado; célula solta some
  for (let pass = 0; pass < 2; pass++) {
    const o = h.slice();
    for (let j = 1; j < W - 1; j++) for (let i = 1; i < W - 1; i++) {
      const q = j * W + i, nb = [];
      for (const [di, dj] of N8) { const v = h[q + dj * W + di]; if (v === v) nb.push(v); }
      if (h[q] !== h[q]) { if (nb.length >= 5) o[q] = median(nb); } else if (nb.length <= 1) o[q] = NaN;
    }
    h = o;
  }
  { // mediana 3×3 (preserva degrau, tira o pico isolado)
    const o = h.slice();
    for (let j = 1; j < W - 1; j++) for (let i = 1; i < W - 1; i++) {
      const q = j * W + i;
      if (h[q] !== h[q]) continue;
      const nb = [h[q]];
      for (const [di, dj] of N8) { const v = h[q + dj * W + di]; if (v === v) nb.push(v); }
      o[q] = median(nb);
    }
    h = o;
  }
  const valid = (q) => h[q] >= 2.5;
  const lab = new Int32Array(W * W).fill(-1);
  const regions = [];
  const grow = (seed, T, allow, id) => {
    const cells = [seed], st = [seed];
    lab[seed] = id;
    while (st.length) {
      const q = st.pop(), i = q % W, j = (q / W) | 0;
      for (const [di, dj] of N4) {
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= W || b >= W) continue;
        const r = b * W + a;
        if (lab[r] !== -1 || !allow(r) || Math.abs(h[r] - h[q]) >= T) continue;
        lab[r] = id; cells.push(r); st.push(r);
      }
    }
    return cells;
  };
  for (let q = 0; q < W * W; q++) {
    if (lab[q] !== -1 || !valid(q)) continue;
    const cells = grow(q, 1.5, valid, regions.length);
    const hs = cells.map((c) => h[c]).sort((u, v) => u - v);
    if (hs[Math.floor(hs.length * 0.95)] - hs[Math.floor(hs.length * 0.05)] > 6 && cells.length > 20) {
      // vazou por uma borda inclinada: refaz esta região com tolerância menor
      const mine = new Set(cells);
      for (const c of cells) lab[c] = -1;
      for (const c of cells) if (lab[c] === -1) regions.push({ cells: grow(c, 0.5, (r) => mine.has(r), regions.length) });
    } else regions.push({ cells });
  }
  // regiões pequenas: entram na vizinha com mais divisa (ou somem)
  const minC = Math.ceil(6 / (G * G));
  const order = regions.map((r, k) => k).sort((a, b) => regions[a].cells.length - regions[b].cells.length);
  for (const k of order) {
    const R = regions[k];
    if (R.cells.length >= minC) break;
    const cnt = new Map();
    for (const q of R.cells) for (const [di, dj] of N4) {
      const r = q + dj * W + di, l = lab[r];
      if (l >= 0 && l !== k) cnt.set(l, (cnt.get(l) || 0) + 1);
    }
    let best = -1, bc = 0;
    for (const [l, c] of cnt) if (c > bc) { bc = c; best = l; }
    for (const q of R.cells) lab[q] = best;
    if (best >= 0) for (const q of R.cells) regions[best].cells.push(q);
    R.cells = [];
  }
  for (const R of regions) if (R.cells.length) R.h = median(R.cells.map((q) => h[q]));

  const out = [];
  // do maior plano para o menor: cada um herda o eixo do maior vizinho já resolvido (mesmo prédio, degraus paralelos)
  const bySize = [];
  for (let k = 0; k < regions.length; k++) if (regions[k].cells.length >= minC) bySize.push(k);
  bySize.sort((a, b) => regions[b].cells.length - regions[a].cells.length);
  for (const k of bySize) {
    const R = regions[k];
    let thetaIn = null, big = 0;
    for (const q of R.cells) for (const [di, dj] of N4) {
      const l = lab[q + dj * W + di];
      if (l >= 0 && l !== k && regions[l].theta != null && regions[l].cells.length > big) { big = regions[l].cells.length; thetaIn = regions[l].theta; }
    }
    // só o bloco do centro: a região é de quem tem o centroide (a borda de 24 m completa o prédio)
    let si = 0, sj = 0;
    for (const q of R.cells) { si += q % W; sj += (q / W) | 0; }
    si = si / R.cells.length + 0.5 - MC; sj = sj / R.cells.length + 0.5 - MC;
    if (si < 0 || sj < 0 || si >= CELLS || sj >= CELLS) continue;
    const ol = outline(R, k, lab, regions, W, G, MC, thetaIn);
    R.theta = ol.theta;
    const rings = ol.rings;
    if (!rings.length) continue;
    const tops = R.cells.map((q) => h[q] + g[q]);
    const top = pct(tops, 0.8);
    let roof = null;
    if (sat) {
      const sw = sat.W, f = sw / CELLS;
      let rr = 0, gg = 0, bb = 0, c = 0;
      for (const q of R.cells) {
        const px = Math.floor(((q % W) - MC + 0.5) * f), py = Math.floor((((q / W) | 0) - MC + 0.5) * f);
        if (px < 0 || py < 0 || px >= sw || py >= sw) continue;
        const o = (py * sw + px) * 4;
        rr += sat.data[o]; gg += sat.data[o + 1]; bb += sat.data[o + 2]; c++;
      }
      if (c) roof = roofColor(rr / c, gg / c, bb / c, R.h <= 15 && R.cells.length * G * G >= 12);
    }
    for (const rg of rings) for (const p of rg) { p[0] = r2(p[0]); p[1] = r2(p[1]); }
    out.push({ rings, top: r2(top), h: r2(R.h), roof });
  }
  return out;
}

// contorno da região: arestas das células com o interior sempre do mesmo lado, ligadas em laços.
// Furo ocupado só por planos mais altos é preenchido (a torre sobe de dentro do embasamento).
function outline(R, k, lab, regions, W, G, MC, thetaIn) {
  let i0 = Infinity, j0 = Infinity, i1 = -Infinity, j1 = -Infinity;
  for (const q of R.cells) { const i = q % W, j = (q / W) | 0; if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; }
  i0--; j0--; i1++; j1++;
  const bw = i1 - i0 + 1, bh = j1 - j0 + 1, mask = new Uint8Array(bw * bh);
  for (const q of R.cells) mask[(((q / W) | 0) - j0) * bw + (q % W) - i0] = 1;
  { // furos
    const seen = new Uint8Array(bw * bh), st = [];
    for (let a = 0; a < bw; a++) for (const b of [0, bh - 1]) { const q = b * bw + a; if (!mask[q] && !seen[q]) { seen[q] = 1; st.push(q); } }
    for (let b = 0; b < bh; b++) for (const a of [0, bw - 1]) { const q = b * bw + a; if (!mask[q] && !seen[q]) { seen[q] = 1; st.push(q); } }
    const flood = (st, mark) => { while (st.length) { const q = st.pop(), a = q % bw, b = (q / bw) | 0; mark.push?.(q); for (const [da, db] of N4) { const x = a + da, y = b + db; if (x < 0 || y < 0 || x >= bw || y >= bh) continue; const r = y * bw + x; if (mask[r] || seen[r]) continue; seen[r] = 1; st.push(r); } } };
    flood(st, {});
    for (let q = 0; q < bw * bh; q++) {
      if (mask[q] || seen[q]) continue;
      const comp = []; seen[q] = 1; flood([q], comp);
      let higher = true;
      for (const c of comp) {
        const gi = (c % bw) + i0, gj = ((c / bw) | 0) + j0;
        const gl = gi >= 0 && gj >= 0 && gi < W && gj < W ? lab[gj * W + gi] : -1;
        if (gl < 0 || gl === k || !(regions[gl].h > R.h - 0.5)) { higher = false; break; }
      }
      if (higher) for (const c of comp) mask[c] = 1;
    }
  }
  // eixo do prédio: direção dominante das arestas do contorno bruto (média de 4θ, ponderada pelo comprimento).
  // Planos do mesmo prédio herdam o eixo do vizinho maior (thetaIn): os degraus ficam paralelos.
  let theta = thetaIn;
  if (theta == null) {
    let cx = 0, cy = 0;
    for (const lp of trace(mask, bw, bh)) {
      const pts = simplifyClosed(lp, 1.0);
      for (let t = 0; t < pts.length; t++) {
        const p = pts[t], q = pts[(t + 1) % pts.length], dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy), an = 4 * Math.atan2(dy, dx);
        cx += L * Math.cos(an); cy += L * Math.sin(an);
      }
    }
    theta = Math.atan2(cy, cx) / 4;
  }
  // a máscara é reamostrada numa grade girada para o eixo do prédio (vizinho mais próximo): o contorno sai
  // em ângulos retos no eixo dele, e só curva de verdade vira degrau (que o Douglas–Peucker alisa)
  const co = Math.cos(theta), si = Math.sin(theta);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const [x, y] of [[0, 0], [bw, 0], [0, bh], [bw, bh]]) {
    const u = x * co + y * si, v = -x * si + y * co;
    if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
  }
  u0 = Math.floor(u0) - 1; v0 = Math.floor(v0) - 1;
  const rw = Math.ceil(u1) - u0 + 2, rh = Math.ceil(v1) - v0 + 2, rm = new Uint8Array(rw * rh);
  for (let q = 0; q < rh; q++) for (let p = 0; p < rw; p++) {
    const u = u0 + p + 0.5, v = v0 + q + 0.5, x = Math.floor(u * co - v * si), y = Math.floor(u * si + v * co);
    if (x >= 0 && y >= 0 && x < bw && y < bh && mask[y * bw + x]) rm[q * rw + p] = 1;
  }
  // células -> metros do bloco; simplifica; sentido do MVT (externo com área positiva em y para baixo)
  const rings = [];
  for (const lp of trace(rm, rw, rh)) {
    let pts = lp.map(([p, q]) => { const u = u0 + p, v = v0 + q; return [(u * co - v * si + i0 - MC) * G, (u * si + v * co + j0 - MC) * G]; });
    pts = simplifyClosed(pts, 0.7);
    if (pts.length < 3) continue;
    let A = 0;
    for (let t = 0; t < pts.length; t++) { const p = pts[t], q = pts[(t + 1) % pts.length]; A += p[0] * q[1] - q[0] * p[1]; }
    A /= 2;
    if (Math.abs(A) < 3) continue;
    pts.reverse();
    pts.push([pts[0][0], pts[0][1]]);
    rings.push({ pts, outer: A < 0 });
  }
  const outers = rings.filter((r) => r.outer);
  if (!outers.length) return { rings: [], theta };
  outers.sort((a, b) => b.pts.length - a.pts.length);
  // um prédio por região: o maior laço externo e os furos que caem dentro dele
  const main = outers[0].pts, res = [main];
  for (const r of rings) if (!r.outer && pip(main, r.pts[0])) res.push(r.pts);
  return { rings: res, theta };
}

// laços do contorno de uma máscara: arestas das células com o interior sempre do mesmo lado
function trace(mask, bw, bh) {
  const inM = (a, b) => a >= 0 && b >= 0 && a < bw && b < bh && mask[b * bw + a] === 1;
  const out = new Map(), key = (a, b) => a * 65536 + b;
  const add = (ax, ay, bx, by) => { const kk = key(ax, ay); let l = out.get(kk); if (!l) out.set(kk, (l = [])); l.push([bx, by]); };
  for (let b = 0; b < bh; b++) for (let a = 0; a < bw; a++) {
    if (!inM(a, b)) continue;
    if (!inM(a, b - 1)) add(a + 1, b, a, b);
    if (!inM(a, b + 1)) add(a, b + 1, a + 1, b + 1);
    if (!inM(a - 1, b)) add(a, b, a, b + 1);
    if (!inM(a + 1, b)) add(a + 1, b + 1, a + 1, b);
  }
  const loops = [];
  for (const [k0, l0] of out) {
    while (l0.length) {
      const sx = Math.floor(k0 / 65536), sy = k0 % 65536;
      const loop = [[sx, sy]];
      let [cx, cy] = l0.pop(), dx = cx - sx, dy = cy - sy;
      let guard = 0;
      while ((cx !== sx || cy !== sy) && guard++ < 1e6) {
        loop.push([cx, cy]);
        const l = out.get(key(cx, cy));
        if (!l || !l.length) break;
        // no canto que só encosta na diagonal, vira para o lado do interior (laços separados)
        let pick = 0;
        if (l.length > 1) {
          let best = -9;
          l.forEach(([nx, ny], idx) => { const ex = nx - cx, ey = ny - cy, cr = dx * ey - dy * ex, sc = cr < 0 ? 2 : cr === 0 ? 1 : 0; if (sc > best) { best = sc; pick = idx; } });
        }
        const [nx, ny] = l.splice(pick, 1)[0];
        dx = nx - cx; dy = ny - cy; cx = nx; cy = ny;
      }
      if (loop.length >= 4) loops.push(loop);
    }
  }
  return loops;
}

function pip(ring, [x, y]) {
  let inn = false;
  for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
    if ((ring[a][1] > y) !== (ring[b][1] > y) && x < ring[b][0] + ((ring[a][0] - ring[b][0]) * (y - ring[b][1])) / (ring[a][1] - ring[b][1])) inn = !inn;
  }
  return inn;
}
function dp(pts, a, b, tol, keep) {
  let md = 0, mi = -1;
  const [ax, ay] = pts[a], [bx, by] = pts[b], ex = bx - ax, ey = by - ay, L = Math.hypot(ex, ey) || 1e-9;
  for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * ey - (pts[i][1] - ay) * ex) / L; if (d > md) { md = d; mi = i; } }
  if (md > tol) { keep[mi] = 1; dp(pts, a, mi, tol, keep); dp(pts, mi, b, tol, keep); }
}
function simplifyClosed(pts, tol) {
  const n = pts.length;
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > fd) { fd = d; far = i; } }
  const P = [...pts, pts[0]], keep = new Uint8Array(n + 1);
  keep[0] = keep[far] = keep[n] = 1;
  dp(P, 0, far, tol, keep); dp(P, far, n, tol, keep);
  const o = [];
  for (let i = 0; i < n; i++) if (keep[i]) o.push(pts[i]);
  return o;
}

// ---------------------------------------------------------------- árvores
function canopy(vTop, g, W, G, MC) {
  const raw = new Float32Array(W * W).fill(NaN);
  for (let q = 0; q < raw.length; q++) { const v = vTop[q] - g[q]; if (v >= 1.5) raw[q] = v; }
  const chm = raw.slice();
  for (let j = 1; j < W - 1; j++) for (let i = 1; i < W - 1; i++) {
    const q = j * W + i;
    if (raw[q] !== raw[q]) continue;
    let s = raw[q], c = 1;
    for (const [di, dj] of N8) { const v = raw[q + dj * W + di]; if (v === v) { s += v; c++; } }
    chm[q] = s / c;
  }
  const tops = [];
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const q = j * W + i, v = chm[q];
    if (!(v >= 3)) continue;
    const R = Math.max(1.5, Math.min(4, 0.1 * v + 1.2)) / G, Ri = Math.ceil(R);
    let isMax = true;
    for (let dj = -Ri; dj <= Ri && isMax; dj++) for (let di = -Ri; di <= Ri; di++) {
      if ((!di && !dj) || di * di + dj * dj > R * R) continue;
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= W || b >= W) continue;
      const u = chm[b * W + a];
      if (u > v || (u === v && b * W + a < q)) { isMax = false; break; }
    }
    if (isMax) tops.push({ i, j, H: raw[q] === raw[q] ? Math.max(v, raw[q]) : v, n: 0 });
  }
  // células de copa -> topo mais próximo (até 8 m, e não mais alto que ele)
  const CB = Math.ceil(8 / G), grid = new Map();
  tops.forEach((t, k) => { const c = Math.floor(t.i / CB) * 4096 + Math.floor(t.j / CB); let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(k); });
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const v = chm[j * W + i];
    if (!(v >= 2)) continue;
    const ci = Math.floor(i / CB), cj = Math.floor(j / CB);
    let best = -1, bd = CB * CB;
    for (let a = ci - 1; a <= ci + 1; a++) for (let b = cj - 1; b <= cj + 1; b++) {
      const l = grid.get(a * 4096 + b);
      if (l) for (const k of l) { const t = tops[k], d = (t.i - i) ** 2 + (t.j - j) ** 2; if (d < bd && t.H >= v - 0.5) { bd = d; best = k; } }
    }
    if (best >= 0) tops[best].n++;
  }
  const out = [];
  for (const t of tops) {
    const x = (t.i + 0.5 - MC) * G, z = (t.j + 0.5 - MC) * G;
    if (x < 0 || z < 0 || x >= CELLS * G || z >= CELLS * G) continue;
    const r = Math.max(1.2, Math.min(10, Math.sqrt((t.n * G * G) / Math.PI)));
    out.push(r2(x), r2(z), r2(t.H), r2(r));
  }
  return out;
}

// cor do telhado a partir da média da foto: a foto tem sombra, reflexo e deslocamento (prédio alto "deita" na
// imagem), então ela só decide o material — telha cerâmica (matiz laranja/vermelho saturado) ou laje/concreto/
// metal — e o tom fica numa faixa plausível de cada material.
// canTile: telha cerâmica só em casa/prédio baixo e peça não minúscula (borda de laje fina pega a cor da vizinha)
function roofColor(r, g, b, canTile) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let hh = 0, s = 0;
  if (d > 1e-6) {
    s = d / (1 - Math.abs(2 * l - 1));
    hh = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hh *= 60;
  }
  const tile = canTile && (hh < 40 || hh > 340) && s > 0.2 && r > g * 1.08;
  const L = tile ? Math.min(0.55, Math.max(0.4, l * 1.2)) : Math.min(0.8, Math.max(0.58, 0.45 + l * 0.6));
  const S2 = tile ? Math.min(0.55, Math.max(0.35, s)) : 0.04; // laje: cinza levemente quente (o matiz da foto é sujo: árvore, sombra)
  const H = tile ? Math.min(28, Math.max(8, hh > 340 ? 10 : hh)) : 35;
  const C = (1 - Math.abs(2 * L - 1)) * S2, X = C * (1 - Math.abs(((H / 60) % 2) - 1)), m = L - C / 2;
  const [a, bb, c] = H < 60 ? [C, X, 0] : H < 120 ? [X, C, 0] : H < 180 ? [0, C, X] : H < 240 ? [0, X, C] : H < 300 ? [X, 0, C] : [C, 0, X];
  return [Math.round((a + m) * 255), Math.round((bb + m) * 255), Math.round((c + m) * 255)];
}
