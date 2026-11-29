// Ruas 2.0 — fase 1: traçado horizontal + plataforma 3D lisa. Roda dentro do worker.
//
// Parte da camada de origem (eixos da camada `transportation` do tile z14, os mesmos que a camada de diagnóstico
// "Mapa de origem das ruas" desenha) e põe por cima uma pista de LARGURA CONSTANTE com curvas de verdade.
//
// Regras do traçado (geometria rodoviária: tangentes retas concordadas por curvas):
//  H1. eixo base = cadeia de tangentes e arcos. Cada vértice do OSM é um PI; a curva circular de raio R e deflexão Δ
//      começa no PC e termina no PT, a T = R·tan(Δ/2) do PI.
//  H2. fidelidade à origem: o afastamento E = R·(sec(Δ/2) − 1) entre a curva e o eixo do OSM não passa de meia
//      largura (um quarto em vértice de entroncamento) — o eixo de origem fica dentro do pavimento. Exceção: o raio
//      nunca é menor que Rmin = w/2 + 1,5 m quando o segmento comporta (curva mais fechada que isso dobra a borda).
//  H3. as tangentes de vértices vizinhos não se sobrepõem (T_i + T_i+1 ≤ segmento); segmento curto = mesmo raio
//      nos dois vértices; a sobra de um lado vai para o vizinho.
//  H4. dentro dessas restrições, o maior raio possível.
//  H5. curvatura contínua: o eixo base é reamostrado a cada 0,5 m e alisado (gaussiana, σ = máx(2 m, w/4)); a
//      curvatura deixa de saltar entre reta e arco, e não sobra ponta nenhuma. Seções a cada 2° de giro ou 4 m.
//  H6. seção de largura constante; no lado interno de curva mais fechada que w/2 a borda para em 0,9·raio (não
//      dobra sobre si).
//  H7. continuidade: pedaços da mesma via (divisa de tile, divisão do OSM) com a mesma seção viram uma cadeia só,
//      emendando a continuação mais reta em cada nó (até 45°). Ponta solta de cadeia = remate em meia-lua.
//
// Plataforma 3D:
//  P1. perfil transversal: topo plano a +0,18 m (asfalto; 0,14 m outros pisos) e borda arredondada (quarto de
//      elipse de 0,9 m) que desce até −0,05 m, abaixo do chão: nenhuma aresta viva, normais contínuas.
//  P2. a pista acompanha o relevo; a normal combina a inclinação do chão com a do perfil.
//
// Ainda não modelado (próximas fases): greide/relevo da plataforma, pontes, viadutos, túneis (ficam de fora por
// enquanto: desenhá-los no chão seria errado), trilhos, sinalização horizontal.

import { clipLine } from './tiles.js';

// seção transversal: [faixas, largura] em mão única e em mão dupla (faixas + acostamento/sarjeta).
// Via de mão única de classe alta é uma das pistas de uma via dupla: cada sentido tem o seu desenho no mapa.
const SECTION = { motorway: [3, 12.5, 4, 16], trunk: [3, 11.5, 4, 15], primary: [3, 10, 4, 13], secondary: [2, 8, 2, 9], tertiary: [2, 7.5, 2, 8], minor: [1, 6, 2, 6.5], busway: [1, 4, 2, 7] };
export const STYLE = {
  motorway: { w: 11, rank: 6, col: '#6c6d70' },
  trunk: { w: 10.5, rank: 5, col: '#6e6f72' },
  primary: { w: 10, rank: 4, col: '#717275' },
  secondary: { w: 9, rank: 3, col: '#747578' },
  tertiary: { w: 8, rank: 2, col: '#77787a' },
  minor: { w: 6.5, rank: 1, col: '#7c7c7d' },
  busway: { w: 6.5, rank: 1, col: '#88888a' },
  service: { w: 4, rank: 0, col: '#828283' },
  track: { w: 3, rank: 0, col: '#a99b7f' },
  pedestrian: { w: 5, rank: 0, col: '#bdb6a8' },
  rail: { w: 3.4, rank: -1, col: '#8e8881', rail: true },
};
export function section(key, p) {
  const st = STYLE[key], S = SECTION[key];
  if (!S) return { lanes: 1, w: st.w, lw: st.w };
  const ow = p.oneway === 1 || p.oneway === -1;
  let lanes = ow ? S[0] : S[2], w = ow ? S[1] : S[3];
  if (p.ramp) { lanes = ow ? 1 : 2; w = ow ? (st.rank >= 5 ? 6.5 : 5) : 7.5; } // alça: uma faixa larga + acostamentos
  return { lanes, w, lw: Math.min(3.6, (w - (st.rank >= 5 ? 1.8 : 0.6)) / lanes) };
}
export function classify(p) {
  let key = p.class;
  if (key === 'path') key = p.subclass === 'pedestrian' ? 'pedestrian' : null;
  if (key === 'transit') key = 'rail';
  return key && STYLE[key] ? key : null;
}
/** O que a fase atual desenha a partir da via (a camada de diagnóstico usa a mesma regra). */
export function drawn(key, p) {
  if (!key) return { ok: false, why: 'classe não desenhada (só vias de carro, serviço, trilha e calçadão)' };
  if (STYLE[key].rail) return { ok: false, why: 'trilho: ainda não modelado no Ruas 2.0' };
  if (p.brunnel === 'tunnel') return { ok: false, why: 'túnel: ainda não modelado no Ruas 2.0 (desenhar no chão seria errado)' };
  return { ok: true };
}

