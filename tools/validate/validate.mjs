#!/usr/bin/env node
// VALIDAÇÃO AUTOMÁTICA DE TRÁFEGO — cruzamentos em desnível sobre tiles reais.
//
//   node tools/validate/validate.mjs [--city "São Paulo"] [--center lat,lng] [--radius km] [--spot lat,lng]...
//                                    [--offline] [--out pasta]
//
// O que faz, tile z14 por tile z14 (mesmos dados, mesmo modelo e mesma malha do jogo — ver tile.mjs):
//   1. LEVANTAMENTO: todo ponto onde o eixo de uma via cruza o de outra (ou de um trilho) SEM nó em comum e em
//      níveis diferentes (ponte/túnel, camada ou cota). Pontos a até 120 m um do outro formam um LOCAL
//      (complexo viário), com nº de cruzamentos, nº de níveis, alças e menor altura livre.
//   2. SIMULAÇÃO: um carro percorre TODA via de carro (rank >= 1) a cada 0,5 m, sobre a MALHA (não o modelo),
//      no eixo e nas bordas das faixas. A cota esperada usa a mesma fórmula da malha (HS em buildRoads).
//
// Regras (o carro tem de passar; valores do próprio motor em roads.js e das normas de projeto):
//   R1 pavimento contínuo ...... há piso a <= 1,0 m da cota esperada; falha >= 1 m de extensão = interrupção
//   R2 sem degrau ............... |Δy| <= 0,30 m entre amostras (0,5 m), em nós e nas divisas de tiles
//   R3 gabarito livre ........... largura das faixas x (0,4 .. 4,3 m acima do piso) sem nenhum triângulo dentro:
//                                 muro, mureta, pilar, laje, parede de túnel, aterro ou outra pista (F1 do motor,
//                                 aqui medido na malha final; 4,5 m é o mínimo físico do CONTRAN, 5,5 m o de projeto)
//   R4 mergulho/trincheira ...... o relevo não pode ficar acima do piso de uma via aberta (fora dos recortes de
//                                 trincheira), no eixo nem nas bordas das faixas: senão a passagem inferior fica
//                                 enterrada (a pista é plana na transversal; em encosta o chão sobe pela borda)
//   R5 rampa ..................... em estrutura (viaduto, alça, trincheira): i <= g·1,6 (g = rampa de projeto da
//                                 classe, DNIT/AASHTO; 1,6 = GLIM do motor), medida em 10 m; no chão segue o relevo
//                                 e só avisa acima de 25 %
//   R6 concordância vertical .... quebra de greide medida com janelas de 4 m de cada lado: aviso > 6 %, erro > 12 %
//                                 (lombada/vala; em ponte: tabuleiro em tenda ou com mergulho)
//   R7 ondulação ................ 4+ quebras alternadas (> 3 %) a menos de 15 m uma da outra
//   R8 largura ................... as bordas das faixas têm piso; faixa útil >= 2,7 m (afunilamento)
//   R9 continuidade do fluxo .... nenhuma mão única sem saída/sem entrada; nenhuma via acabando no ar
//   R10 caimento lateral ........ a seção assenta no terreno; inclinação transversal: aviso > 8 %, erro > 12 %
//       (superelevação máxima de projeto DNIT/AASHTO: 8 % usual, 12 % teto), por 3 m ou mais
//   + tudo o que o próprio motor já registra (model.breaks C1–C5 e blocks F1).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, net } from './env.mjs';
import { loadModel, buildChunk, mercX, mercY, lngOf, latOf, MZ, F, EARTH } from './tile.mjs';
import { CITIES } from '../../src/cities.js';

const STEP = 0.5, EDGE = 0.3, GAP_TOL = 1.0, STEP_MAX = 0.3, ENV_LO = 0.4, ENV_HI = 4.3, GLIM = 1.6, DECK_T = 1.1;
const KINK_W = 0.06, KINK_E = 0.12, OSC = 0.03, LANE_MIN = 2.7, LINK = 120, CELL = 4, CROSS_W = 0.08, CROSS_E = 0.12;
const RANK = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, minor: 1 };
const smooth = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };

// ---------- argumentos
const args = process.argv.slice(2), opt = { radius: 5, spots: [], out: path.join(ROOT, 'tools', 'validate', 'out') };
for (let i = 0; i < args.length; i++) {
  const a = args[i], v = () => args[++i], ll = () => { const p = v().split(',').map(Number); return { lat: p[0], lng: p[1] }; };
  if (a === '--city') opt.city = v(); else if (a === '--center') opt.center = ll(); else if (a === '--radius') opt.radius = +v();
  else if (a === '--spot') opt.spots.push(ll()); else if (a === '--offline') net.offline = true; else if (a === '--out') opt.out = path.resolve(v());
  else { console.error(`opção desconhecida: ${a}`); process.exit(2); }
}
const city = CITIES.find((c) => c.name.toLowerCase() === (opt.city || 'São Paulo').toLowerCase());
if (!city && !opt.center && !opt.spots.length) { console.error(`cidade não encontrada: ${opt.city}`); process.exit(2); }
const center = opt.center || opt.spots[0] || { lat: city.lat, lng: city.lng };
const label = opt.spots.length ? `${opt.spots.length} ponto(s)` : `${opt.center ? `${center.lat},${center.lng}` : city.name}, raio ${opt.radius} km`;

