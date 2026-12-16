// LOTE: o recuo da frente de cada unidade — entrada de carro ou rampa da garagem, caminho e degraus da porta, muro ou
// cerca com portões, canteiros, gramado, árvore, carro na vaga. Regras e números por tipo de lote: archi-defs.js (LOTS).
//
// Chamado por archi.js (wallRun) na parede da FRENTE de cada unidade, antes do térreo, porque o lote decide duas coisas
// da fachada: a altura da soleira (a porta sobe junto com os degraus) e o vão da garagem (portão no nível ou boca da
// rampa para o subsolo).
//
// Moldura do lote: t ao longo da fachada (0 … L, do começo ao fim da parede) e n para fora dela (0 = fachada).
//   recuo D ... da fachada ao alinhamento = distância ao asfalto − 2 m de calçada; para no primeiro prédio ou lote
//               vizinho que estiver na frente. D < 0,8 m: casa no alinhamento (só degrau e guia rebaixada).
//   laterais .. nas pontas da parede (cantos do prédio) o lote alarga até 4 m enquanto o chão estiver livre: é ali que
//               cabe a vaga lateral (e a vaga avança ao lado da casa até 6 m).
//   faixas .... o lote é cortado em colunas no eixo t: carro > caminho > jardim; cada coluna vira retângulos de chão
//               (malha própria pintada por cima do terreno, como a calçada), sem nada sobreposto.
// Saídas: chão em out.mesh; muros, degraus, rampa, marquise, guarita, cobertura da vaga na malha do prédio (parte
// bld:lot); plantas em out.garden ([x,y,z,tipo,rumo,var], tipos de GARDEN) e out.trees ([x,z,var]); carros em out.cars
// ([x,z,rumo,tipo,ordem], como os do estacionamento); furo da rampa no chão em out.holes (anéis em unidades do bloco).
//
// Nada aqui guarda closure entre prédios: o estado do bloco fica em A.lot (retângulos já ocupados, numa grade).

import { LOTS, LOT_BASE, LOT_OF } from './archi-defs.js';
import { roadDist, isInsideOther, inRing, BOX, Q, rnd, lin, mul, clamp, pick } from './archi.js';

const GK_SHRUB = 0, GK_FLOWER = 1, GK_HEDGE = 2, GK_PLANTER = 3; // = GARDEN (sidewalk.js)
const LIFT = 0.05, MARK = 0.075, SW = 2, GC = 16;
const DARK = [0.022, 0.022, 0.026], WHITE = [0.82, 0.82, 0.79], GLASS = [0.1, 0.15, 0.19], POST = [0.16, 0.17, 0.18];
const BRICKS = ['#9a5b45', '#a8674c', '#8c5340'];
const NOMINAL_H = { wall: 2.0, low: 0.8, rail: 1.7, picket: 1.0, mesh: 2.2, hedge: 1, none: 0 };
const RISE = 0.175, TREAD = 0.28;

/** Estado do bloco. out = { mesh, garden, trees, cars, holes }; cfg = { sidewalk, parking }. */
export function lotsSetup(A, out, cfg) {
  A.lot = { out, cfg, presets: new Map(), rects: [], grid: new Map(), edges: new Set() };
}

function pickW(w, r) {
  let tot = 0; for (const k in w) tot += w[k];
  let t = r * tot; for (const k in w) { t -= w[k]; if (t <= 0) return k; }
  return Object.keys(w)[0];
}
function preset(A, id) {
  let L = A.lot.presets.get(id);
  if (L) return L;
  const s = LOTS[id] || LOTS.eu_house, C = {};
  for (const k in LOT_BASE.C) C[k] = (s.C?.[k] || LOT_BASE.C[k]).map(lin);
  for (const k in s.C || {}) if (!C[k]) C[k] = s.C[k].map(lin);
  L = { ...LOT_BASE, ...s, id, C, gateC: (s.gateC || LOT_BASE.gateC).map(lin), fenceCL: Array.isArray(s.fenceC) ? s.fenceC.map(lin) : null };
  A.lot.presets.set(id, L);
  return L;
}
function presetId(A, S, cls, use) {
  if (A.P.lotType && A.P.lotType !== 'auto' && LOTS[A.P.lotType]) return A.P.lotType;
  let e = LOT_OF[S.id];
  if (e && typeof e === 'object') e = e[use] ?? e._;
  if (use === 'inst' && cls !== 'house' && cls !== 'shed') return 'inst';
  if (use === 'ind' && cls === 'hall') return 'industrial';
  return e || (use === 'com' ? 'com_front' : use === 'ind' ? 'industrial' : cls === 'house' ? 'eu_house' : 'res_block');
}
// escolhas do prédio inteiro (todas as unidades de um sobrado geminado usam o mesmo muro e o mesmo piso)
function choose(A, B, L) {
  const P = A.P, s = B.seed, r = (k) => rnd(s, 900 + k);
  const ft = P.fence && P.fence !== 'auto' ? P.fence : pickW(L.fence, r(1));
  const h = (ft in L.fence ? L.fenceH[0] + (L.fenceH[1] - L.fenceH[0]) * r(2) : NOMINAL_H[ft]) * (P.fenceH ?? 1);
  const fc = L.fenceC === 'wall' ? mul(B.cWall, 1.03) : L.fenceC === 'trim' ? B.cTrim : L.fenceC === 'brick' ? lin(pick(BRICKS, r(3))) : L.fenceCL ? pick(L.fenceCL, r(3)) : B.cWall;
  const ground = pickW(L.ground, r(5)), C = (k, i) => pick(L.C[k] || L.C.paved, r(10 + i)), lv = 0.94 + r(6) * 0.12;
  return { L, ft, fh: h, fc, fcTop: mul(fc, 0.86), plinth: L.fenceC === 'trim' || L.fenceCL ? mul(B.cWall, 1.02) : fc, gc: pick(L.gateC, r(4)),
    ground, cGround: mul(C(ground, 1), lv), cDrive: C('drive', 2), cPath: C('path', 3), cStep: C('step', 4), cBed: C('bed', 5) };
}
/** Tipo de lote do prédio (null = sem lote). */
export function lotBuilding(A, B, S, cls, use) {
  if (!A.lot) return null;
  const L = preset(A, presetId(A, S, cls, use));
  return L.off ? null : choose(A, B, L);
}
function shopLot(A, B) { return B.lotShop ??= choose(A, B, preset(A, 'com_front')); }