// asfalto é um material só (tom por via virava mancha onde as pistas se sobrepõem); muda só o que é outro material
const ASPHALT = '#8f9297';
const paveCol = (key) => (key === 'track' || key === 'pedestrian' ? STYLE[key].col : ASPHALT);
const TOP = { asphalt: 0.18, other: 0.14 }; // m: topo da plataforma acima do chão (P1)
const FOOT = -0.05;             // m: pé da borda arredondada, abaixo do chão
const RB = 0.9;                 // m: largura da borda arredondada
const BEV = [0, 45, 90].map((a) => (a * Math.PI) / 180); // amostras do quarto de elipse (pé → topo)
const STEP = 4;                 // m entre seções nas retas
const KEEP_DA = (3 * Math.PI) / 180; // giro máximo entre seções (3°)
const DS = 0.5;                 // m: reamostragem do eixo para o alisamento
const SIGMA_MIN = 2;            // m: alisamento mínimo (H5)
const RMIN_PAD = 1.5;           // m: Rmin = w/2 + 1,5 m (H2)
const ARC_DA = Math.PI / 60;    // deflexão entre pontos do arco base (3°), antes da reamostragem
const STRIP = 5;                // m: largura máxima de cada faixa de triângulos do topo (relevo no meio da pista)
const CAP_SAG = 0.03;           // m: flecha máxima da meia-lua entre fatias
const THROUGH = Math.cos(Math.PI / 4); // continuação de uma via num nó: até 45° de deflexão
const JUNCTION_TOL = 0.25;      // H2 em entroncamento: E ≤ w/4

// ---------------------------------------------------------------- modelo por tile (coordenadas do tile z14)
const models = new Map();
/** getTiles: async () => [{dx, dy, layers}] (central + 8 vizinhos). mRaw: metros por unidade do tile. */
export function roadModel(key, getTiles, mRaw) {
  let p = models.get(key);
  if (!p) {
    p = getTiles().then((tiles) => buildModel(tiles, mRaw));
    p.catch(() => models.delete(key));
    models.set(key, p);
    while (models.size > 4) models.delete(models.keys().next().value);
  }
  return p;
}

const unit = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