// metros num plano local (para agrupar e medir distâncias entre tiles)
const N14 = 2 ** MZ, KM = EARTH * Math.cos(center.lat * Math.PI / 180), MX0 = mercX(center.lng), MY0 = mercY(center.lat);
const tileOf = (p) => [Math.floor(mercX(p.lng) * N14), Math.floor(mercY(p.lat) * N14)];
const tiles = [];
if (opt.spots.length) { const seen = new Set(); for (const s of opt.spots) { const t = tileOf(s); if (!seen.has(t.join())) { seen.add(t.join()); tiles.push(t); } } }
else {
  const r = opt.radius * 1000 / KM * N14, cx = MX0 * N14, cy = MY0 * N14;
  for (let y = Math.floor(cy - r); y <= Math.floor(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.floor(cx + r); x++) {
    const dx = Math.max(x - cx, 0, cx - x - 1), dy = Math.max(y - cy, 0, cy - y - 1);
    if (Math.hypot(dx, dy) <= r) tiles.push([x, y]);
  }
}

// ---------- sopa de triângulos da malha do tile, com grade de busca
class Soup {
  constructor(side) { this.n = Math.ceil(side / CELL) + 1; this.cells = new Array(this.n * this.n); this.T = []; this.src = []; this.ny = []; this.mark = []; this.q = 0; }
  add(x0, y0, z0, x1, y1, z1, x2, y2, z2, src) {
    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0, vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, l = Math.hypot(cx, cy, cz);
    if (l < 1e-9) return;
    const id = this.src.length, n = this.n, c = (v) => Math.min(n - 1, Math.max(0, Math.floor(v / CELL)));
    this.T.push(x0, y0, z0, x1, y1, z1, x2, y2, z2); this.src.push(src); this.ny.push(cy / l); this.mark.push(0);
    for (let j = c(Math.min(z0, z1, z2)); j <= c(Math.max(z0, z1, z2)); j++) for (let i = c(Math.min(x0, x1, x2)); i <= c(Math.max(x0, x1, x2)); i++) (this.cells[j * n + i] ??= []).push(id);
  }
  /** piso (face de pista virada para cima) mais próximo da cota yRef na vertical de (x, z); NaN se não há */
  floorAt(x, z, yRef) {
    const n = this.n, i = Math.floor(x / CELL), j = Math.floor(z / CELL);
    if (i < 0 || j < 0 || i >= n || j >= n) return NaN;
    const l = this.cells[j * n + i], T = this.T;
    let best = NaN, bd = Infinity;
    if (l) for (const id of l) {
      if (this.src[id] !== 0 || this.ny[id] < 0.5) continue;
      const o = id * 9, x0 = T[o], z0 = T[o + 2], x1 = T[o + 3], z1 = T[o + 5], x2 = T[o + 6], z2 = T[o + 8];
      const d = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2);
      if (Math.abs(d) < 1e-9) continue;
      const a = ((z1 - z2) * (x - x2) + (x2 - x1) * (z - z2)) / d, b = ((z2 - z0) * (x - x2) + (x0 - x2) * (z - z2)) / d, c = 1 - a - b;
      if (a < -1e-3 || b < -1e-3 || c < -1e-3) continue;
      const y = a * T[o + 1] + b * T[o + 4] + c * T[o + 7], dd = Math.abs(y - yRef);
      if (dd < bd) { bd = dd; best = y; }
    }
    return best;
  }
  /** maior invasão (m de altura) de qualquer triângulo no retângulo vertical [a..b] x [ylo..yhi] */
  hit(ax, az, bx, bz, ylo, yhi) {
    const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
    if (len2 < 1e-6) return null;
    const n = this.n, T = this.T, q = ++this.q, c = (v) => Math.min(n - 1, Math.max(0, Math.floor(v / CELL)));
    let best = null;
    for (let j = c(Math.min(az, bz)); j <= c(Math.max(az, bz)); j++) for (let i = c(Math.min(ax, bx)); i <= c(Math.max(ax, bx)); i++) {
      const l = this.cells[j * n + i];
      if (l) for (const id of l) {
        if (this.mark[id] === q) continue; this.mark[id] = q;
        const o = id * 9;
        if (Math.max(T[o + 1], T[o + 4], T[o + 7]) <= ylo || Math.min(T[o + 1], T[o + 4], T[o + 7]) >= yhi) continue;
        let t0 = Infinity, t1 = -Infinity, y0 = 0, y1 = 0, lo = Infinity, hi = -Infinity, np = 0;
        for (let e = 0; e < 3; e++) {
          const p = o + e * 3, r = o + ((e + 1) % 3) * 3;
          const sp = (T[p] - ax) * dz - (T[p + 2] - az) * dx, sr = (T[r] - ax) * dz - (T[r + 2] - az) * dx;
          if ((sp < 0) === (sr < 0)) continue;
          const f = sp / (sp - sr), X = T[p] + (T[r] - T[p]) * f, Z = T[p + 2] + (T[r + 2] - T[p + 2]) * f, Y = T[p + 1] + (T[r + 1] - T[p + 1]) * f;
          const t = ((X - ax) * dx + (Z - az) * dz) / len2;
          if (t < t0) { t0 = t; y0 = Y; } if (t > t1) { t1 = t; y1 = Y; }
          lo = Math.min(lo, Y); hi = Math.max(hi, Y); np++;
        }
        if (np < 2 || t1 < 0 || t0 > 1) continue;
        if (t1 - t0 > 1e-6) { // corta o plano num segmento inclinado: só o pedaço dentro do trecho
          const ya = y0 + (y1 - y0) * ((Math.max(0, t0) - t0) / (t1 - t0)), yb = y0 + (y1 - y0) * ((Math.min(1, t1) - t0) / (t1 - t0));
          lo = Math.min(ya, yb); hi = Math.max(ya, yb);
        }
        const h = Math.min(yhi, hi) - Math.max(ylo, lo);
        if (h > 0.05 && (!best || h > best.h)) best = { h, id, lo, hi };
      }
    }
    return best;
  }
  what(id) {
    const ny = this.ny[id];
    if (this.src[id] === 0) return ny > 0.5 ? 'outra pista atravessa' : ny < -0.5 ? 'teto de túnel baixo' : 'parede de túnel';
    return Math.abs(ny) < 0.3 ? 'muro, mureta ou pilar' : ny < 0 ? 'laje ou viga baixa' : 'topo de estrutura';
  }
}

// ---------- acumuladores globais
const crossings = [], findings = [], names = [], seams = [];
const totals = { tiles: 0, lines: 0, km: 0, tris: 0, samples: 0 };