// ---- grade dos retângulos já ocupados: [ox, oz, ex, ez, nx, nz, t0, t1, n0, n1, duro]
function addRect(Lo, F, t0, t1, n0, n1, hard) {
  if (t1 - t0 < 0.05 || n1 - n0 < 0.05) return;
  const r = [F.ox, F.oz, F.ex, F.ez, F.nx, F.nz, t0, t1, n0, n1, hard ? 1 : 0], id = Lo.rects.length;
  Lo.rects.push(r);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const t of [t0, t1]) for (const n of [n0, n1]) { const x = px(F, t, n), z = pz(F, t, n); if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
  for (let j = Math.floor(z0 / GC); j <= Math.floor(z1 / GC); j++) for (let i = Math.floor(x0 / GC); i <= Math.floor(x1 / GC); i++) {
    const k = i * 8192 + j; let l = Lo.grid.get(k); if (!l) Lo.grid.set(k, (l = [])); l.push(id);
  }
}
function lotHit(Lo, x, z, hardOnly) {
  const l = Lo.grid.get(Math.floor(x / GC) * 8192 + Math.floor(z / GC));
  if (!l) return false;
  for (const id of l) {
    const r = Lo.rects[id];
    if (hardOnly && !r[10]) continue;
    const dx = x - r[0], dz = z - r[1], t = dx * r[2] + dz * r[3], n = dx * r[4] + dz * r[5];
    if (t >= r[6] && t <= r[7] && n >= r[8] && n <= r[9]) return true;
  }
  return false;
}
/** Tira de uma lista [x, ?, z, ...] (ou [x, z, ...] com xz = true) o que cai nos lotes: só no piso duro (carro,
 *  caminho, degraus) ou em qualquer parte do lote (all). Devolve a lista nova (ou a mesma, se nada saiu). */
export function lotsFilter(A, arr, stride, all, xz) {
  if (!A?.lot || !arr || !A.lot.rects.length) return arr;
  const out = [], zo = xz ? 1 : 2;
  for (let i = 0; i < arr.length; i += stride) {
    if (lotHit(A.lot, arr[i], arr[i + zo], !all)) continue;
    for (let k = 0; k < stride; k++) out.push(arr[i + k]);
  }
  return out.length === arr.length ? arr : out;
}

const px = (F, t, n) => F.ox + F.ex * t + F.nx * n;
const pz = (F, t, n) => F.oz + F.ez * t + F.nz * n;
function blocked(A, B, F, t, n) {
  const x = px(F, t, n), z = pz(F, t, n);
  return inRing(x, z, B.ring) || isInsideOther(A, B.bref, x, z) || lotHit(A.lot, x, z, false);
}
// largura livre além da ponta da parede (sgn −1 antes de t = 0, +1 depois de t = L), até 4 m
function sideRoom(A, B, F, sgn, tEdge, D) {
  let e = 0;
  for (let w = 0.5; w <= 4.01; w += 0.5) {
    const t = tEdge + sgn * w;
    if (blocked(A, B, F, t, 0.3) || blocked(A, B, F, t, D * 0.5) || blocked(A, B, F, t, Math.max(0.3, D - 0.3))) break;
    if (roadDist(A, px(F, t, D * 0.5), pz(F, t, D * 0.5)) < SW + 0.3) break;
    e = w;
  }
  return e;
}
// quanto a vaga lateral avança ao lado da casa (n < 0), até 6 m
function backRoom(A, B, F, t0, t1) {
  let b = 0;
  for (let n = -0.6; n >= -6.01; n -= 0.6) {
    if (blocked(A, B, F, t0 + 0.2, n) || blocked(A, B, F, t1 - 0.2, n) || blocked(A, B, F, (t0 + t1) / 2, n)) break;
    b = -n;
  }
  return b;
}

// ---- chão pintado: retângulo t0..t1 × n0..n1 em células de até 2 m que seguem o terreno
function decal(M, gh, F, t0, t1, n0, n1, c, lift) {
  if (t1 - t0 < 0.05 || n1 - n0 < 0.05) return;
  const nt = Math.max(1, Math.ceil((t1 - t0) / 2)), nn = Math.max(1, Math.ceil((n1 - n0) / 2)), base = M.p.length / 3;
  for (let j = 0; j <= nn; j++) for (let i = 0; i <= nt; i++) {
    const t = t0 + ((t1 - t0) * i) / nt, n = n0 + ((n1 - n0) * j) / nn, x = px(F, t, n), z = pz(F, t, n);
    M.v(x, gh(x, z) + lift, z, 0, 1, 0, c);
  }
  for (let j = 0; j < nn; j++) for (let i = 0; i < nt; i++) {
    const a = base + j * (nt + 1) + i, b = a + 1, d = a + nt + 1, e = d + 1;
    M.tri(a, b, e, 0, 1, 0); M.tri(a, e, d, 0, 1, 0);
  }
}