// Cada tile entra recortado na própria área (sem a margem do MVT, que duplicaria vias) e deslocado para as
// coordenadas do tile central: as vias que cruzam a divisa viram pedaços que se encontram no mesmo ponto.
function buildModel(tiles, mRaw) {
  const T0 = tiles.find((t) => t.dx === 0 && t.dy === 0)?.layers.transportation;
  if (!T0) return { ext: 4096, mRaw, chains: [] };
  const ext = T0.extent;
  const pieces = [];
  for (const { dx, dy, layers } of tiles) {
    const T = layers?.transportation;
    if (!T) continue;
    const sc = ext / T.extent, ox = dx * ext, oy = dy * ext, TE = T.extent;
    const exact = (v) => (Math.abs(v) < 1e-6 ? 0 : Math.abs(v - TE) < 1e-6 ? TE : v);
    for (const ft of T.features) {
      if (ft.type !== 2) continue;
      const p = ft.props, key = classify(p);
      if (!drawn(key, p).ok) continue;
      const w = section(key, p).w;
      for (const run of ft.geom) for (const r of clipLine(run, TE)) {
        const pts = [];
        for (const q of r) {
          const x = exact(q[0]) * sc + ox, y = exact(q[1]) * sc + oy, l = pts[pts.length - 1];
          if (!l || Math.hypot(x - l[0], y - l[1]) > 1e-4) pts.push([x, y]);
        }
        if (pts.length < 2) continue;
        // mesma seção = pode emendar (H7)
        const sig = `${key}|${p.ramp ? 1 : 0}|${w}|${p.brunnel || ''}|${Number(p.layer) || 0}`;
        pieces.push({ key, p, w, pts, sig, org: [ox, oy] });
      }
    }
  }
  weldBorders(pieces, ext);

  // nós: pontas de pedaço (chave com ~1/4 de unidade de tolerância)
  const ck = (q) => `${Math.round(q[0] * 4)},${Math.round(q[1] * 4)}`;
  const nodes = new Map();
  pieces.forEach((pc, i) => {
    const n = pc.pts.length;
    for (const e of [0, 1]) {
      const q = e ? pc.pts[n - 1] : pc.pts[0], r = e ? pc.pts[n - 2] : pc.pts[1];
      const k = ck(q);
      let l = nodes.get(k);
      if (!l) nodes.set(k, (l = []));
      l.push({ i, e, dir: unit(r[0] - q[0], r[1] - q[1]), hw: pc.w / 2 });
    }
  });

  // H7: em cada nó, emenda a continuação mais reta entre pontas de mesma seção
  const link = pieces.map(() => [null, null]);
  for (const l of nodes.values()) {
    if (l.length < 2) continue;
    const cand = [];
    for (let a = 0; a < l.length; a++) for (let b = a + 1; b < l.length; b++) {
      const A = l[a], B = l[b];
      if (pieces[A.i].sig !== pieces[B.i].sig) continue;
      const dot = A.dir[0] * B.dir[0] + A.dir[1] * B.dir[1]; // −1 = seguem retas
      if (-dot >= THROUGH) cand.push([dot, A, B]);
    }
    cand.sort((u, v) => u[0] - v[0]);
    for (const [, A, B] of cand) {
      if (link[A.i][A.e] || link[B.i][B.e]) continue;
      link[A.i][A.e] = B; link[B.i][B.e] = A;
    }
  }

  // cadeias: percorre os pedaços emendados (cadeia fechada = anel, ex.: rotatória)
  const seen = new Uint8Array(pieces.length), chains = [];
  const walk = (i0, e0) => { // entra no pedaço i0 pela ponta e0
    const pts = [], bnd = new Set(); // bnd: índices das emendas entre pedaços
    let i = i0, e = e0, closed = false;
    for (;;) {
      seen[i] = 1;
      const P = e === 0 ? pieces[i].pts : pieces[i].pts.slice().reverse();
      if (pts.length) bnd.add(pts.length - 1);
      for (let k = pts.length ? 1 : 0; k < P.length; k++) pts.push(P[k]);
      const nx = link[i][1 - e];
      if (!nx) break;
      if (nx.i === i0 && nx.e === e0) { closed = true; break; }
      if (seen[nx.i]) break;
      i = nx.i; e = nx.e;
    }
    return { pts, bnd, closed };
  };
  for (let i = 0; i < pieces.length; i++) {
    if (seen[i]) continue;
    // volta até a ponta solta (ou dá a volta no anel)
    let j = i, e = 0, guard = 0;
    while (link[j][e] && guard++ < pieces.length) {
      const b = link[j][e];
      if (b.i === i && guard > 1) break;
      j = b.i; e = 1 - b.e;
    }
    const { pts, bnd, closed: ring } = walk(j, e);
    const pc = pieces[j], closed = ring && pts.length > 3;
    if (closed) { pts.pop(); bnd.add(0); } // último = primeiro; o início vira emenda
    if (pts.length < 2) continue;
    // só interessa o que chega perto do tile central (os vizinhos entram para a cadeia atravessar a divisa)
    const pad = ext / 8;
    if (!pts.some((q) => q[0] > -pad && q[1] > -pad && q[0] < ext + pad && q[1] < ext + pad)) continue;
    chains.push({ key: pc.key, w: pc.w, closed, pts, bnd });
  }

  // vértice de cadeia que é entroncamento (sobra ponta de outra via no nó) → H2 com w/4
  for (const ch of chains) {
    const n = ch.pts.length;
    ch.junction = ch.pts.map((q, k) => {
      const own = (ch.bnd.has(k) ? 2 : 0) + (!ch.closed && (k === 0 || k === n - 1) ? 1 : 0);
      return (nodes.get(ck(q))?.length ?? 0) > own;
    });
    ch.samples = smoothAxis(baseAxis(ch, mRaw), ch.closed, ch.w / 2, mRaw);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of ch.samples) { if (s.x < x0) x0 = s.x; if (s.x > x1) x1 = s.x; if (s.y < y0) y0 = s.y; if (s.y > y1) y1 = s.y; }
    const pad = ch.w / 2 / mRaw;
    ch.box = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  }
  return { ext, mRaw, chains };
}