async function runTile(tx, ty) {
  const t = await loadModel(tx, ty);
  if (!t.model) return;
  const { model, side, S, ext } = t, k = side / ext;
  const pos = (x, z) => { const mx = (tx + x / side) / N14, my = (ty + z / side) / N14; return { lat: +latOf(my).toFixed(6), lng: +lngOf(mx).toFixed(6), X: (mx - MX0) * KM, Z: (my - MY0) * KM }; };
  // PEÇAS DO ACHADO (camada "Erros da validação" do jogo): o eixo de cada via envolvida num raio de 35 m do
  // ponto, em metros relativos a ele [dx, y, dz] (y = cota absoluta do eixo), e o triângulo que bloqueia. O
  // número da via é o índice em model.lines do tile (o mesmo das ferramentas de diagnóstico).
  const lineIx = new Map(model.lines.map((l, i) => [l, i])), SGC = 20, segGrid = new Map();
  model.lines.forEach((l, li) => {
    const P = l.pts;
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1];
      for (let gx = Math.floor(Math.min(a[0], b[0]) * k / SGC); gx <= Math.floor(Math.max(a[0], b[0]) * k / SGC); gx++)
        for (let gz = Math.floor(Math.min(a[1], b[1]) * k / SGC); gz <= Math.floor(Math.max(a[1], b[1]) * k / SGC); gz++) { const c = gx * 65536 + gz; let o = segGrid.get(c); if (!o) segGrid.set(c, o = []); o.push(li, i); }
    }
  });
  const r1 = (v) => Math.round(v * 10) / 10;
  const pathNear = (ln, x, z, R = 35) => {
    const P = ln.pts, runs = []; let cur = null;
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * k / 2));
      for (let j = i ? 1 : 0; j <= n; j++) {
        const u = j / n, px = (a[0] + (b[0] - a[0]) * u) * k, pz = (a[1] + (b[1] - a[1]) * u) * k, py = a[2] + a[4] + (b[2] + b[4] - a[2] - a[4]) * u;
        if (Math.hypot(px - x, pz - z) <= R) { if (!cur) runs.push(cur = []); cur.push([r1(px - x), r1(py), r1(pz - z)]); } else cur = null;
      }
    }
    return runs;
  };
  const nearLines = (x, z, R, skip, max) => {
    const best = new Map();
    for (let gx = Math.floor((x - R) / SGC); gx <= Math.floor((x + R) / SGC); gx++) for (let gz = Math.floor((z - R) / SGC); gz <= Math.floor((z + R) / SGC); gz++) {
      const o = segGrid.get(gx * 65536 + gz); if (!o) continue;
      for (let q = 0; q < o.length; q += 2) {
        const ln = model.lines[o[q]]; if (ln === skip) continue;
        const a = ln.pts[o[q + 1]], b = ln.pts[o[q + 1] + 1], ax = a[0] * k, az = a[1] * k, dx = b[0] * k - ax, dz = b[1] * k - az;
        const u = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))), d = Math.hypot(x - ax - dx * u, z - az - dz * u);
        if (d <= R && d < (best.get(ln) ?? Infinity)) best.set(ln, d);
      }
    }
    return [...best.entries()].sort((a, b) => a[1] - b[1]).slice(0, max).map((e) => e[0]);
  };
  const part = (r, ln, x, z) => ({ r, i: lineIx.get(ln) ?? -1, cls: ln.st.rail ? 'trilho' : ln.p.class, kind: ln.kind || '', layer: ln.layer ?? 0, w: ln.w, ramp: ln.p.ramp ? 1 : 0, oneway: ln.p.oneway || 0, p: pathNear(ln, x, z) });
  const add = (type, sev, x, z, d, ln, note = '', more = []) => {
    const parts = [];
    if (ln) parts.push(part('via', ln, x, z));
    for (const m of more) if (m) parts.push(m.ln ? part(m.r, m.ln, x, z) : m);
    if (!parts.length) for (const n of nearLines(x, z, 6, null, 3)) parts.push(part('via no ponto', n, x, z));
    let y = null, bd = Infinity; // cota do ponto: a do eixo mais perto dele, na 1ª peça
    for (const r of parts[0]?.p || []) for (const q of r) { const dd = q[0] * q[0] + q[2] * q[2]; if (dd < bd) { bd = dd; y = q[1]; } }
    findings.push({ type, sev, ...pos(x, z), y, tile: `${MZ}/${tx}/${ty}`, loc: [r1(x), r1(z)], d: +d.toFixed(3), cls: ln ? ln.p.class + (ln.kind ? `/${ln.kind}` : '') + (ln.p.ramp ? '/alça' : '') : '', note, n: 1, parts });
  };
  const inside = (x, z) => x >= EDGE && z >= EDGE && x <= side - EDGE && z <= side - EDGE;

  // nomes das vias (para dar nome aos locais)
  const tn = t.layers.transportation_name;
  if (tn) for (const ft of tn.features) {
    if (!ft.props.name || RANK[ft.props.class] === undefined) continue;
    for (const r of ft.geom) for (const q of r) if (q[0] >= 0 && q[1] >= 0 && q[0] < tn.extent && q[1] < tn.extent) { const p = pos(q[0] / tn.extent * side, q[1] / tn.extent * side); names.push({ X: p.X, Z: p.Z, name: ft.props.name, rank: RANK[ft.props.class] }); }
  }

  // ---- 1. levantamento dos cruzamentos em desnível (eixos que se cruzam sem nó em comum)
  {
    const SG = 40 / k, sg = new Map(), segs = [];
    for (const ln of model.lines) {
      if (!(ln.st.rail || ln.st.rank >= 1)) continue;
      const P = ln.pts;
      for (let i = 0; i < P.length - 1; i++) {
        const a = P[i], b = P[i + 1], id = segs.length; segs.push(ln, i);
        for (let x = Math.floor(Math.min(a[0], b[0]) / SG); x <= Math.floor(Math.max(a[0], b[0]) / SG); x++) for (let y = Math.floor(Math.min(a[1], b[1]) / SG); y <= Math.floor(Math.max(a[1], b[1]) / SG); y++) { const c = x * 16411 + y; let l = sg.get(c); if (!l) sg.set(c, l = []); l.push(id); }
      }
    }
    const seen = new Set();
    for (const l of sg.values()) for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) {
      const A = segs[l[i]], B = segs[l[j]];
      if (A === B || (A.st.rail && B.st.rail)) continue;
      const pk = l[i] * 1e7 + l[j]; if (seen.has(pk)) continue; seen.add(pk);
      const a = A.pts[segs[l[i] + 1]], b = A.pts[segs[l[i] + 1] + 1], c = B.pts[segs[l[j] + 1]], d = B.pts[segs[l[j] + 1] + 1];
      if ((a[0] === c[0] && a[1] === c[1]) || (a[0] === d[0] && a[1] === d[1]) || (b[0] === c[0] && b[1] === c[1]) || (b[0] === d[0] && b[1] === d[1])) continue;
      const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-9) continue;
      const u = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, v = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const x = a[0] + rx * u, y = a[1] + ry * u;
      if (x < 0 || x >= ext || y < 0 || y >= ext) continue; // cada cruzamento pertence a um tile só
      const la = a[2] + (b[2] - a[2]) * u, lb = c[2] + (d[2] - c[2]) * v, za = la + a[4] + (b[4] - a[4]) * u, zb = lb + c[4] + (d[4] - c[4]) * v, dz = Math.abs(za - zb);
      if (!(dz >= 1.5 || A.layer !== B.layer || A.kind !== B.kind)) continue; // mesmo nível: cruzamento comum
      const hi = za > zb ? A : B, lo = za > zb ? B : A;
      const nm = (L) => (L.st.rail ? 'trilho' : L.p.class) + (L.kind === 'bridge' ? ' (viaduto)' : L.kind === 'tunnel' ? ' (túnel)' : '');
      crossings.push({ ...pos(x * k, y * k), dz, free: dz - (hi.kind === 'bridge' ? DECK_T : 0), lifts: [la, lb], hi: nm(hi), lo: nm(lo), rank: Math.max(A.st.rank, B.st.rank), ramp: !!(A.p.ramp || B.p.ramp), rail: !!(A.st.rail || B.st.rail) });
    }
  }

  // ---- malha dos 16 blocos
  const soup = new Soup(side), chunks = [], holes = [];
  for (let j = 0; j < F; j++) for (let i = 0; i < F; i++) {
    const c = await buildChunk(t, i, j);
    chunks.push(c);
    [c.rm, c.sm].forEach((M, src) => {
      const p = M.p, ix = M.i, pt = M.paint;
      for (let a = 0; a < ix.length; a += 3) {
        const A = ix[a], B = ix[a + 1], C = ix[a + 2];
        if (pt[A] && pt[B] && pt[C]) continue; // tinta não é piso nem obstáculo
        soup.add(p[A * 3] + c.ox, p[A * 3 + 1], p[A * 3 + 2] + c.oz, p[B * 3] + c.ox, p[B * 3 + 1], p[B * 3 + 2] + c.oz, p[C * 3] + c.ox, p[C * 3 + 1], p[C * 3 + 2] + c.oz, src);
      }
    });
    for (const h of c.holes) { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const q of h.pts) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[1]); z1 = Math.max(z1, q[1]); } holes.push({ ...h, x0: x0 - h.hw - 1, x1: x1 + h.hw + 1, z0: z0 - h.hw - 1, z1: z1 + h.hw + 1 }); }
    // a face atravessa a faixa de uma via que o carro percorre (a mesma seleção da simulação): erro. Em trilho,
    // calçadão ou via de serviço não há carro: é defeito de aparência, fica como aviso.
    for (const b of c.blocks) {
      const car = b.b && !b.b.st.rail && b.b.st.rank >= 1;
      add(car ? `motor: ${b.t}` : `motor: ${b.t} (via sem carros)`, car ? 'erro' : 'aviso', b.x, b.z, b.d, b.b, `invade ${b.d.toFixed(2)} m, altura ${b.h.toFixed(2)} m`, [b.a && b.a !== b.b ? { r: 'dona da face', ln: b.a } : null]);
    }
    c.rm = c.sm = null;
  }
  totals.tris += soup.src.length;
  const gh = (x, z) => chunks[Math.min(F - 1, Math.max(0, Math.floor(z / S))) * F + Math.min(F - 1, Math.max(0, Math.floor(x / S)))].gh(x, z);
  const inHole = (x, z) => {
    for (const h of holes) {
      if (x < h.x0 || x > h.x1 || z < h.z0 || z > h.z1) continue;
      for (let i = 0; i < h.pts.length - 1; i++) {
        const a = h.pts[i], b = h.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], u = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - a[0] - dx * u, z - a[1] - dz * u) <= h.hw + 0.5) return true;
      }
    }
    return false;
  };
  for (const b of model.breaks) if (b.x >= 0 && b.y >= 0 && b.x < ext && b.y < ext) add(`motor: ${b.t}`, 'erro', b.x * k, b.y * k, b.d, null, `Δ ${b.d.toFixed(2)} m`);

  // ---- 2. simulação: o carro percorre cada via sobre a malha
  const nodeY = new Map();
  // trecho contínuo com a condição ligada -> um achado só, no pior ponto
  const agg = (minN, emit) => { let n = 0, best = null; const o = { feed(on, d, s, x) { if (on) { n++; if (!best || d > best.d) best = { d, s, x }; } else o.end(); }, end() { if (n >= minN) emit(best, n * STEP); n = 0; best = null; } }; return o; };
  for (const ln of model.lines) {
    if (ln.st.rail || ln.st.rank < 1 || ln.pts.length < 2) continue;
    const P = ln.pts, yOff = 0.22 + ln.st.rank * 0.035, last = P.length - 1;
    // amostras a cada 0,5 m; cada "run" é um pedaço contínuo dentro do tile
    const runs = []; let run = null, any = false;
    const put = (x, z, lift, G, sc, end) => {
      if (!inside(x, z)) { if (run) { run.cut1 = true; run = null; } any = true; return; }
      if (!run) runs.push(run = { s: [], cut0: any, cut1: false });
      run.s.push({ x, z, lift, G, sc, end }); any = true;
    };
    for (let i = 0; i < last; i++) {
      const a = P[i], b = P[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]) * k, n = Math.max(1, Math.ceil(len / STEP));
      for (let j = i ? 1 : 0; j <= n; j++) { const u = j / n; put((a[0] + (b[0] - a[0]) * u) * k, (a[1] + (b[1] - a[1]) * u) * k, a[2] + (b[2] - a[2]) * u, a[4] + (b[4] - a[4]) * u, (a[6] || 1) + ((b[6] || 1) - (a[6] || 1)) * u, i === 0 && j === 0 ? 0 : i === last - 1 && j === n ? 1 : -1); }
    }
    totals.lines++;
    for (const { s, cut0, cut1 } of runs) {
      const n = s.length;
      if (n < 2) continue;
      totals.samples += n; totals.km += (n - 1) * STEP / 1000;
      const y = new Float64Array(n), bad = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const q = s[i], wA = smooth((Math.abs(q.lift) - 0.3) / 1.2), ref = q.G + (1 - wA) * (model.G(q.x / k, q.z / k) - q.G) + yOff + q.lift, f = soup.floorAt(q.x, q.z, ref); // cota de projeto + elevação
        q.g = gh(q.x, q.z);
        y[i] = Math.abs(f - ref) <= GAP_TOL ? f : NaN;
        const a = s[Math.max(0, i - 1)], b = s[Math.min(n - 1, i + 1)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        q.nx = -(b.z - a.z) / l; q.nz = (b.x - a.x) / l;
      }
      // R1 pavimento contínuo
      const gap = agg(2, (b, len) => add('pavimento interrompido', 'erro', b.s.x, b.s.z, len, ln, `${len.toFixed(1)} m sem piso`));
      for (let i = 0; i < n; i++) { gap.feed(y[i] !== y[i], 1, s[i]); if (y[i] !== y[i]) for (let j = Math.max(0, i - 10); j <= Math.min(n - 1, i + 10); j++) bad[j] = 1; }
      gap.end();
      // perfil sem buracos (para as medidas de rampa e concordância)
      const yi = Float64Array.from(y);
      for (let i = 0, lastOk = -1; i <= n; i++) if (i === n || yi[i] === yi[i]) {
        for (let j = lastOk + 1; j < i; j++) yi[j] = lastOk < 0 ? (i < n ? yi[i] : 0) : i === n ? yi[lastOk] : yi[lastOk] + (yi[i] - yi[lastOk]) * (j - lastOk) / (i - lastOk);
        lastOk = i;
      }
      // R2 degrau
      for (let i = 1; i < n; i++) if (y[i] === y[i] && y[i - 1] === y[i - 1] && Math.abs(y[i] - y[i - 1]) > STEP_MAX) {
        add('degrau no pavimento', 'erro', s[i].x, s[i].z, Math.abs(y[i] - y[i - 1]), ln, `${Math.abs(y[i] - y[i - 1]).toFixed(2)} m`);
        for (let j = Math.max(0, i - 10); j <= Math.min(n - 1, i + 10); j++) bad[j] = 1;
      }
      // R5 rampa (10 m)
      const lim = ln.g * GLIM + 0.01;
      const ramp = agg(2, (b) => add('rampa acima do limite', 'erro', b.s.x, b.s.z, b.d, ln, `${(b.d * 100).toFixed(1)} % (limite ${(ln.g * GLIM * 100).toFixed(1)} %)`));
      const hill = agg(2, (b) => add('ladeira íngreme (relevo)', 'aviso', b.s.x, b.s.z, b.d, ln, `${(b.d * 100).toFixed(1)} %`));
      for (let i = 10; i < n - 10; i++) {
        const sl = Math.abs(yi[i + 10] - yi[i - 10]) / (20 * STEP), st = Math.abs(s[i].lift) > 0.3, ok = !bad[i];
        ramp.feed(ok && st && sl > lim, sl, s[i]); hill.feed(ok && !st && sl > 0.25, sl, s[i]);
      }
      ramp.end(); hill.end();
      // R6 concordância vertical (janelas de 4 m) e R7 ondulação
      const A = new Float64Array(n), W = 8, peaks = [];
      for (let i = W; i < n - W; i++) A[i] = bad[i] ? 0 : (yi[i + W] - 2 * yi[i] + yi[i - W]) / (W * STEP);
      const br = ln.kind === 'bridge';
      for (const sg of [1, -1]) {
        const kink = agg(1, (b) => add(sg > 0 ? (br ? 'mergulho no tabuleiro' : 'vala (quebra côncava)') : br ? 'viaduto em tenda' : 'lombada (quebra convexa)', b.d > KINK_E ? 'erro' : 'aviso', b.s.x, b.s.z, b.d, ln, `quebra de ${(b.d * 100).toFixed(1)} % em 8 m`));
        const pk = agg(1, (b) => peaks.push({ i: b.x, a: b.d * sg }));
        for (let i = W; i < n - W; i++) { kink.feed(A[i] * sg > KINK_W, A[i] * sg, s[i]); pk.feed(A[i] * sg > OSC, A[i] * sg, s[i], i); }
        kink.end(); pk.end();
      }
      peaks.sort((a, b) => a.i - b.i);
      for (let i = 0; i < peaks.length;) {
        let j = i;
        while (j + 1 < peaks.length && peaks[j + 1].a * peaks[j].a < 0 && (peaks[j + 1].i - peaks[j].i) * STEP <= 15) j++;
        if (j - i + 1 >= 4) { const md = peaks[(i + j) >> 1], amp = peaks.slice(i, j + 1).reduce((v, p) => v + Math.abs(p.a), 0) / (j - i + 1); add('ondulação da superfície', amp > KINK_W ? 'erro' : 'aviso', s[md.i].x, s[md.i].z, amp, ln, `${j - i + 1} quebras alternadas em ${((peaks[j].i - peaks[i].i) * STEP).toFixed(0)} m, média ${(amp * 100).toFixed(1)} %`); }
        i = j + 1;
      }
      // R3 gabarito, R4 relevo sobre a pista, R8 largura
      const wall = agg(1, (b, len) => {
        const T = soup.T, o = b.x.id * 9, cx = (T[o] + T[o + 3] + T[o + 6]) / 3, cz = (T[o + 2] + T[o + 5] + T[o + 8]) / 3, x = b.s.x, z = b.s.z;
        const tri = { r: 'obstáculo', what: b.x.t, tri: [0, 1, 2].flatMap((e) => [r1(T[o + e * 3] - x), r1(T[o + e * 3 + 1]), r1(T[o + e * 3 + 2] - z)]) };
        const other = soup.src[b.x.id] === 0 ? nearLines(cx, cz, 12, ln, 1)[0] : null; // a pista dona do triângulo
        add(`barreira: ${b.x.t}`, 'erro', x, z, b.d, ln, `ocupa de ${Math.max(0, b.x.a).toFixed(2)} a ${b.x.b.toFixed(2)} m acima do piso, por ${len.toFixed(1)} m`, [tri, other ? { r: 'outra via', ln: other } : null]);
      });
      const bury = agg(4, (b, len) => add(b.x === 'no eixo' ? 'pista enterrada no relevo' : 'relevo invade a borda da pista', b.d > 0.6 ? 'erro' : 'aviso', b.s.x, b.s.z, b.d, ln, `chão ${b.d.toFixed(2)} m acima do piso ${b.x}, por ${len.toFixed(1)} m`));
      const edge = agg(8, (b, len) => add('borda da faixa sem pavimento', 'aviso', b.s.x, b.s.z, len, ln, `${len.toFixed(1)} m`));
      const tilt = agg(6, (b, len) => add('caimento lateral excessivo', b.d > CROSS_E ? 'erro' : 'aviso', b.s.x, b.s.z, b.d, ln, `${(b.d * 100).toFixed(1)} % por ${len.toFixed(1)} m`));
      const thin = agg(2, (b, len) => add('afunilamento', b.d > LANE_MIN - 2.2 ? 'erro' : 'aviso', b.s.x, b.s.z, b.d, ln, `faixa de ${(LANE_MIN - b.d).toFixed(2)} m por ${len.toFixed(1)} m`));
      for (let i = 0; i < n; i++) {
        const q = s[i], yc = y[i];
        thin.feed(ln.lw * q.sc < LANE_MIN, LANE_MIN - ln.lw * q.sc, q);
        if (yc !== yc) { wall.end(); bury.end(); edge.end(); tilt.end(); continue; }
        const half = Math.max(0.9, ln.w * q.sc / 2 - 0.6), lx = q.x - q.nx * half, lz = q.z - q.nz * half, rx = q.x + q.nx * half, rz = q.z + q.nz * half;
        const lat = inside(lx, lz) && inside(rx, rz);
        let fl = lat ? soup.floorAt(lx, lz, yc) : NaN, fr = lat ? soup.floorAt(rx, rz, yc) : NaN;
        // a seção assenta no terreno (não é plana): a borda pode estar acima/abaixo do eixo até o caimento do chão
        const etol = 0.6 + 0.4 * half;
        if (Math.abs(fl - yc) > etol) fl = NaN; if (Math.abs(fr - yc) > etol) fr = NaN;
        edge.feed(lat && (fl !== fl || fr !== fr), 1, q);
        // R10 caimento lateral (superelevação máxima de projeto: 8 %; 12 % é o teto absoluto das normas)
        const cs = fl === fl && fr === fr ? Math.max(Math.abs(fl - fr) / (2 * half), Math.abs(fl - yc) / half, Math.abs(fr - yc) / half) : 0;
        tilt.feed(cs > CROSS_W + 0.003, cs, q);
        if (ln.kind !== 'tunnel') {
          let up = q.g - yc, ux = q.x, uz = q.z, wh = 'no eixo';
          if (fl === fl && gh(lx, lz) - fl > up) { up = gh(lx, lz) - fl; ux = lx; uz = lz; wh = 'na borda'; }
          if (fr === fr && gh(rx, rz) - fr > up) { up = gh(rx, rz) - fr; ux = rx; uz = rz; wh = 'na borda'; }
          bury.feed(up > 0.25 && !inHole(ux, uz), up, q, wh);
        }
        // gabarito sobre o piso de cada ponto da largura (seção: reta do eixo a cada borda)
        const L0 = fl === fl ? fl : yc, R0 = fr === fr ? fr : yc, fo = (o) => yc + (o < 0 ? L0 - yc : R0 - yc) * Math.abs(o) / half;
        q.fo = fo;
        let h = null, hf = yc;
        const m = Math.max(2, Math.ceil(2 * half / 1.2));
        const test = (x0, z0, x1, z1, f0) => { const hh = soup.hit(x0, z0, x1, z1, f0 + ENV_LO, f0 + ENV_HI); if (hh && (!h || hh.h > h.h)) { h = hh; hf = f0; } };
        if (lat) for (let j = 0; j < m; j++) { // para-choque, em fatias
          const o0 = -half + (2 * half * j) / m, o1 = -half + (2 * half * (j + 1)) / m;
          test(q.x + q.nx * o0, q.z + q.nz * o0, q.x + q.nx * o1, q.z + q.nz * o1, Math.max(fo(o0), fo(o1)));
        }
        if (i > 0 && y[i - 1] === y[i - 1] && s[i - 1].fo) {
          const p = s[i - 1];
          for (let j = 0; j <= m; j++) {
            const o = -half + (2 * half * j) / m, x0 = p.x + p.nx * o, z0 = p.z + p.nz * o, x1 = q.x + q.nx * o, z1 = q.z + q.nz * o;
            if (!inside(x0, z0) || !inside(x1, z1)) continue;
            test(x0, z0, x1, z1, Math.max(p.fo(o), fo(o)));
          }
        }
        if (h) wall.feed(true, h.h, q, { t: soup.what(h.id), a: h.lo - hf, b: h.hi - hf, id: h.id }); else wall.end();
      }
      wall.end(); bury.end(); edge.end(); thin.end(); tilt.end();
      // cotas nas pontas: nós (R2) e divisas de tiles
      for (const [q, yq, cut] of [[s[0], y[0], cut0], [s[n - 1], y[n - 1], cut1]]) {
        if (yq !== yq) continue;
        if (q.end >= 0) { const e = P[q.end ? last : 0], key = e[0] + ',' + e[1]; let l = nodeY.get(key); if (!l) nodeY.set(key, l = { q, ys: [] }); l.ys.push(yq); }
        else if (cut) seams.push({ ...pos(q.x, q.z), y: yq, cls: ln.p.class, tile: `${tx}/${ty}`, hit: false });
      }
    }
  }
  for (const { q, ys } of nodeY.values()) { const d = Math.max(...ys) - Math.min(...ys); if (d > STEP_MAX) add('degrau no nó', 'erro', q.x, q.z, d, null, `${d.toFixed(2)} m entre as pistas que se encontram`); }

  // ---- R9 continuidade do fluxo (grafo dirigido)
  const nodes = new Map();
  for (const ln of model.lines) {
    if (ln.st.rail || ln.pts.length < 2) continue;
    const P = ln.pts, ow = ln.p.oneway === 1 || ln.p.oneway === -1 ? ln.p.oneway : 0;
    for (let i = 0; i < P.length; i++) {
      const q = P[i], end = i === 0 || i === P.length - 1;
      if (!end && !q[5]) continue;
      const key = q[0] + ',' + q[1]; let nd = nodes.get(key); if (!nd) nodes.set(key, nd = { q, in: 0, out: 0, ends: 0, mid: 0, rank: -9, ln });
      if (!end) { nd.in++; nd.out++; nd.mid++; } else { nd.ends++; if (i === 0 ? ow !== -1 : ow !== 1) nd.out++; if (i === 0 ? ow !== 1 : ow !== -1) nd.in++; }
      if (ln.st.rank > nd.rank) { nd.rank = ln.st.rank; nd.ln = ln; }
    }
  }
  const M5 = 5 / k;
  for (const nd of nodes.values()) {
    const q = nd.q;
    if (nd.rank < 1 || q[0] < M5 || q[1] < M5 || q[0] > ext - M5 || q[1] > ext - M5) continue;
    if (nd.in && !nd.out) add('mão única sem saída', 'aviso', q[0] * k, q[1] * k, nd.in, nd.ln, `${nd.in} pista(s) chegam, nenhuma sai`);
    else if (nd.out && !nd.in) add('mão única sem entrada', 'aviso', q[0] * k, q[1] * k, nd.out, nd.ln, `${nd.out} pista(s) saem, nenhuma chega`);
    if (nd.ends === 1 && !nd.mid && Math.abs(q[2]) > 1) add('via termina no ar', 'erro', q[0] * k, q[1] * k, Math.abs(q[2]), nd.ln, `ponta solta a ${q[2].toFixed(1)} m do chão`);
  }
  totals.tiles++;
}