// ---- muro / cerca de (ax, az) a (bx, bz), em pedaços de até 2,5 m que acompanham o terreno
function fenceRun(A, G, Lp, ax, az, bx, bz, posts) {
  const len = Math.hypot(bx - ax, bz - az), ft = Lp.ft;
  if (len < 0.15 || ft === 'none') return;
  const ux = (bx - ax) / len, uz = (bz - az) / len, gh = A.gh, h = Lp.fh, fc = Lp.fc, top = Lp.fcTop;
  if (ft === 'hedge') {
    const n = Math.max(1, Math.round(len / 1.0)), out = A.lot.out.garden, hd = Math.atan2(-uz, ux);
    for (let i = 0; i < n; i++) { const x = ax + ux * (len * (i + 0.5)) / n, z = az + uz * (len * (i + 0.5)) / n; out.push(x, gh(x, z), z, GK_HEDGE, hd, rnd(Math.round(x * 7) ^ Math.round(z * 13), 3)); }
    return;
  }
  const np = Math.max(1, Math.ceil(len / 2.5)), sl = len / np, fw = A.lot.out.fences;
  for (let i = 0; i < np; i++) {
    const xa = ax + ux * sl * i, za = az + uz * sl * i, xb = xa + ux * sl, zb = za + uz * sl, cx = (xa + xb) / 2, cz = (za + zb) / 2;
    const g0 = gh(xa, za), g1 = gh(xb, zb), gm = gh(cx, cz), lo = Math.min(g0, g1, gm) - 0.25, yt = gm + h;
    if (fw) fw.push(xa, za, xb, zb, lo, yt);   // colisão do modo dirigir livre (life/sim.js), como os lados dos prédios
    if (ft === 'wall' || ft === 'low') {
      BOX(G, cx, cz, ux, uz, sl / 2, 0.09, lo, yt, fc, top, true, false);
      BOX(G, cx, cz, ux, uz, sl / 2, 0.13, yt, yt + 0.06, top, top, true, true);
      continue;
    }
    if (ft === 'rail') {
      const h0 = Math.min(0.6, h * 0.35), bc = Lp.gc;
      BOX(G, cx, cz, ux, uz, sl / 2, 0.1, lo, gm + h0, Lp.plinth, mul(Lp.plinth, 0.9), true, false);
      BOX(G, xa + ux * 0.07, za + uz * 0.07, ux, uz, 0.07, 0.07, gm + h0, yt, bc, bc, true, false);
      BOX(G, cx, cz, ux, uz, sl / 2, 0.025, yt - 0.06, yt, bc, bc, true, true);
      const nb = Math.max(2, Math.round(sl / 0.4));
      for (let k = 1; k < nb; k++) { const f = (k / nb - 0.5) * sl; BOX(G, cx + ux * f, cz + uz * f, ux, uz, 0.014, 0.014, gm + h0, yt - 0.06, bc, bc, true, false); }
      continue;
    }
    if (ft === 'picket') {
      BOX(G, xa + ux * 0.05, za + uz * 0.05, ux, uz, 0.05, 0.05, lo, yt + 0.05, mul(fc, 0.9), fc, true, false);
      for (const yr of [gm + 0.25, yt - 0.22]) BOX(G, cx, cz, ux, uz, sl / 2, 0.02, yr, yr + 0.07, mul(fc, 0.85), fc, true, true);
      const nb = Math.max(3, Math.round(sl / 0.22));
      for (let k = 0; k < nb; k++) { const f = ((k + 0.5) / nb - 0.5) * sl; BOX(G, cx + ux * f, cz + uz * f, ux, uz, 0.04, 0.012, gm - 0.05, yt - (k & 1) * 0.04, fc, fc, true, false); }
      continue;
    }
    // alambrado: postes, três fios e uma tela que de longe vira um véu cinza (faixa estreita no meio)
    BOX(G, xa + ux * 0.04, za + uz * 0.04, ux, uz, 0.04, 0.04, lo, yt + 0.1, POST, POST, true, false);
    for (const yr of [gm + 0.08, gm + h * 0.5, yt]) BOX(G, cx, cz, ux, uz, sl / 2, 0.015, yr - 0.03, yr, POST, POST, true, true);
  }
  if (posts) BOX(G, bx - ux * 0.05, bz - uz * 0.05, ux, uz, 0.05, 0.05, gh(bx, bz) - 0.25, gh(bx, bz) + h, ft === 'picket' ? mul(fc, 0.9) : ft === 'mesh' ? POST : Lp.gc, fc, true, false);
}
// pilar de portão
function pillar(A, G, Lp, x, z, ux, uz) {
  const g = A.gh(x, z), h = Lp.fh, ft = Lp.ft;
  if (ft === 'wall' || ft === 'low' || ft === 'rail') { BOX(G, x, z, ux, uz, 0.18, 0.18, g - 0.25, g + h + 0.1, mul(Lp.plinth, 0.96), Lp.fcTop, true, false); BOX(G, x, z, ux, uz, 0.22, 0.22, g + h + 0.1, g + h + 0.17, Lp.fcTop, Lp.fcTop, true, true); }
  else if (ft === 'picket' || ft === 'mesh') BOX(G, x, z, ux, uz, 0.07, 0.07, g - 0.25, g + h + 0.12, ft === 'mesh' ? POST : mul(Lp.fc, 0.9), Lp.fc, true, false);
}
// portão no vão de (ax, az) a (bx, bz)
function gate(A, G, Lp, ax, az, bx, bz, wide) {
  const ft = Lp.ft, kind = Lp.L.gate;
  if (kind === 'none' || ft === 'hedge' || ft === 'none') return;
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 0.5) return;
  const ux = (bx - ax) / len, uz = (bz - az) / len, cx = (ax + bx) / 2, cz = (az + bz) / 2, g = Math.min(A.gh(ax, az), A.gh(bx, bz), A.gh(cx, cz));
  const h = Math.min(Lp.fh, wide ? 2.3 : 2.2), c = Lp.gc, a = len / 2 - 0.04;
  if (kind === 'solid') { BOX(G, cx, cz, ux, uz, a, 0.03, g + 0.05, g + h, c, mul(c, 0.8), true, false); return; }
  for (const yr of [g + 0.08, g + h - 0.05]) BOX(G, cx, cz, ux, uz, a, 0.025, yr - 0.05, yr, c, c, true, true);
  const nb = Math.max(3, Math.round(len / 0.15));
  for (let k = 1; k < nb; k++) { const f = (k / nb - 0.5) * len; BOX(G, cx + ux * f, cz + uz * f, ux, uz, 0.012, 0.012, g + 0.03, g + h - 0.05, c, c, true, false); }
}