// A mesma via recortada em dois tiles vizinhos cruza a divisa em pontos levemente diferentes (cada tile tem a sua
// geometria quantizada): junta cada ponta de um lado com a mais próxima do outro (até 2 unidades) no ponto médio.
function weldBorders(pieces, ext) {
  const ends = new Map();
  for (const pc of pieces) for (const q of [pc.pts[0], pc.pts[pc.pts.length - 1]]) for (const ax of [0, 1]) {
    const v = q[ax] / ext;
    if (v !== Math.round(v)) continue;
    const k = `${ax}:${v}`;
    let l = ends.get(k);
    if (!l) ends.set(k, (l = []));
    l.push({ q, ax, a: q[1 - ax], side: q[ax] === pc.org[ax] ? 1 : 0 });
  }
  for (const l of ends.values()) {
    const s0 = l.filter((e) => e.side === 0), s1 = l.filter((e) => e.side === 1), used = new Set();
    for (const e of s0) {
      let best = null, bd = 2;
      for (const f of s1) if (!used.has(f) && Math.abs(f.a - e.a) < bd) { bd = Math.abs(f.a - e.a); best = f; }
      if (!best) continue;
      used.add(best);
      const m = (e.a + best.a) / 2;
      e.q[1 - e.ax] = m; best.q[1 - best.ax] = m;
    }
  }
}