// ---------- execução
const T0 = Date.now();
console.log(`Validação de tráfego — ${label} — ${tiles.length} tile(s) z${MZ}`);
for (let i = 0; i < tiles.length; i++) {
  const t1 = Date.now(), f0 = findings.length, c0 = crossings.length;
  try { await runTile(tiles[i][0], tiles[i][1]); } catch (e) { console.error(`  tile ${tiles[i].join('/')}: FALHOU — ${e.stack || e}`); findings.push({ type: 'validador: tile não processado', sev: 'erro', ...{ lat: 0, lng: 0, X: 0, Z: 0 }, d: 0, cls: '', note: `${tiles[i].join('/')}: ${e.message}`, n: 1 }); continue; }
  console.log(`  [${i + 1}/${tiles.length}] tile ${tiles[i].join('/')}: ${crossings.length - c0} cruzamentos em desnível, ${findings.length - f0} achados (${((Date.now() - t1) / 1000).toFixed(1)} s)`);
}

// divisas de tiles: a mesma via tem de chegar na mesma cota dos dois lados
for (let i = 0; i < seams.length; i++) for (let j = i + 1; j < seams.length; j++) {
  const a = seams[i], b = seams[j];
  if (a.tile === b.tile || a.cls !== b.cls || Math.hypot(a.X - b.X, a.Z - b.Z) > 1.5) continue;
  a.hit = b.hit = true;
  if (Math.abs(a.y - b.y) > STEP_MAX + 0.1) findings.push({ type: 'degrau na divisa de tiles', sev: 'erro', lat: a.lat, lng: a.lng, X: a.X, Z: a.Z, d: +Math.abs(a.y - b.y).toFixed(3), cls: a.cls, note: `${Math.abs(a.y - b.y).toFixed(2)} m entre ${a.tile} e ${b.tile}`, n: 1 });
}