// ---- degraus da porta: de gd (chão) até ys (soleira); devolve a profundidade usada
function steps(A, G, F, tc, w, gd, ys, cs, ct) {
  const h = ys - gd, ux = F.ex, uz = F.ez;
  if (h < 0.06) { const x = px(F, tc, 0.18), z = pz(F, tc, 0.18); BOX(G, x, z, ux, uz, w / 2, 0.2, Math.min(gd, ys) - 0.15, ys + 0.02, cs, ct, true, false); return 0.4; }
  const k = Math.max(1, Math.round(h / RISE)), rise = h / k, land = k >= 3 ? 1.0 : 0.5, dep = land + (k - 1) * TREAD;
  const gFar = A.gh(px(F, tc, dep), pz(F, tc, dep));
  for (let j = 1; j <= k; j++) {
    const nE = land + (k - j) * TREAD, x = px(F, tc, nE / 2 - 0.01), z = pz(F, tc, nE / 2 - 0.01);
    BOX(G, x, z, ux, uz, w / 2, nE / 2 + 0.01, j === 1 ? Math.min(gd, gFar) - 0.3 : gd + (j - 1) * rise, gd + j * rise, cs, ct, true, false);
  }
  // muretas laterais da escada alta (stoop): degrau não fica solto no ar
  if (h > 0.8) for (const sg of [-1, 1]) {
    const t = tc + sg * (w / 2 + 0.1), lo = Math.min(gd, gFar) - 0.3, cc = mul(cs, 0.92);
    BOX(G, px(F, t, land / 2), pz(F, t, land / 2), ux, uz, 0.1, land / 2, lo, ys + 0.9, cc, ct, true, false);
    if (dep > land + 0.05) BOX(G, px(F, t, (land + dep) / 2), pz(F, t, (land + dep) / 2), ux, uz, 0.1, (dep - land) / 2, lo, gd + h * 0.5 + 0.6, cc, ct, true, false);
  }
  return dep;
}

// ---- rampa para o subsolo: chão furado, piso inclinado, contenções, muretas e boca escura na fachada
function ramp(A, G, Lp, F, t0, t1, nL, H0, B) {
  const gh = A.gh, Lo = A.lot, cR = mul(Lp.cDrive, 0.72), cW = mul(B.cBase, 1.1), N = Math.max(2, Math.ceil(nL / 1.2));
  const yAt = (t, n) => gh(px(F, t, n), pz(F, t, n)) - H0 * (1 - n / nL);
  for (let i = 0; i < N; i++) {
    const na = (nL * i) / N, nb = (nL * (i + 1)) / N;
    Q(G, px(F, t0, na), yAt(t0, na), pz(F, t0, na), px(F, t1, na), yAt(t1, na), pz(F, t1, na), px(F, t1, nb), yAt(t1, nb), pz(F, t1, nb), px(F, t0, nb), yAt(t0, nb), pz(F, t0, nb), 0, 1, 0, cR);
    for (const [t, sg] of [[t0, 1], [t1, -1]]) {
      const ga = gh(px(F, t, na), pz(F, t, na)), gb = gh(px(F, t, nb), pz(F, t, nb));
      Q(G, px(F, t, na), yAt(t, na) - 0.05, pz(F, t, na), px(F, t, nb), yAt(t, nb) - 0.05, pz(F, t, nb), px(F, t, nb), gb + 0.02, pz(F, t, nb), px(F, t, na), ga + 0.02, pz(F, t, na), F.ex * sg, 0, F.ez * sg, cW);
    }
  }
  // muretas (guarda-corpo de 0,9 m) dos dois lados, acompanhando o chão
  for (const t of [t0 - 0.08, t1 + 0.08]) {
    const np = Math.max(1, Math.ceil(nL / 2));
    for (let i = 0; i < np; i++) {
      const na = (nL * i) / np, nb = (nL * (i + 1)) / np, nm = (na + nb) / 2, g = gh(px(F, t, nm), pz(F, t, nm));
      BOX(G, px(F, t, nm), pz(F, t, nm), F.nx, F.nz, (nb - na) / 2, 0.08, g - 0.3, g + 0.9, cW, mul(cW, 0.9), true, false);
    }
  }
  // boca da garagem na fachada (o portão fica no escuro, lá dentro)
  const yb = Math.min(yAt(t0, 0), yAt(t1, 0)), yt = Math.max(yb + 2.4, B.g0 + 0.05), on = 0.03;
  Q(G, px(F, t0, on), yb - 0.1, pz(F, t0, on), px(F, t1, on), yb - 0.1, pz(F, t1, on), px(F, t1, on), yt, pz(F, t1, on), px(F, t0, on), yt, pz(F, t0, on), F.nx, 0, F.nz, DARK);
  BOX(G, px(F, (t0 + t1) / 2, 0.12), pz(F, (t0 + t1) / 2, 0.12), F.ex, F.ez, (t1 - t0) / 2 + 0.12, 0.12, yt, yt + 0.3, cW, mul(cW, 0.9), true, true);
  // furo no chão (unidades do bloco); começa um pouco dentro do prédio para não sobrar fiapo de grama
  const m = A.m, ring = [];
  for (const [t, n] of [[t0, -0.4], [t1, -0.4], [t1, nL], [t0, nL], [t0, -0.4]]) ring.push([px(F, t, n) / m, pz(F, t, n) / m]);
  Lo.out.holes.push(ring);
}