// ---------------------------------------------------------------- H1–H4: eixo base em tangentes + arcos
// Devolve a polilinha do eixo base (unidades do tile); cadeia fechada: sem repetir o primeiro ponto.
function baseAxis(ch, mRaw) {
  const P = ch.pts, n = P.length, closed = ch.closed, hw = ch.w / 2 / mRaw, rMin = hw + RMIN_PAD / mRaw;
  const idx = (k) => (k + n) % n;
  const nSeg = closed ? n : n - 1;
  const segL = [], segD = [];
  for (let k = 0; k < nSeg; k++) {
    const a = P[k], b = P[idx(k + 1)];
    segL.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
    segD.push(unit(b[0] - a[0], b[1] - a[1]));
  }
  // deflexão em cada vértice (0 nas pontas de cadeia aberta)
  const t = new Float64Array(n), sgn = new Int8Array(n), RE = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    if (!closed && (k === 0 || k === n - 1)) continue;
    const a = segD[idx(k - 1) % nSeg], b = segD[k % nSeg];
    const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])), cr = a[0] * b[1] - a[1] * b[0];
    const D = Math.acos(dot);
    if (D < 1e-4) continue;
    const h = Math.min(D / 2, Math.PI / 2 - 1e-3);
    t[k] = Math.tan(h); sgn[k] = cr > 0 ? 1 : -1;
    const tol = ch.junction[k] ? hw * 2 * JUNCTION_TOL : hw; // H2
    RE[k] = Math.max(rMin, tol / (1 / Math.cos(h) - 1));
  }
  // H3/H4: raio máximo; segmento curto é dividido para os dois vértices terem o mesmo raio…
  const R = new Float64Array(n), T = new Float64Array(n);
  const segOf = (k, side) => (side < 0 ? (closed || k > 0 ? idx(k - 1) % nSeg : -1) : (closed || k < n - 1 ? k % nSeg : -1));
  for (let k = 0; k < n; k++) {
    if (!t[k]) continue;
    let r = RE[k];
    for (const s of [-1, 1]) {
      const j = segOf(k, s);
      if (j < 0) continue;
      const other = s < 0 ? idx(k - 1) : idx(k + 1);
      r = Math.min(r, segL[j] / (t[k] + t[other]));
    }
    R[k] = r; T[k] = r * t[k];
  }
  // …e o que sobrou de um lado volta para o vizinho (uma varredura: só cresce dentro da folga atual)
  for (let k = 0; k < n; k++) {
    if (!t[k] || R[k] >= RE[k]) continue;
    let r = RE[k];
    for (const s of [-1, 1]) {
      const j = segOf(k, s);
      if (j < 0) continue;
      const other = s < 0 ? idx(k - 1) : idx(k + 1);
      r = Math.min(r, (segL[j] - T[other]) / t[k]);
    }
    if (r > R[k]) { R[k] = r; T[k] = r * t[k]; }
  }

  const out = [];
  const push = (x, y) => { const l = out[out.length - 1]; if (!l || Math.hypot(x - l[0], y - l[1]) > 1e-6) out.push([x, y]); };
  const arc = (k) => { // do PC ao PT do vértice k
    const a = segD[idx(k - 1) % nSeg], r = R[k], g = sgn[k], q = P[k];
    const pc = [q[0] - a[0] * T[k], q[1] - a[1] * T[k]];
    const o = [pc[0] - a[1] * r * g, pc[1] + a[0] * r * g];
    const D = 2 * Math.atan(t[k]), m = Math.max(1, Math.ceil(D / ARC_DA));
    const vx = pc[0] - o[0], vy = pc[1] - o[1];
    for (let s = 0; s <= m; s++) {
      const th = (g * D * s) / m, c = Math.cos(th), si = Math.sin(th);
      push(o[0] + vx * c - vy * si, o[1] + vx * si + vy * c);
    }
  };
  if (!closed) push(P[0][0], P[0][1]);
  for (let k = closed ? 0 : 1; k < (closed ? n : n - 1); k++) {
    if (T[k]) arc(k); else push(P[k][0], P[k][1]);
  }
  if (!closed) push(P[n - 1][0], P[n - 1][1]);
  else if (out.length > 1) { const a = out[0], b = out[out.length - 1]; if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) out.pop(); }
  return out;
}