// achados repetidos (mesmo tipo a menos de 12 m): fica o pior
const uniq = [];
{
  const g = new Map();
  for (const f of findings.sort((a, b) => b.d - a.d)) {
    const cx = Math.floor(f.X / 12), cz = Math.floor(f.Z / 12); let dup = null;
    for (let dx = -1; dx <= 1 && !dup; dx++) for (let dz = -1; dz <= 1 && !dup; dz++) for (const o of g.get(`${f.type}|${cx + dx}|${cz + dz}`) || []) if (Math.hypot(o.X - f.X, o.Z - f.Z) < 12) { dup = o; break; }
    if (dup) { dup.n++; continue; }
    const key = `${f.type}|${cx}|${cz}`; let l = g.get(key); if (!l) g.set(key, l = []); l.push(f); uniq.push(f);
  }
}

// locais: cruzamentos em desnível a até LINK metros uns dos outros
const sites = [];
{
  const par = crossings.map((_, i) => i), find = (i) => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  const g = new Map();
  crossings.forEach((c, i) => { const key = `${Math.floor(c.X / LINK)}|${Math.floor(c.Z / LINK)}`; let l = g.get(key); if (!l) g.set(key, l = []); l.push(i); });
  crossings.forEach((c, i) => { const cx = Math.floor(c.X / LINK), cz = Math.floor(c.Z / LINK); for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const j of g.get(`${cx + dx}|${cz + dz}`) || []) if (j > i && Math.hypot(crossings[j].X - c.X, crossings[j].Z - c.Z) <= LINK) par[find(i)] = find(j); });
  const groups = new Map();
  crossings.forEach((c, i) => { const r = find(i); let l = groups.get(r); if (!l) groups.set(r, l = []); l.push(c); });
  for (const l of groups.values()) {
    const X = l.reduce((v, c) => v + c.X, 0) / l.length, Z = l.reduce((v, c) => v + c.Z, 0) / l.length;
    const lifts = l.flatMap((c) => c.lifts).sort((a, b) => a - b); let levels = 1;
    for (let i = 1; i < lifts.length; i++) if (lifts[i] - lifts[i - 1] > 2.5) levels++;
    const road = l.filter((c) => !c.rail);
    const s = { X, Z, lat: +(l.reduce((v, c) => v + c.lat, 0) / l.length).toFixed(6), lng: +(l.reduce((v, c) => v + c.lng, 0) / l.length).toFixed(6), r: Math.max(...l.map((c) => Math.hypot(c.X - X, c.Z - Z))) + 60,
      crossings: l.length, levels: Math.max(2, levels), ramps: l.filter((c) => c.ramp).length, rail: l.some((c) => c.rail), rank: Math.max(...l.map((c) => c.rank)),
      minFree: road.length ? +Math.min(...road.map((c) => c.free)).toFixed(2) : null, kinds: [...new Set(l.map((c) => `${c.hi} sobre ${c.lo}`))].slice(0, 6), findings: [] };
    s.score = s.crossings + 4 * (s.levels - 2) + 0.5 * s.ramps + s.rank;
    const nm = new Map();
    for (const p of names) { const d = Math.hypot(p.X - X, p.Z - Z); if (d <= s.r + 40) { const o = nm.get(p.name); if (!o || d < o.d) nm.set(p.name, { d, rank: p.rank }); } }
    s.names = [...nm.entries()].sort((a, b) => b[1].rank - a[1].rank || a[1].d - b[1].d).slice(0, 3).map((e) => e[0]);
    sites.push(s);
  }
  sites.sort((a, b) => b.score - a.score);
  sites.forEach((s, i) => { s.id = i + 1; });
}
const loose = [];
for (const f of uniq) {
  let best = null, bd = Infinity;
  for (const s of sites) { const d = Math.hypot(s.X - f.X, s.Z - f.Z) - s.r; if (d <= 80 && d < bd) { bd = d; best = s; } }
  if (best) { best.findings.push(f); f.site = best.id; } else loose.push(f);
}