function plants(A, F, t0, t1, n, dens, s, k) {
  const len = t1 - t0 - 0.5;
  if (len <= 0 || dens <= 0) return;
  const cnt = Math.floor(len * dens * 0.8 + rnd(s, k)), out = A.lot.out.garden, gh = A.gh;
  for (let i = 0; i < cnt; i++) {
    const t = t0 + 0.25 + (len * (i + 0.5)) / cnt + (rnd(s, k + 2 * i + 1) - 0.5) * 0.3, nn = n + (rnd(s, k + 2 * i + 2) - 0.5) * 0.25;
    const x = px(F, t, nn), z = pz(F, t, nn), v = rnd(s, k + 77 + i);
    out.push(x, gh(x, z), z, v < 0.45 ? GK_FLOWER : GK_SHRUB, v * 6.283, rnd(s, k + 99 + i));
  }
}
function planter(A, F, t, n, s, k) {
  const x = px(F, t, n), z = pz(F, t, n);
  A.lot.out.garden.push(x, A.gh(x, z), z, GK_PLANTER, Math.atan2(-F.ez, F.ex), rnd(s, k));
}

/**
 * Planeja e desenha o lote da unidade `unit` na frente (xa, za) → (xb, zb) de comprimento L e normal (nx, nz).
 * nb vãos; dBay = vão da porta (−1 sem porta); gc = vão candidato à garagem (−1 nenhum); ends: bit 1 = a parede
 * começa num canto do prédio, bit 2 = termina num canto (só ali o lote pode alargar de lado).
 * Devolve { raise (soleira acima de g0, m), gBay (vão da garagem ou −1), ramp (a garagem é rampa para o subsolo) }.
 */