// ---------------------------------------------------------------- H5/H6: curvatura contínua e seções
// Reamostra o eixo base a cada DS, alisa com gaussiana (ponta de cadeia aberta: reflexão ímpar — a ponta fica
// no lugar e a via segue reta além dela) e escolhe as seções. Devolve { x, y, tx, ty, el, er } (unidades do tile;
// el/er = até onde vão as bordas esquerda/direita). Cadeia fechada: a última seção repete a primeira.
function smoothAxis(poly, closed, hwM, mRaw) {
  const hw = hwM / mRaw;
  const np = poly.length, nSeg = closed ? np : np - 1;
  const cum = [0];
  for (let k = 0; k < nSeg; k++) { const a = poly[k], b = poly[(k + 1) % np]; cum.push(cum[k] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const Ltot = cum[nSeg];
  const h0 = DS / mRaw;
  const N = Math.max(2, Math.ceil(Ltot / h0)), h = Ltot / N;
  const M = closed ? N : N + 1;
  const X = new Float64Array(M), Y = new Float64Array(M);
  for (let i = 0, k = 0; i < M; i++) {
    const s = i * h;
    while (k < nSeg - 1 && cum[k + 1] < s) k++;
    const a = poly[k], b = poly[(k + 1) % np], L = cum[k + 1] - cum[k], u = L > 0 ? Math.min(1, Math.max(0, (s - cum[k]) / L)) : 0;
    X[i] = a[0] + (b[0] - a[0]) * u; Y[i] = a[1] + (b[1] - a[1]) * u;
  }
  // gaussiana
  const sig = Math.max(SIGMA_MIN, hwM / 2) / mRaw / h, K = Math.min(Math.ceil(3 * sig), closed ? Math.floor((M - 1) / 2) : 4 * M);
  let SX = X, SY = Y;
  if (K >= 1 && M > 3) {
    const wk = new Float64Array(K + 1);
    let wsum = 0;
    for (let j = 0; j <= K; j++) { wk[j] = Math.exp(-(j * j) / (2 * sig * sig)); wsum += j ? 2 * wk[j] : wk[j]; }
    const at = (i, A) => { // reflexão ímpar nas pontas (aberta) ou volta (fechada)
      if (closed) return A[((i % M) + M) % M];
      let base = 0, sgn = 1;
      for (let g = 0; g < 8 && (i < 0 || i > M - 1); g++) {
        if (i < 0) { base += sgn * 2 * A[0]; sgn = -sgn; i = -i; } else { base += sgn * 2 * A[M - 1]; sgn = -sgn; i = 2 * (M - 1) - i; }
      }
      i = Math.max(0, Math.min(M - 1, i));
      return base + sgn * A[i];
    };
    SX = new Float64Array(M); SY = new Float64Array(M);
    for (let i = 0; i < M; i++) {
      let sx = wk[0] * X[i], sy = wk[0] * Y[i];
      for (let j = 1; j <= K; j++) { sx += wk[j] * (at(i - j, X) + at(i + j, X)); sy += wk[j] * (at(i - j, Y) + at(i + j, Y)); }
      SX[i] = sx / wsum; SY[i] = sy / wsum;
    }
    if (!closed) { SX[0] = X[0]; SY[0] = Y[0]; SX[M - 1] = X[M - 1]; SY[M - 1] = Y[M - 1]; }
  }
  // direção e curvatura (diferenças centradas)
  const TX = new Float64Array(M), TY = new Float64Array(M), KA = new Float64Array(M);
  const pt = (i) => (closed ? ((i % M) + M) % M : Math.max(0, Math.min(M - 1, i)));
  for (let i = 0; i < M; i++) {
    const a = pt(i - 1), b = pt(i + 1);
    const [tx, ty] = unit(SX[b] - SX[a], SY[b] - SY[a]);
    TX[i] = tx; TY[i] = ty;
  }
  for (let i = 0; i < M; i++) {
    const a = pt(i - 1), b = pt(i + 1);
    if (a === b) continue;
    const cr = TX[a] * TY[b] - TY[a] * TX[b], dt = TX[a] * TX[b] + TY[a] * TY[b];
    const ds = Math.hypot(SX[b] - SX[a], SY[b] - SY[a]) || 1e-9;
    KA[i] = Math.atan2(cr, dt) / ds; // > 0: centro da curva à esquerda (−ty, tx)
  }
  // seções: a cada 2° de giro ou STEP metros
  const out = [];
  const keep = (i) => {
    const k = KA[i], el = k > 0 ? Math.min(hw, 0.9 / k) : hw, er = k < 0 ? Math.min(hw, -0.9 / k) : hw;
    out.push({ x: SX[i], y: SY[i], tx: TX[i], ty: TY[i], el, er });
  };
  keep(0);
  let turn = 0, len = 0;
  const stepU = STEP / mRaw;
  for (let i = 1; i < M; i++) {
    const a = i - 1;
    turn += Math.abs(Math.atan2(TX[a] * TY[i] - TY[a] * TX[i], TX[a] * TX[i] + TY[a] * TY[i]));
    len += h;
    const last = i === M - 1;
    // a próxima já passaria do limite → guarda esta
    const nx = last ? 0 : Math.abs(Math.atan2(TX[i] * TY[i + 1] - TY[i] * TX[i + 1], TX[i] * TX[i + 1] + TY[i] * TY[i + 1]));
    if (last || turn + nx > KEEP_DA || len + h > stepU + 1e-9) { keep(i); turn = 0; len = 0; }
  }
  if (closed) out.push({ ...out[0] });
  return out;
}

// ---------------------------------------------------------------- malha de um bloco z16
// Vértice da plataforma: [x, z, dy, hx, hb, hz] (metros do bloco). Altura = chão + dy; normal = normalizar
// hb·(−∂gh/∂x, 1, −∂gh/∂z) + (hx, 0, hz) — perfil (P1) somado à inclinação do chão (P2).
const profile = (d, rb, h) => { // d = distância (m) para dentro a partir da borda (≥ 0) → [dy, a, b]
  if (d >= rb) return [FOOT + h, 0, 1 / h];
  const u = 1 - d / rb, v = Math.sqrt(Math.max(0, 1 - u * u));
  return [FOOT + h * v, u / rb, v / h];
};

/**
 * env: { toChunk(layerE) → (q → unidades do bloco), m (metros por unidade do bloco), S (lado do bloco em m),
 *        gh(x, z) altura do chão, gn(x, z) normal do chão, L(hex) → cor linear }.
 * Cada triângulo é recortado no quadrado do bloco: nada sobra para fora nem falta na emenda com o vizinho.
 * Devolve { paint: [{ pts (unidades do bloco), w }] } — calçada pintada no chão ao longo do eixo novo.
 */
export function buildRoads(model, env, rm) {
  const { m, S, gh, gn, L } = env, toC = env.toChunk(model.ext), mR = model.mRaw;
  const paint = [];
  const c0 = toC([0, 0]), c1 = toC([model.ext, model.ext]);
  const lo = [c0[0] * m, c0[1] * m], kx = ((c1[0] - c0[0]) * m) / model.ext, ky = ((c1[1] - c0[1]) * m) / model.ext;
  const visible = (b, marg = 0) => { // caixa (unidades do tile) cruza o bloco (com margem em metros)?
    const x0 = lo[0] + b[0] * kx, z0 = lo[1] + b[1] * ky, x1 = lo[0] + b[2] * kx, z1 = lo[1] + b[3] * ky;
    return Math.max(x0, x1) >= -marg && Math.max(z0, z1) >= -marg && Math.min(x0, x1) <= S + marg && Math.min(z0, z1) <= S + marg;
  };

  const dirM = (x, y) => unit(x * kx, y * ky);

  const inside = (q) => q[0] >= 0 && q[0] <= S && q[1] >= 0 && q[1] <= S;
  const put = (q, col) => {
    const g = gn(q[0], q[1]), gx = -g[0] / g[1], gz = -g[2] / g[1];
    const nx = q[3] - q[4] * gx, ny = q[4], nz = q[5] - q[4] * gz, l = Math.hypot(nx, ny, nz) || 1;
    return rm.v(q[0], gh(q[0], q[1]) + q[2], q[1], nx / l, ny / l, nz / l, col);
  };
  const vid = (q, col) => (q.id ?? (q.id = put(q, col)));
  const tri = (A, B, C, col) => {
    if (A === B || B === C || A === C) return;
    if (inside(A) && inside(B) && inside(C)) { rm.tri(vid(A, col), vid(B, col), vid(C, col), 0, 1, 0); return; }
    if (Math.max(A[0], B[0], C[0]) < 0 || Math.min(A[0], B[0], C[0]) > S || Math.max(A[1], B[1], C[1]) < 0 || Math.min(A[1], B[1], C[1]) > S) return;
    const Pg = clipBox([A, B, C], S);
    if (Pg.length < 3) return;
    const ids = Pg.map((q) => (q === A || q === B || q === C ? vid(q, col) : put(q, col)));
    for (let k = 1; k < Pg.length - 1; k++) rm.tri(ids[0], ids[k], ids[k + 1], 0, 1, 0);
  };

  // ---- pistas (P1/P2): seção = borda esquerda arredondada → topo → borda direita; meia-lua nas pontas soltas
  for (const ch of model.chains) {
    if (!visible(ch.box)) continue;
    const pc = paveCol(ch.key), col = L(pc), h = (pc === ASPHALT ? TOP.asphalt : TOP.other) - FOOT;
    const hwM = ch.w / 2, H = Math.max(1, Math.ceil((hwM - RB) / STRIP));
    // pontos de meia seção, da borda (raio rad, em metros) até o centro, na direção unitária d (tile) a partir de c
    const half = (cx, cy, dx, dy, rad) => {
      const rb = Math.min(RB, 0.5 * rad), om = dirM(dx, dy), r = [];
      const at = (o, pr) => r.push([lo[0] + (cx + (dx * o) / mR) * kx, lo[1] + (cy + (dy * o) / mR) * ky, pr[0], pr[1] * om[0], pr[2], pr[1] * om[1]]);
      for (const al of BEV) { const d = rb * (1 - Math.cos(al)); at(rad - d, profile(d, rb, h)); }
      for (let j = H - 1; j >= 1; j--) at(((rad - rb) * j) / H, profile(rb, rb, h));
      at(0, profile(rb, rb, h));
      return r;
    };
    const row = (s) => { // esquerda → direita (o centro é um ponto só)
      const L_ = half(s.x, s.y, -s.ty, s.tx, s.el * mR), R_ = half(s.x, s.y, s.ty, -s.tx, s.er * mR);
      R_.pop();
      return L_.concat(R_.reverse());
    };
    const S0 = ch.samples;
    let prev = row(S0[0]);
    const first = prev;
    for (let i = 1; i < S0.length; i++) {
      const cur = ch.closed && i === S0.length - 1 ? first : row(S0[i]);
      for (let k = 0; k < cur.length - 1; k++) { tri(prev[k], cur[k], prev[k + 1], col); tri(prev[k + 1], cur[k], cur[k + 1], col); }
      prev = cur;
    }
    const nBody = rm.i.length;
    if (!ch.closed) for (const [s, rw, sg] of [[S0[0], first, -1], [S0[S0.length - 1], prev, 1]]) {
      // meia-lua: de θ=+90° (lado esquerdo da seção) a −90° (direito), girando por fora da ponta
      const nH = H + BEV.length, ox = s.tx * sg, oy = s.ty * sg, lx = -s.ty, ly = s.tx;
      const ringL = rw.slice(0, nH), ringR = rw.slice(rw.length - nH).reverse();
      const radM = Math.max(s.el, s.er) * mR, nW = Math.max(4, Math.ceil(Math.PI / (2 * Math.acos(Math.max(0, 1 - CAP_SAG / radM)))));
      let A = ringL;
      for (let w = 1; w <= nW; w++) {
        const th = Math.PI / 2 - (Math.PI * w) / nW;
        let B;
        if (w === nW) B = ringR;
        else {
          const ct = Math.cos(th), st = Math.sin(th), rad = (th > 0 ? s.el : s.er) * mR;
          B = half(s.x, s.y, ox * ct + lx * st, oy * ct + ly * st, rad);
          B[nH - 1] = ringL[nH - 1]; // centro comum
        }
        for (let k = 0; k < nH - 2; k++) { tri(A[k], B[k], A[k + 1], col); tri(A[k + 1], B[k], B[k + 1], col); }
        tri(A[nH - 2], B[nH - 2], A[nH - 1], col);
        A = B;
      }
    }
    if (env.stats) env.stats.cap = (env.stats.cap || 0) + (rm.i.length - nBody) / 3;
    if (STYLE[ch.key].rank >= 1) paint.push({ pts: S0.map((s) => toC([s.x, s.y])), w: ch.w });
  }

  return { paint };
}

// Sutherland–Hodgman contra o quadrado [0, S]², interpolando os atributos do vértice
function clipBox(P, S) {
  for (const [ax, lim, keepLess] of [[0, 0, false], [0, S, true], [1, 0, false], [1, S, true]]) {
    const out = [];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      const ina = keepLess ? a[ax] <= lim : a[ax] >= lim, inb = keepLess ? b[ax] <= lim : b[ax] >= lim;
      if (ina) out.push(a);
      if (ina !== inb) {
        const t = (lim - a[ax]) / (b[ax] - a[ax]), q = a.map((v, k) => v + (b[k] - v) * t);
        q[ax] = lim;
        out.push(q);
      }
    }
    P = out;
    if (P.length < 3) return P;
  }
  return P;
}