// ---------- relatório
const sevN = (l, s) => l.filter((f) => f.sev === s).length;
const byType = new Map();
for (const f of uniq) { let o = byType.get(f.type); if (!o) byType.set(f.type, o = { n: 0, erro: 0, site: 0, max: 0 }); o.n++; if (f.sev === 'erro') o.erro++; if (f.site) o.site++; o.max = Math.max(o.max, f.d); }
const types = [...byType.entries()].sort((a, b) => b[1].erro - a[1].erro || b[1].n - a[1].n);
const link = (p) => `[${p.lat}, ${p.lng}](http://localhost:5173/?lat=${p.lat}&lng=${p.lng})`;
const fl = (f) => `- **${f.type}** (${f.sev}) — ${f.cls || 'nó'} — ${f.note}${f.n > 1 ? ` — ${f.n} ocorrências` : ''} — ${link(f)}`;
const md = [];
md.push(`# Validação de tráfego — ${label}`, '',
  `Gerado em ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC por \`npm run validate\`. Malha e modelo do motor atual (\`src/engine/roads.js\`), tiles reais do OpenFreeMap + relevo Terrarium.`, '',
  `- Tiles z${MZ} analisados: **${totals.tiles}** de ${tiles.length} · vias de carro percorridas: **${totals.km.toFixed(1)} km** (${totals.samples.toLocaleString('pt-BR')} amostras a cada ${STEP} m) · triângulos de malha: ${totals.tris.toLocaleString('pt-BR')}`,
  `- Cruzamentos em desnível: **${crossings.length}**, agrupados em **${sites.length} locais** (${sites.filter((s) => s.crossings >= 4 || s.levels >= 3).length} complexos: 4+ cruzamentos ou 3+ níveis)`,
  `- Achados: **${uniq.length}** (${sevN(uniq, 'erro')} erros, ${sevN(uniq, 'aviso')} avisos) — ${uniq.length - loose.length} em cruzamentos em desnível, ${loose.length} no resto da malha`,
  `- Limitação: a camada "Leito dos rios" fica desligada no validador (usa canvas do navegador); pontes sobre rios são validadas sobre o relevo sem o rebaixamento do leito.`, '',
  '## Achados por tipo', '', '| Tipo | Total | Erros | Em cruzamentos em desnível | Pior valor |', '|---|---:|---:|---:|---:|',
  ...types.map(([t, o]) => `| ${t} | ${o.n} | ${o.erro} | ${o.site} | ${o.max.toFixed(2)} |`), '',
  '## Locais (cruzamentos com mais de um nível), do mais complexo para o mais simples', '',
  '| # | Local | Posição | Cruzamentos | Níveis | Alças | Altura livre mín. (m) | Erros | Avisos |', '|---:|---|---|---:|---:|---:|---:|---:|---:|',
  ...sites.map((s) => `| ${s.id} | ${s.names.join(' × ') || '—'} | ${link(s)} | ${s.crossings} | ${s.levels} | ${s.ramps} | ${s.minFree ?? '—'} | ${sevN(s.findings, 'erro')} | ${sevN(s.findings, 'aviso')} |`), '',
  '## Detalhe dos locais com achados', '');