export function lotRun(A, B, G, xa, za, xb, zb, L, nx, nz, unit, nb, dBay, gc, shop, ends) {
  const Lo = A.lot, P = A.P, gh = A.gh, s = B.seed, k0 = 1000 + unit * 97;
  const Lp = shop && !B.lot.L.stalls ? shopLot(A, B) : B.lot, LP = Lp.L, M = Lo.out.mesh;
  const res = { raise: 0, gBay: -1, ramp: false };
  const F = { ox: xa, oz: za, ex: (xb - xa) / L, ez: (zb - za) / L, nx, nz };
  const bw = L / nb, walkOn = Lo.cfg.sidewalk;
  G.bm.part('bld:lot', 1);

  // 1. recuo: até o alinhamento (asfalto − calçada), cortado pelo que estiver na frente
  let da = 99;
  for (let i = 0; i < 5; i++) { const t = L * (0.04 + 0.23 * i), d = roadDist(A, px(F, t, 0.05), pz(F, t, 0.05)); if (d < da) da = d; }
  const near = da < 40;
  let D = near ? da - SW : LP.setback;
  for (const f of [0.12, 0.5, 0.88]) for (let n = 0.4; n < D; n += 0.8) if (blocked(A, B, F, L * f, n)) { D = Math.min(D, n - 0.4); break; }
  const zero = D < 0.8, Dy = zero ? 0 : Math.min(D, LP.maxYard);
  const Dr = zero ? 0 : near ? (walkOn ? D : Math.max(D, da - 0.05)) : Dy; // piso duro vai até o alinhamento (ou o asfalto, sem calçada)
  const front = !zero && Dy >= 1.0 && (!near || D <= LP.maxYard + 0.01);

  // 2. laterais livres nas pontas da parede
  let T0 = 0, T1 = L;
  if (!zero) { if (ends & 1) T0 = -sideRoom(A, B, F, -1, 0, Dy); if (ends & 2) T1 = L + sideRoom(A, B, F, 1, L, Dy); }

  // 3. carro: garagem na fachada (nível ou rampa), vaga lateral, vaga na frente
  let drv = null;
  const doorA = dBay >= 0 ? dBay * bw - 0.2 : 1e9, doorB = dBay >= 0 ? (dBay + 1) * bw + 0.2 : -1e9;
  // garagem desenhada na fachada sempre ganha o acesso; nas outras casas a vaga sai pela chance do tipo de lote
  const want = gc >= 0 && B.garage ? (P.driveP ?? 1) > 0 : rnd(s, k0 + 1) < LP.drive * (P.driveP ?? 1);
  if (!shop && LP.drive > 0 && want) {
    const w = LP.driveW * (rnd(s, k0 + 2) < LP.dbl ? 1.85 : 1);
    if (gc >= 0 && (B.garage || LP.ramp > 0)) {
      const c = (gc + 0.5) * bw;
      let a = Math.max(0.1, c - w / 2), b = Math.min(L - 0.1, c + w / 2);
      if (b > doorA && a < doorB) { if (c < doorA) b = Math.min(b, doorA); else a = Math.max(a, doorB); }
      if (b - a >= 2.4) {
        const rampOk = LP.ramp > 0 && near && D >= 6 && rnd(s, k0 + 3) < LP.ramp * (P.rampP ?? 1);
        drv = { t0: a, t1: b, n0: 0, kind: rampOk ? 'ramp' : 'garage' };
        res.gBay = gc; res.ramp = rampOk;
      }
    } else if (!zero) {
      const wl = -T0, wr = T1 - L;
      if (Math.max(wl, wr) >= 2.7) {
        const right = wr > wl || (wr === wl && rnd(s, k0 + 4) < 0.5), ww = Math.min(w, (right ? wr : wl) - 0.15);
        const a = right ? L + 0.1 : -0.1 - ww, b = a + ww;
        drv = { t0: a, t1: b, n0: -backRoom(A, B, F, a, b), kind: 'side' };
      } else if (D >= 5.4 && L >= w + 0.6) {
        const atEnd = dBay < 0 || dBay < nb / 2, a = atEnd ? L - 0.25 - w : 0.25, b = a + w;
        if (!(b > doorA && a < doorB)) drv = { t0: a, t1: b, n0: 0, kind: 'pad' };
      }
    }
  }

  // 4. porta: soleira, degraus (cabem no recuo), caminho
  let pth = null, ds = 0;
  if (dBay >= 0) {
    const c = (dBay + 0.5) * bw, gd = gh(px(F, c, 0.3), pz(F, c, 0.3));
    let r = (LP.raise[0] + (LP.raise[1] - LP.raise[0]) * rnd(s, k0 + 5)) * (P.raiseMul ?? 1);
    const avail = zero ? (LP.stoop ? 1.4 : 0.32) : Math.max(0.5, D - 0.6), kMax = Math.max(1, Math.floor((avail - 0.5) / TREAD) + 1);
    r = Math.min(r, gd - B.g0 + kMax * 0.185);
    r = clamp(Math.max(r, gd - B.g0 + 0.03), 0, Math.max(0, B.gH - 2.35));
    res.raise = r;
    const pw = clamp(LP.pathW * (P.pathW ?? 1), 0.6, Math.max(0.8, bw * 1.2)), sw = Math.max(1.1, Math.min(bw * 0.95, pw + 0.4));
    ds = steps(A, G, F, c, sw, gd, B.g0 + r, mul(Lp.cStep, 0.86), Lp.cStep);
    addRect(Lo, F, c - sw / 2, c + sw / 2, 0, ds, true);
    if (!zero && LP.path > 0 && rnd(s, k0 + 6) < LP.path) {
      let a = c - pw / 2, b = c + pw / 2;
      if (drv && b > drv.t0 - 0.2 && a < drv.t1 + 0.2) { if (c < (drv.t0 + drv.t1) / 2) b = Math.min(b, drv.t0 - 0.2); else a = Math.max(a, drv.t1 + 0.2); }
      if (b - a >= 0.55) pth = { t0: Math.max(a, T0), t1: Math.min(b, T1) };
    }
    // marquise da entrada (prédios): laje em balanço com dois pilaretes
    if (!zero && Dy >= 2 && LP.canopy > 0 && rnd(s, k0 + 7) < LP.canopy) {
      const ys = B.g0 + r, y = Math.min(ys + 2.8, B.yG - 0.08), dep = Math.min(2.2, Dy - 0.3), cw = Math.max(2.4, pw + 1.2);
      if (y > ys + 2.25) {
        BOX(G, px(F, c, dep / 2), pz(F, c, dep / 2), F.ex, F.ez, cw / 2, dep / 2, y, y + 0.16, B.cTrim, mul(B.cTrim, 0.9), true, true);
        if (dep > 1.4) for (const sg of [-1, 1]) { const t = c + sg * (cw / 2 - 0.15); BOX(G, px(F, t, dep - 0.15), pz(F, t, dep - 0.15), F.ex, F.ez, 0.07, 0.07, gh(px(F, t, dep - 0.15), pz(F, t, dep - 0.15)) - 0.2, y, POST, POST, true, false); }
      }
    }
  }

  // 5. chão: colunas no eixo t (carro > caminho > jardim)
  const bedW = Dy > 0 ? Math.min(LP.bed, Dy * 0.4) : 0, fBed = front && LP.fenceBed > 0 && Dy - LP.fenceBed > bedW + 0.8 ? LP.fenceBed : 0;
  const stalls = !zero && LP.stalls > 0 && Dy >= 6.6 && rnd(s, k0 + 8) < LP.stalls;
  const cuts = [T0, T1];
  for (const q of [drv, pth]) if (q) cuts.push(clamp(q.t0, T0, T1), clamp(q.t1, T0, T1));
  cuts.sort((a, b) => a - b);
  const dens = LP.plants * (P.garden ?? 1);
  let soft = null;
  if (drv && (drv.t0 < T0 || drv.t1 > T1)) { // vaga fora do lote (lateral): coluna própria
    if (drv.kind !== 'ramp') decal(M, gh, F, drv.t0, drv.t1, drv.n0, Dr, Lp.cDrive, LIFT);
  }
  for (let i = 0; i < cuts.length - 1; i++) {
    const ta = cuts[i], tb = cuts[i + 1], tm = (ta + tb) / 2;
    if (tb - ta < 0.05) continue;
    if (drv && tm > drv.t0 && tm < drv.t1) {
      if (drv.kind === 'ramp') { /* furo: o piso da rampa é 3D */ }
      else decal(M, gh, F, ta, tb, drv.n0, Dr, Lp.cDrive, LIFT);
      continue;
    }
    if (pth && tm > pth.t0 && tm < pth.t1) { decal(M, gh, F, ta, tb, 0, Dr, Lp.cPath, LIFT); continue; }
    if (Dy <= 0) continue;
    if (stalls) { decal(M, gh, F, ta, tb, 0, Dy, Lp.cGround, LIFT); continue; }
    if (bedW > 0.2) decal(M, gh, F, ta, tb, 0, bedW, Lp.cBed, LIFT);
    decal(M, gh, F, ta, tb, bedW > 0.2 ? bedW : 0, Dy - fBed, Lp.cGround, LIFT);
    if (fBed) decal(M, gh, F, ta, tb, Dy - fBed, Dy, Lp.cBed, LIFT);
    if (bedW > 0.2) plants(A, F, ta, tb, bedW / 2, dens, s, k0 + 100 + i * 31);
    if (fBed) plants(A, F, ta, tb, Dy - fBed / 2, dens * 0.8, s, k0 + 400 + i * 31);
    if (!soft || tb - ta > soft[1] - soft[0]) soft = [ta, tb];
  }
  // calçada desligada e casa no alinhamento: guia rebaixada da garagem até o asfalto
  if (zero && drv && near && !walkOn && da > 0.1) decal(M, gh, F, drv.t0, drv.t1, 0, da - 0.05, Lp.cDrive, LIFT);

  // 6. vagas pintadas (comércio): fileira junto à fachada, carro de frente para a loja
  const cars = Lo.cfg.parking, carP = P.carP ?? 1;
  if (stalls) {
    const n0 = 1.2, n1 = 6.2, cnt = Math.floor((T1 - T0 - 0.6) / 2.5);
    for (let i = 0; i <= cnt; i++) { const t = T0 + 0.3 + i * 2.5; decal(M, gh, F, t - 0.06, t + 0.06, n0, n1, WHITE, MARK); }
    if (cars) for (let i = 0; i < cnt; i++) {
      if (rnd(s, k0 + 600 + i) >= LP.car * carP) continue;
      const t = T0 + 0.3 + (i + 0.5) * 2.5;
      Lo.out.cars.push(px(F, t, 3.6), pz(F, t, 3.6), Math.atan2(-nx, -nz) + (rnd(s, k0 + 700 + i) < 0.2 ? Math.PI : 0), Math.floor(rnd(s, k0 + 800 + i) * 5), rnd(s, k0 + 900 + i));
    }
  }

  // 7. muro / cerca da frente, com vão e portão no carro e no caminho; divisas laterais
  if (front && Lp.ft !== 'none') {
    const nF = Dy - (Lp.ft === 'hedge' ? 0.35 : 0.1), gaps = [];
    if (drv && drv.t1 > T0 && drv.t0 < T1) gaps.push([Math.max(drv.t0, T0), Math.min(drv.t1, T1), 1]);
    if (pth) gaps.push([pth.t0 - 0.1, pth.t1 + 0.1, 0]);
    gaps.sort((a, b) => a[0] - b[0]);
    let t = T0;
    const ux = F.ex, uz = F.ez;
    for (const g of gaps) {
      if (g[0] > t + 0.1) fenceRun(A, G, Lp, px(F, t, nF), pz(F, t, nF), px(F, g[0], nF), pz(F, g[0], nF), false);
      if (g[1] - g[0] > 0.4) {
        pillar(A, G, Lp, px(F, g[0] - 0.18, nF), pz(F, g[0] - 0.18, nF), ux, uz); pillar(A, G, Lp, px(F, g[1] + 0.18, nF), pz(F, g[1] + 0.18, nF), ux, uz);
        gate(A, G, Lp, px(F, g[0], nF), pz(F, g[0], nF), px(F, g[1], nF), pz(F, g[1], nF), g[2]);
      }
      t = Math.max(t, g[1]);
    }
    if (T1 > t + 0.1) fenceRun(A, G, Lp, px(F, t, nF), pz(F, t, nF), px(F, T1, nF), pz(F, T1, nF), false);
    if (LP.side) for (const [tt, sg] of [[T0, 1], [T1, -1]]) {
      if (drv && drv.kind === 'side' && tt > drv.t0 - 0.3 && tt < drv.t1 + 0.3) continue; // a vaga lateral fica aberta
      const ts = tt + sg * 0.1, x0 = px(F, ts, 0), z0 = pz(F, ts, 0), x1 = px(F, ts, nF), z1 = pz(F, ts, nF);
      const key = Math.round(x0 * 2) + ',' + Math.round(z0 * 2) + '|' + Math.round(x1 * 2) + ',' + Math.round(z1 * 2);
      const key2 = Math.round(px(F, tt - sg * 0.1, 0) * 2) + ',' + Math.round(pz(F, tt - sg * 0.1, 0) * 2) + '|' + Math.round(px(F, tt - sg * 0.1, nF) * 2) + ',' + Math.round(pz(F, tt - sg * 0.1, nF) * 2);
      if (Lo.edges.has(key) || Lo.edges.has(key2)) continue;
      Lo.edges.add(key);
      fenceRun(A, G, Lp, x0, z0, x1, z1, false);
    }
    // guarita ao lado do portão de pedestres
    if (pth && Dy >= 3.5 && LP.guard > 0 && rnd(s, k0 + 9) < LP.guard) {
      let t = pth.t1 + 1.2;
      if (t + 0.9 > T1 || (drv && t + 0.9 > drv.t0 && t - 0.9 < drv.t1)) t = pth.t0 - 1.2;
      if (t - 0.9 >= T0 && !(drv && t + 0.9 > drv.t0 && t - 0.9 < drv.t1)) {
        const n = Dy - 1.1, x = px(F, t, n), z = pz(F, t, n), g = gh(x, z);
        BOX(G, x, z, F.ex, F.ez, 0.85, 0.85, g - 0.2, g + 1.05, B.cWall, B.cWall, true, false);
        BOX(G, x, z, F.ex, F.ez, 0.82, 0.82, g + 1.05, g + 2.15, GLASS, GLASS, true, false);
        BOX(G, x, z, F.ex, F.ez, 1.05, 1.05, g + 2.15, g + 2.35, B.cTrim, mul(B.cTrim, 0.9), true, true);
      }
    }
  }

  // 8. rampa, cobertura da vaga, carro, caixa de correio, vasos, árvore
  if (drv && drv.kind === 'ramp') {
    const nL = Math.min(D, 14), H0 = Math.min(2.6, 0.2 * nL);
    ramp(A, G, Lp, F, drv.t0, drv.t1, nL, H0, B);
    if (Dr > nL + 0.05) decal(M, gh, F, drv.t0, drv.t1, nL, Dr, Lp.cDrive, LIFT);
  }
  if (drv && (drv.kind === 'side' || drv.kind === 'pad') && LP.carport > 0 && rnd(s, k0 + 10) < LP.carport) {
    const n0 = drv.n0, n1 = Math.min(n0 + 5.6, Dy - 0.3), y = B.g0 + 2.45;
    if (n1 - n0 > 4.5) {
      const nm = (n0 + n1) / 2, tc = (drv.t0 + drv.t1) / 2;
      BOX(G, px(F, tc, nm), pz(F, tc, nm), F.ex, F.ez, (drv.t1 - drv.t0) / 2 + 0.15, (n1 - n0) / 2 + 0.1, y, y + 0.12, B.cTrim, B.cRoof, true, true);
      for (const t of [drv.t0 + 0.05, drv.t1 - 0.05]) for (const n of drv.kind === 'side' ? [n0 + 0.1, n1 - 0.1] : [n1 - 0.1]) {
        const x = px(F, t, n), z = pz(F, t, n); BOX(G, x, z, F.ex, F.ez, 0.06, 0.06, gh(x, z) - 0.2, y, B.cTrim, B.cTrim, true, false);
      }
    }
  }
  if (cars && drv && drv.kind !== 'ramp' && Dr - drv.n0 >= 5.0 && rnd(s, k0 + 11) < LP.car * carP) {
    const n = drv.n0 + 0.5 + 2.3, t = (drv.t0 + drv.t1) / 2 + (drv.t1 - drv.t0 > 4.5 ? (rnd(s, k0 + 12) < 0.5 ? -1.3 : 1.3) : 0);
    Lo.out.cars.push(px(F, t, n), pz(F, t, n), Math.atan2(-nx, -nz) + (rnd(s, k0 + 13) < 0.3 ? Math.PI : 0), Math.floor(rnd(s, k0 + 14) * 5), rnd(s, k0 + 15));
  }
  if (near && !zero && LP.mailbox > 0 && rnd(s, k0 + 16) < LP.mailbox) {
    const t = drv && drv.t1 + 0.7 < T1 ? drv.t1 + 0.6 : pth ? pth.t1 + 0.5 : -1;
    if (t >= T0) {
      const n = Math.max(0.5, Dy - 0.4), x = px(F, t, n), z = pz(F, t, n), g = gh(x, z);
      BOX(G, x, z, F.ex, F.ez, 0.04, 0.04, g - 0.2, g + 1.0, POST, POST, true, false);
      BOX(G, x, z, F.nx, F.nz, 0.26, 0.11, g + 1.0, g + 1.24, [0.14, 0.15, 0.17], [0.14, 0.15, 0.17], true, true);
    }
  }
  if (dBay >= 0 && !zero && Dy >= 1.5 && LP.planters > 0 && rnd(s, k0 + 17) < LP.planters * Math.min(1.5, P.garden ?? 1)) {
    const c = (dBay + 0.5) * bw, off = (pth ? (pth.t1 - pth.t0) / 2 : 0.6) + 0.75, n = Math.min(ds + 0.6, Dy - 0.6);
    for (const sg of [-1, 1]) { const t = c + sg * off; if (t > T0 + 0.5 && t < T1 - 0.5 && !(drv && t > drv.t0 - 0.6 && t < drv.t1 + 0.6)) planter(A, F, t, n, s, k0 + 18 + sg); }
  }
  if (soft && Dy >= 4 && soft[1] - soft[0] >= 3 && LP.tree > 0 && rnd(s, k0 + 19) < LP.tree * (P.treeP ?? 1)) {
    const t = (soft[0] + soft[1]) / 2 + (rnd(s, k0 + 20) - 0.5) * (soft[1] - soft[0] - 2.5), n = Dy * (0.45 + rnd(s, k0 + 21) * 0.25);
    Lo.out.trees.push(px(F, t, n), pz(F, t, n), rnd(s, k0 + 22));
  }

  // 9. o lote vira obstáculo para os próximos (e para as plantas soltas do bloco)
  if (Dy > 0) addRect(Lo, F, T0, T1, 0, Dy, false);
  if (drv) addRect(Lo, F, drv.t0, drv.t1, drv.n0, Math.max(Dr, drv.kind === 'ramp' ? Math.min(D, 14) : 0, 0.5), true);
  if (pth) addRect(Lo, F, pth.t0, pth.t1, 0, Dr, true);
  if (zero && drv && near && !walkOn) addRect(Lo, F, drv.t0, drv.t1, 0, da, true);
  return res;
}