for (const s of sites) {
  if (!s.findings.length) continue;
  md.push(`### ${s.id}. ${s.names.join(' × ') || 'sem nome'} — ${link(s)}`, '', `${s.crossings} cruzamento(s), ${s.levels} níveis${s.rail ? ', com trilho' : ''}: ${s.kinds.join('; ')}.`, '');
  const l = s.findings.sort((a, b) => (a.sev === b.sev ? b.d - a.d : a.sev === 'erro' ? -1 : 1));
  md.push(...l.slice(0, 15).map(fl)); if (l.length > 15) md.push(`- … e mais ${l.length - 15} (ver o JSON)`); md.push('');
}
md.push('## Fora dos cruzamentos em desnível (30 piores erros)', '', ...loose.filter((f) => f.sev === 'erro').slice(0, 30).map(fl), '');
fs.mkdirSync(opt.out, { recursive: true });
const slug = (opt.spots.length ? 'pontos' : opt.center ? 'centro' : city.name).normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\w]+/g, '-').toLowerCase();
const fMd = path.join(opt.out, `${slug}.md`), fJson = path.join(opt.out, `${slug}.json`);
fs.writeFileSync(fMd, md.join('\n'));
fs.writeFileSync(fJson, JSON.stringify({ label, generated: new Date().toISOString(), center, radiusKm: opt.spots.length ? null : opt.radius, totals, sites, loose, crossings, seamsMatched: seams.filter((s) => s.hit).length / 2 }, (k2, v) => (k2 === 'X' || k2 === 'Z' ? undefined : typeof v === 'number' ? +v.toFixed(6) : v)));

console.log(`\n${totals.tiles} tiles, ${totals.km.toFixed(1)} km de vias, ${crossings.length} cruzamentos em desnível em ${sites.length} locais — ${sevN(uniq, 'erro')} erros, ${sevN(uniq, 'aviso')} avisos (${((Date.now() - T0) / 1000).toFixed(0)} s; rede: ${net.requests} downloads, ${net.hits} do cache)`);
console.log('\nAchados por tipo:');
for (const [t, o] of types) console.log(`  ${String(o.n).padStart(5)}  ${t}  (${o.erro} erros, ${o.site} em cruzamentos em desnível, pior ${o.max.toFixed(2)})`);
console.log('\nLocais mais complexos:');
for (const s of sites.slice(0, 15)) console.log(`  #${s.id} ${s.lat},${s.lng}  ${s.crossings} cruz., ${s.levels} níveis, livre mín. ${s.minFree ?? '—'} m — ${sevN(s.findings, 'erro')} erros, ${sevN(s.findings, 'aviso')} avisos — ${s.names.join(' × ')}`);
console.log(`\nRelatório: ${fMd}\nDados:     ${fJson}`);
process.exit(0);
