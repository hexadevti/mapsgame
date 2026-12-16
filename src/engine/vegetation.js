// Vegetação a partir da foto de satélite (Esri World Imagery), só dentro das áreas verdes do mapa.
//
// A foto só tem cor visível (sem infravermelho), então a leitura segue o que a cor diz de forma robusta:
//  - vegetação = "excesso de verde" (2G − R − B) acima do ruído;
//  - copa de árvore = vegetação escura ou com textura forte (copas têm sombra própria e contorno irregular;
//    gramado é claro e liso); sombra escura cercada de vegetação também conta como copa;
//  - o resto da área verde é gramado, terra (sem verde, avermelhado) ou caminho (cinza claro).
// Com isso a área verde ganha: o chão pintado como na foto (gramado, terra, trilhas), e por cima das copas uma
// "manta" 3D baixa-poli na altura das árvores, com calombos do tamanho de copas e cor tirada da foto. Não é
// árvore por árvore: é o aspecto do maciço de vegetação.

import { softFail } from './chunkstore.js';
import { CROWN, plantKind, patchNoise, packKind } from './biome.js';
export const SAT_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const tiles = new Map();

function satTile(z, x, y) {
  const k = `${z}/${x}/${y}`;
  let p = tiles.get(k);
  if (!p) {
    // falha de rede não fica guardada: o próximo bloco que precisar do tile pede de novo
    p = fetch(SAT_URL(z, x, y)).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? createImageBitmap(b) : null))
      .catch((e) => { if (tiles.get(k) === p) tiles.delete(k); return softFail(null)(e); });
    tiles.set(k, p);
    if (tiles.size > 96) { const old = tiles.keys().next().value; tiles.get(old).then((b) => b?.close?.()); tiles.delete(old); }
  }
  return p;
}

/** Foto do bloco (z, x, y) montada com tiles do nível zi: { data (RGBA), W } ou null. */
export async function satImage(z, x, y, zi) {
  const n = 2 ** (zi - z), W = 256 * n;
  const jobs = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) jobs.push(satTile(zi, x * n + i, y * n + j).then((b) => ({ i, j, b })));
  const got = await Promise.all(jobs);
  if (got.some((g) => !g.b)) return null;
  const cv = new OffscreenCanvas(W, W), c = cv.getContext('2d', { willReadFrequently: true });
  for (const g of got) c.drawImage(g.b, g.i * 256, g.j * 256);
  return { data: c.getImageData(0, 0, W, W).data, W };
}

// média móvel separável (raio r) de um campo W×W
function blur(F, W, r) {
  const tmp = new Float32Array(F.length), out = new Float32Array(F.length), k = 1 / (2 * r + 1);
  for (let y = 0; y < W; y++) {
    const o = y * W;
    let s = 0;
    for (let i = -r; i <= r; i++) s += F[o + Math.min(W - 1, Math.max(0, i))];
    for (let x = 0; x < W; x++) {
      tmp[o + x] = s * k;
      s += F[o + Math.min(W - 1, x + r + 1)] - F[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(W - 1, Math.max(0, i)) * W + x];
    for (let y = 0; y < W; y++) {
      out[y * W + x] = s * k;
      s += tmp[Math.min(W - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const s2l = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Areia de praia: faixa de areia que começa na margem da água. Nela o chão é só areia (sem gramado, arbusto ou
 * árvore); a vegetação volta depois da faixa.
 *  - areia do mapa (landcover "sand": praia, duna) vale sempre;
 *  - com a foto, soma a areia que a foto mostra ligada à água: parte da margem e anda só por pixels cor de areia
 *    (claros, do amarelo ao bege), sem atravessar via nem prédio, até 250 m. Os primeiros 12 m passam por
 *    qualquer cor (a margem do mapa e a da foto não batem exatamente; espuma e areia molhada ficam ali).
 * pd = máscara RGBA de lado W + 2P (margem de P pixels em volta do bloco, para a água do bloco vizinho contar):
 * R = via/prédio, G = areia do mapa, B = água. sat = foto do bloco (lado W) ou null. mpp = metros por pixel.
 * Devolve Uint8Array W×W (1 = areia) ou null se não há areia.
 */
export function beachSand(sat, pd, W, P, mpp) {
  const WP = W + 2 * P, n = W * W, M = new Float32Array(n);
  const pin = (i, j) => ((j + P) * WP + i + P) * 4;
  let any = 0;
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) if (pd[pin(i, j) + 1] > 127) { M[j * W + i] = 1; any++; }
  if (sat && sat.W === W) {
    const { data } = sat, C = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], l = 0.3 * r + 0.59 * g + 0.11 * b;
      // tom de areia: do amarelo ao bege (R > G >= B), claro; planta tem G > R, terra e cerâmica são mais vermelhas
      if (l > 110 && r - g >= 3 && r - g < 40 && g >= b && r - b >= 12 && r - b <= 110) C[i] = 1;
    }
    const Cb = blur(C, W, Math.max(1, Math.round(2 / mpp)));   // guarda-sol, quiosque e sombra somem na média
    // largura a partir da água (em passos de pixel), pela grade com margem
    const NP = WP * WP, dist = new Int32Array(NP).fill(-1), queue = new Int32Array(NP);
    const NEAR = Math.max(2, Math.round(12 / mpp)), FAR = Math.round(250 / mpp);
    let qh = 0, qt = 0;
    for (let p = 0; p < NP; p++) if (pd[p * 4 + 2] > 127) { dist[p] = 0; queue[qt++] = p; }
    while (qh < qt) {
      const p = queue[qh++], dn = dist[p] + 1;
      if (dn > FAR) continue;
      const px = p % WP, py = (p - px) / WP;
      for (let k = 0; k < 4; k++) {
        const qx = px + (k === 0 ? 1 : k === 1 ? -1 : 0), qy = py + (k === 2 ? 1 : k === 3 ? -1 : 0);
        if (qx < 0 || qy < 0 || qx >= WP || qy >= WP) continue;
        const q = qy * WP + qx;
        if (dist[q] >= 0 || pd[q * 4] > 127) continue;
        const i = qx - P, j = qy - P, inTile = i >= 0 && j >= 0 && i < W && j < W;
        const sandy = inTile && Cb[j * W + i] > 0.5;
        if (inTile && !sandy && dn > NEAR) continue;         // fora do bloco não há foto: passa
        dist[q] = dn; queue[qt++] = q;
        if (sandy && !M[j * W + i]) { M[j * W + i] = 1; any++; }
      }
    }
  }
  if (!any) return null;
  // contorno limpo: buracos e pontas menores que ~3 m somem; nunca dentro da água
  const Mb = blur(M, W, Math.max(1, Math.round(3 / mpp))), out = new Uint8Array(n);
  any = 0;
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const o = j * W + i;
    if (Mb[o] > 0.45 && pd[pin(i, j) + 2] <= 127) { out[o] = 1; any++; }
  }
  return any ? out : null;
}

/** Lê a foto dentro da máscara verde (green: 0 fora, 1 mato/parque, 2 mata). Devolve null se a foto não
 *  mostra vegetação ali (foto faltando ou desatualizada): aí fica o desenho antigo. */
export function classify(sat, green) {
  const { data, W } = sat, n = W * W;
  const L = new Float32Array(n), L2 = new Float32Array(n), V = new Float32Array(n);
  let gpx = 0, vpx = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const l = 0.3 * r + 0.59 * g + 0.11 * b;
    L[i] = l; L2[i] = l * l;
    V[i] = clamp01((2 * g - r - b - 4) / 30);
    if (green[i]) { gpx++; if (V[i] > 0.3) vpx++; }
  }
  if (gpx < n * 0.01 || vpx < gpx * 0.06) return null;
  const Lb = blur(L, W, 2), L2b = blur(L2, W, 2), Vb = blur(V, W, 2), Vw = blur(V, W, 5);
  const T = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!green[i]) continue;
    const std = Math.sqrt(Math.max(0, L2b[i] - Lb[i] * Lb[i]));
    let t = Vb[i] * clamp01(Math.max((118 - Lb[i]) / 45, (std - 7) / 14));
    if (Lb[i] < 60 && Vw[i] > 0.3) t = Math.max(t, Vw[i]);       // sombra entre copas
    T[i] = Math.min(1, t * (green[i] === 2 ? 1.2 : 1));
  }
  const tree = blur(T, W, 1);
  for (let i = 0; i < n; i++) if (!green[i]) tree[i] = 0;
  // núcleo de mata fechada: onde a copa continua cheia na média de ~9 m em volta. A borda de uma mata fica
  // fora do núcleo (a média cai perto dela), então ali e nos jardins/praças entram árvores avulsas.
  const r = Math.max(2, Math.round((8 * W) / 512)), Db = blur(tree, W, r), core = new Float32Array(n);
  for (let i = 0; i < n; i++) core[i] = tree[i] * sstep(0.62, 0.82, Db[i]);
  return { W, tree, core, Lb, Vb, data };
}

/** Pinta o chão das áreas verdes como na foto, nas cores da paleta: gramado, terra, caminho, chão sob as copas. */
export function groundPaint(cls, green, pal) {
  const { W, tree, Lb, Vb, data } = cls, n = W * W;
  let sl = 0, sn = 0;
  for (let i = 0; i < n; i++) if (green[i] && Vb[i] > 0.4 && tree[i] < 0.3) { sl += Lb[i]; sn++; }
  const mL = sn ? sl / sn : 120;
  const img = new ImageData(W, W), o = img.data;
  for (let i = 0; i < n; i++) {
    if (!green[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    let c;
    if (tree[i] > 0.35) c = pal.under;
    else if (Vb[i] > 0.25) c = pal.grass;
    else if (r > g && r > b + 12) c = pal.soil;
    else if (sat < 22 && Lb[i] > mL * 0.9) c = pal.path;
    else c = pal.grass;
    // detalhe da foto (claro/escuro), suavizado para ficar no estilo da cena
    const k = Math.min(1.2, Math.max(0.78, (Lb[i] / mL) ** 0.35));
    o[i * 4] = Math.min(255, c[0] * k); o[i * 4 + 1] = Math.min(255, c[1] * k); o[i * 4 + 2] = Math.min(255, c[2] * k);
    o[i * 4 + 3] = 255;
  }
  return img;
}

const h2 = (i, j, s) => { let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(s, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/** Manta das copas: grade de passo gs (m) sobre o bloco de S m; altura = árvores onde a foto diz copa.
 *  gh(x,z) = chão; isWood(x,z) = é mata fechada?; (ox, oz) = canto do bloco no mundo (m). Escreve na malha bm.
 *  shell (blocos perto): a copa é uma casca fechada cujo fundo segue o início de cada copa (altura sorteada pela
 *  forma da árvore) e sobe na borda mais que o alto desce, deixando a parte de baixo mais estreita; troncos de
 *  grossuras variadas (sob os centros das copas, fustes finos no meio e uma fileira na borda), devolvidos como
 *  [x, y, z, altura, grossura] por tronco.
 *  Sem shell (blocos longe): a manta desce até o chão na borda, mais barata.
 *  cp = mata do bioma (engine/biome.js, bio.canopy): alturas, cor de base, o quanto o chão de folhagem sobe entre as
 *  copas e a mistura de formas de copa (domo, cone de conífera, guarda-chuva, emergente) com o tom de cada uma e,
 *  nas floridas, a cor da flor no alto da copa. Cada copa sorteia a sua forma: mata mista fica mista. */
const CP0 = { base: [0.2, 0.36, 0.13], h: [9, 20], floor: 0.6, mix: [[CROWN.DOME, 1, [1, 1, 1]]], acc: [1] };
export function canopyMesh(cls, S, gs, gh, isWood, bm, ox, oz, shell, cp = CP0) {
  const seed = 7;   // calombos e talhões em coordenadas do mundo: batem na borda entre blocos
  const { W, data } = cls, tree = shell ? cls.core : cls.tree;   // perto: manta só no núcleo, o resto vira árvore avulsa
  const at = (F, xm, zm) => {           // bilinear no campo da foto
    const u = Math.min(W - 1.001, Math.max(0, (xm / S) * W - 0.5)), v = Math.min(W - 1.001, Math.max(0, (zm / S) * W - 0.5));
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, o = j * W + i;
    return (F[o] * (1 - fu) + F[o + 1] * fu) * (1 - fv) + (F[o + W] * (1 - fu) + F[o + W + 1] * fu) * fv;
  };
  const colAt = (xm, zm) => {           // cor média da foto em volta (sRGB 0..1)
    const cx = Math.round((xm / S) * W), cz = Math.round((zm / S) * W), r = 2;
    let R = 0, G = 0, B = 0, c = 0;
    for (let j = cz - r; j <= cz + r; j++) for (let i = cx - r; i <= cx + r; i++) {
      if (i < 0 || j < 0 || i >= W || j >= W) continue;
      const o = (j * W + i) * 4; R += data[o]; G += data[o + 1]; B += data[o + 2]; c++;
    }
    return c ? [R / c / 255, G / c / 255, B / c / 255] : [0.2, 0.3, 0.15];
  };
  // calombos do tamanho de copas: um centro sorteado por célula de cr metros (coordenadas do mundo)
  const cr = Math.max(6.5, gs * 2.2);
  const center = (i, j) => [(i + h2(i, j, seed)) * cr, (j + h2(i, j, seed + 1)) * cr, cr * (0.6 + 0.35 * h2(i, j, seed + 2))];
  // a mata é a união das copas: cada copa tem a sua altura de árvore (faixa do bioma) e a sua forma; entre copas
  // fica um "piso" de folhagem mais baixo
  const [H0, H1] = cp.h, mix = cp.mix, acc = cp.acc;
  const crownE = (i, j) => { const u = h2(i, j, seed + 9); let e = 0; while (e < acc.length - 1 && u >= acc[e]) e++; return e; };
  const crownH = (i, j, e) => (H0 + (H1 - H0) * h2(i, j, seed + 4) ** 1.3) * (mix[e][0] === CROWN.TALL ? 1.15 : mix[e][0] === CROWN.FLAT ? 0.85 : 1);
  // início da copa (fração da altura da árvore onde nasce a folhagem), por forma: conífera desce quase ao chão,
  // domo no meio, guarda-chuva e emergente com fuste longo. Cada copa sorteia o seu dentro da faixa.
  // ~15% das copas largas (não as cônicas, estreitas demais para a grade) descem até o chão (folhagem desde a base:
  // árvore nova, arvoreta, cipoal)
  const BF = [[0.12, 0.45], [0.03, 0.22], [0.28, 0.6], [0.2, 0.55]], LOWF = 0.15;
  // fundo fofo: o de baixo de cada copa é uma tigela arredondada (mais baixa no centro, sobe em arco até a metade
  // da copa na beira); a mata por baixo é a união delas por mínimo suave (k m), sem quina nem ponta entre copas
  const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
  let hitE = -1, hitT = 0, hitB = 0;     // copa que dá a altura no último ponto (forma/tom), quanto do alto dela é e
  const crowns = (xm, zm) => {           // a altura (m) do fundo da folhagem ali
    xm += ox; zm += oz;
    const ci = Math.floor(xm / cr), cj = Math.floor(zm / cr);
    let best = 0, sum = 0, ub = Infinity;
    hitE = -1; hitT = 0; hitB = 0;
    for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) {
      const [px, pz, r0] = center(i, j), e = crownE(i, j), sh = mix[e][0], hc = crownH(i, j, e);
      // raio: árvore alta = copa larga; conífera = cone estreito; guarda-chuva = largo e chato
      const rr = sh === CROWN.CONE ? Math.max(r0 * 0.7, Math.min(cr * 1.1, hc * 0.24)) : sh === CROWN.FLAT ? r0 * 1.2 : Math.max(r0, Math.min(cr * 1.45, hc * (sh === CROWN.TALL ? 0.32 : 0.4)));
      sum += hc;
      const d2 = ((xm - px) ** 2 + (zm - pz) ** 2) / (rr * rr);
      if (d2 >= 1) continue;
      const prof = sh === CROWN.CONE ? 0.12 + 0.88 * (1 - Math.sqrt(d2)) : sh === CROWN.FLAT ? 0.78 + 0.22 * (1 - d2) ** 0.15 : 0.6 + 0.4 * Math.sqrt(Math.sqrt(1 - d2));
      const hh = hc * prof;
      const bf = BF[sh] || BF[0], b0 = sh !== CROWN.CONE && h2(i, j, seed + 17) < LOWF ? 0 : hc * (bf[0] + (bf[1] - bf[0]) * h2(i, j, seed + 11));
      const u = b0 + (hc - b0) * 0.65 * (b0 ? 1 - Math.sqrt(1 - d2) : d2 * d2);   // a do chão fica rente por mais tempo
      ub = ub === Infinity ? u : smin(ub, u, 1.5);
      if (hh > best) { best = hh; hitE = e; hitT = prof; }
    }
    const fl = (sum / 9) * cp.floor;
    hitB = ub === Infinity ? fl * 0.75 : smin(ub, fl * 0.75, 2.5);
    if (fl >= best) { hitE = -1; return fl; }
    return best;
  };
  const BASE = cp.base;                  // cor de base da mata do bioma (linear)
  const CLEAR = shell ? 2.5 : 0;        // vão livre sob a copa (m)
  const nx = Math.ceil(S / gs) + 1, step = S / (nx - 1);
  const H = new Float32Array(nx * nx), top = new Int32Array(nx * nx).fill(-1), bot = new Int32Array(nx * nx).fill(-1);
  const KE = new Int8Array(nx * nx).fill(-1), KT = new Float32Array(nx * nx);   // copa (forma/tom) e alto dela por ponto
  const CB = shell ? new Float32Array(nx * nx) : null;                          // início da copa (m acima do chão)
  for (let j = 0; j < nx; j++) for (let i = 0; i < nx; i++) {
    const xm = i * step, zm = j * step;
    const cov = sstep(0.28, 0.62, at(tree, xm, zm));
    if (cov <= 0 && !shell) continue;
    const big = (isWood(xm, zm) ? 1.08 : 0.95) * (0.9 + 0.2 * h2(Math.floor((xm + ox) / 80), Math.floor((zm + oz) / 80), seed + 3));
    const top = crowns(xm, zm) * big;
    if (shell) CB[j * nx + i] = hitB * big;            // também fora da copa: dá a altura da borda
    if (cov <= 0) continue;
    H[j * nx + i] = Math.max(0, cov * (top - CLEAR));
    KE[j * nx + i] = hitE; KT[j * nx + i] = hitT;
  }
  // borda arredondada: perto da borda da mata a copa desce em arco (como o lado de uma copa), não em paredão.
  // Distância até a borda pela grade (chanfro de dois passes), perfil circular de raio RE metros.
  const RE = 7, Dg = new Float32Array(nx * nx);
  for (let k = 0; k < nx * nx; k++) Dg[k] = H[k] > 0 ? 1e9 : 0;
  const relax = (k, q, w) => { if (Dg[q] + w < Dg[k]) Dg[k] = Dg[q] + w; };
  for (let j = 0; j < nx; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    if (i > 0) relax(k, k - 1, 1);
    if (j > 0) { relax(k, k - nx, 1); if (i > 0) relax(k, k - nx - 1, 1.414); if (i < nx - 1) relax(k, k - nx + 1, 1.414); }
  }
  for (let j = nx - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i;
    if (i < nx - 1) relax(k, k + 1, 1);
    if (j < nx - 1) { relax(k, k + nx, 1); if (i < nx - 1) relax(k, k + nx + 1, 1.414); if (i > 0) relax(k, k + nx - 1, 1.414); }
  }
  const circ = (d, r) => { const f = Math.min(1, (d * step) / r); return Math.sqrt(f * (2 - f)); };
  // perto (shell): a massa é uma lente. TOP = alto da copa, BOT = início da copa (tigelas de cada copa unidas
  // por mínimo suave), MID = onde as duas faces se encontram na borda. Na borda o alto desce em arco
  // de RE m e o fundo sobe em arco de RB > RE m: a parte de baixo da mata fica mais estreita que a de cima e os
  // troncos da borda aparecem por baixo.
  let TOP = null, BOT = null, MID = null;
  if (shell) {
    const RB = 13;
    TOP = new Float32Array(nx * nx); BOT = new Float32Array(nx * nx); MID = new Float32Array(nx * nx);
    for (let k = 0; k < nx * nx; k++) {
      const b0 = Math.max(0.15, CB[k]);
      if (!(H[k] > 0)) { MID[k] = b0 + 1; continue; }
      const t = CLEAR + H[k], b = t - 1.5 < 0.15 ? t * 0.5 : Math.min(b0, t - 1.5), m = b + (t - b) * 0.4;
      TOP[k] = m + (t - m) * circ(Dg[k], RE);
      BOT[k] = m - (m - b) * circ(Dg[k], RB);
      MID[k] = m;
    }
  } else for (let k = 0; k < nx * nx; k++) {
    if (!(H[k] > 0)) continue;
    H[k] *= circ(Dg[k], RE);
  }
  const vert = (k, under) => {
    const xm = (k % nx) * step, zm = Math.floor(k / nx) * step, h = H[k], g = gh(xm, zm);
    if (h < 0.8) return bm.v(xm, shell ? g + MID[k] : g - 0.6, zm, 0, 1, 0, BASE.map((x) => x * 0.32));   // borda: comum às duas faces
    if (under) return bm.v(xm, shell ? g + BOT[k] : g - 0.6, zm, 0, -1, 0, BASE.map((x) => x * 0.26));
    const s = colAt(xm, zm).map(s2l), l = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2] + 1e-4;
    const hue = s.map((x) => Math.min(1.6, Math.max(0.5, x / l)));            // tom da foto (mais amarelo / mais azul)
    const lit = Math.min(1.3, Math.max(0.75, (l / 0.035) ** 0.3));           // copa clara / escura na foto
    const tip = 0.72 + 0.28 * Math.min(1, h / 10);                           // mais escuro por baixo
    const side = shell ? 0.45 + 0.55 * sstep(0, 5, TOP[k] - MID[k]) : 1;    // lado da copa perto do início: escuro
    const e = KE[k], tint = e >= 0 ? mix[e][2] : null, bloom = e >= 0 ? mix[e][3] : null;
    const c = BASE.map((x, q) => x * (0.5 + 0.5 * hue[q]) * lit * tip * side * (tint ? tint[q] : 1));
    if (bloom) { const w = 0.85 * sstep(0.55, 0.85, KT[k]); for (let q = 0; q < 3; q++) c[q] += (bloom[q] * 0.8 * Math.min(1.15, lit) - c[q]) * w; }
    return bm.v(xm, g + (shell ? TOP[k] : h), zm, 0, 1, 0, c);
  };
  const idOf = (k, under) => {
    const a = under && H[k] >= 0.8 ? bot : top;
    if (a[k] < 0) { a[k] = vert(k, under); if (H[k] < 0.8) bot[k] = a[k]; }
    return a[k];
  };
  const face = (i, j, under) => {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1, ny = under ? -1 : 1;
    const A = idOf(a, under), B = idOf(b, under), C = idOf(c, under), D = idOf(d, under);
    if ((i + j) & 1) { bm.tri(A, C, B, 0, ny, 0); bm.tri(B, C, D, 0, ny, 0); }
    else { bm.tri(A, C, D, 0, ny, 0); bm.tri(A, D, B, 0, ny, 0); }
  };
  for (let j = 0; j < nx - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i;
    if (Math.max(H[a], H[a + 1], H[a + nx], H[a + nx + 1]) < 0.8) continue;
    face(i, j, false);
    if (shell) face(i, j, true);
  }
  // borda do bloco: a casca para aí, e a do vizinho só a continua se bater (mesmo nível de detalhe, já carregado,
  // mesma leitura da foto). Uma parede do alto ao fundo (longe: até o chão) fecha o lado; com vizinho igual ela
  // fica escondida dentro da massa dele e, virada para fora, não aparece de dentro deste bloco.
  const wall = (ka, kb, wx, wz) => {
    if (Math.max(H[ka], H[kb]) < 0.8) return;
    const Ta = idOf(ka, false), Tb = idOf(kb, false), Ba = idOf(ka, true), Bb = idOf(kb, true);
    if (Bb !== Tb) bm.tri(Ta, Tb, Bb, wx, 0, wz);
    if (Ba !== Ta) bm.tri(Ta, Bb, Ba, wx, 0, wz);
  };
  for (let t = 0; t < nx - 1; t++) {
    wall(t, t + 1, 0, -1);                                            // z = 0
    wall((nx - 1) * nx + t, (nx - 1) * nx + t + 1, 0, 1);             // z = S
    wall(t * nx, (t + 1) * nx, -1, 0);                                // x = 0
    wall(t * nx + nx - 1, (t + 1) * nx + nx - 1, 1, 0);               // x = S
  }
  // troncos: cada um sobe do chão até entrar ~0,8 m no fundo da copa logo acima (BOT), então a altura do fuste
  // segue o início de cada copa. Grossura: árvore alta = tronco grosso, com sorteio.
  const trunks = [];
  if (shell) {
    const kAt = (xm, zm) => Math.min(nx - 1, Math.max(0, Math.round(zm / step))) * nx + Math.min(nx - 1, Math.max(0, Math.round(xm / step)));
    const H1 = cp.h[1], TW = 1.8;   // grossura geral dos troncos (escala do cilindro de raio 0,16–0,24 m)
    for (let cj = Math.floor(oz / cr); cj <= Math.floor((oz + S) / cr); cj++) for (let ci = Math.floor(ox / cr); ci <= Math.floor((ox + S) / cr); ci++) {
      const [px, pz, rr] = center(ci, cj), xm = px - ox, zm = pz - oz;
      if (xm < 0 || zm < 0 || xm >= S || zm >= S) continue;
      const k = kAt(xm, zm);
      if (H[k] < 3) continue;
      const th = (0.55 + 0.9 * h2(ci, cj, seed + 12)) * (0.45 + 1.8 * Math.min(1, TOP[k] / H1) ** 2) * (0.8 + 0.4 * rr / cr);
      trunks.push(xm, gh(xm, zm) - 0.2, zm, BOT[k] + 1.1, Math.min(5.5, th * TW));   // até ~2,6 m de diâmetro no pé
    }
    // fustes do meio da mata: árvores mais novas e finas entre as grandes, ~1 a cada 8 m (sorteio fixo no mundo),
    // a maioria fina e algumas médias
    const TS = 5;
    for (let cj = Math.floor(oz / TS); cj <= Math.floor((oz + S) / TS); cj++) for (let ci = Math.floor(ox / TS); ci <= Math.floor((ox + S) / TS); ci++) {
      if (h2(ci, cj, seed + 13) > 0.4) continue;
      const xm = (ci + h2(ci, cj, seed + 14)) * TS - ox, zm = (cj + h2(ci, cj, seed + 15)) * TS - oz;
      if (xm < 0 || zm < 0 || xm >= S || zm >= S) continue;
      const k = kAt(xm, zm);
      if (H[k] < 1.5) continue;
      trunks.push(xm, gh(xm, zm) - 0.2, zm, BOT[k] + 0.8, (0.3 + 0.75 * h2(ci, cj, seed + 16) ** 2) * TW);
    }
    // borda da mata: uma fileira de troncos logo para dentro da borda da copa (é o que se vê de fora)
    const E = Math.max(1, Math.round(2.5 / step));
    for (let j = 1; j < nx - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i;
      if (H[k] < 0.8) continue;
      let edge = false;
      for (let dj = -E; dj <= E && !edge; dj++) for (let di = -E; di <= E; di++) {
        const ii = i + di, jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < nx && jj < nx && H[jj * nx + ii] < 0.8) { edge = true; break; }
      }
      const wx = Math.floor((i * step + ox) / step), wz = Math.floor((j * step + oz) / step);
      if (!edge || h2(wx, wz, seed + 5) > 0.45) continue;
      const xm = (i + (h2(wx, wz, seed + 6) - 0.5) * 0.6) * step, zm = (j + (h2(wx, wz, seed + 7) - 0.5) * 0.6) * step;
      trunks.push(xm, gh(xm, zm) - 0.2, zm, BOT[kAt(xm, zm)] + 0.9, (0.4 + 1.1 * h2(wx, wz, seed + 8) ** 1.5) * TW);
    }
  }
  return trunks;
}

/** Árvores avulsas nas copas que a foto mostra fora do núcleo de mata (jardins, praças, parques abertos, bordas
 *  das matas). Cada copa é um máximo local do campo de copa; o tamanho sai da área de copa em volta.
 *  Devolve [x, y, z, escala, variação] por árvore (escala 1 = copa de 4,8 m de diâmetro). */
export function singleTrees(cls, S, gh) {
  const { W, tree, core } = cls, mpp = S / W;
  const TB = blur(tree, W, Math.max(1, Math.round(2 / mpp)));              // copa suavizada (~2 m)
  const A = blur(tree.map((t) => (t > 0.4 ? 1 : 0)), W, Math.max(2, Math.round(5 / mpp)));   // fração de copa em ~11 m
  const C = blur(core, W, Math.max(1, Math.round(2 / mpp)));
  const R = Math.max(2, Math.round(3.5 / mpp)), out = [];
  for (let j = R; j < W - R; j++) for (let i = R; i < W - R; i++) {
    const o = j * W + i, t = TB[o];
    if (t < 0.32 || C[o] > 0.55) continue;                                 // sem copa, ou já dentro da manta
    let max = true;
    for (let dj = -R; dj <= R && max; dj++) for (let di = -R; di <= R; di++) {
      const q = o + dj * W + di, u = TB[q];
      if (u > t || (u === t && q < o)) { max = false; break; }
    }
    if (!max) continue;
    const side = (2 * Math.max(2, Math.round(5 / mpp)) + 1) * mpp;
    const rad = Math.sqrt((A[o] * side * side) / Math.PI);                 // raio da copa (m)
    const sc = Math.min(2.6, Math.max(0.8, rad / 2.4)) * (0.9 + 0.2 * h2(i, j, 11));
    const xm = (i + 0.5) * mpp, zm = (j + 0.5) * mpp;
    out.push(xm, gh(xm, zm), zm, sc, h2(i, j, 12));
  }
  return out;
}

/**
 * Chão livre (camada "Gramados pela foto"): onde não há prédio, via, água nem área verde do mapa (free[i] = 1), a
 * foto de satélite só serve para achar o que é claramente planta; nada da foto vai para o chão.
 *  - verde de planta, em mancha de ~3 m ou mais: pintado de gramado, com árvores avulsas onde a foto mostra copa e
 *    plantas baixas (arbustos) no resto;
 *  - todo o resto (telhado, sombra, piso, terra) fica transparente: vale a cor do mapa por baixo.
 * S = lado do bloco (m); gh(x,z) = chão; plants = pôr árvores e arbustos (só nos blocos perto).
 * Devolve { img (ImageData, transparente fora do gramado), trees, shrubs } ou null se não há gramado.
 * trees/shrubs: [x, y, z, escala, variação] por planta.
 */
const GRASS = [191, 216, 162];   // = COL.grass do worker
export function freeGround(sat, free, S, gh, plants) {
  const { data, W } = sat, n = W * W, mpp = S / W;
  let cnt = 0;
  for (let i = 0; i < n; i++) cnt += free[i];
  if (cnt < n * 0.02) return null;
  // planta: verde dominante na foto (~1,5 m em volta), com folga para não pegar telhado esverdeado nem sombra
  const F = new Float32Array(n), V = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!free[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    F[i] = 1; V[i] = clamp01((2 * g - r - b - 4) / 30);
  }
  const rv = Math.max(1, Math.round(1.5 / mpp)), Fv = blur(F, W, rv), Vv = blur(V, W, rv);
  const veg = new Uint8Array(n), G0 = new Float32Array(n);
  for (let i = 0; i < n; i++) if (free[i] && Vv[i] > 0.5 * Fv[i]) G0[i] = 1;
  // "claramente": maioria verde num raio de ~3 m (some o pixel solto e a faixa fina de borda)
  const rm = Math.max(1, Math.round(3 / mpp)), Gb = blur(G0, W, rm), Fb = blur(F, W, rm);
  let nveg = 0;
  for (let i = 0; i < n; i++) if (G0[i] && Gb[i] > 0.6 * Fb[i]) { veg[i] = 1; nveg++; }
  if (nveg < 20) return null;
  // saída no dobro da resolução, sem borrado: borda nítida que segue a curva da mancha
  const Vg = blur(veg, W, 1), U = 2, WO = W * U, img = new ImageData(WO, WO), o = img.data;
  const at = (A, fx, fy) => {
    const x0 = Math.min(W - 1, Math.max(0, Math.floor(fx))), y0 = Math.min(W - 1, Math.max(0, Math.floor(fy)));
    const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(W - 1, y0 + 1), tx = clamp01(fx - x0), ty = clamp01(fy - y0);
    return (A[y0 * W + x0] * (1 - tx) + A[y0 * W + x1] * tx) * (1 - ty) + (A[y1 * W + x0] * (1 - tx) + A[y1 * W + x1] * tx) * ty;
  };
  for (let y = 0; y < WO; y++) for (let x = 0; x < WO; x++) {
    if (at(Vg, (x + 0.5) / U - 0.5, (y + 0.5) / U - 0.5) < 0.5) continue;
    const i = (y * WO + x) * 4;
    o[i] = GRASS[0]; o[i + 1] = GRASS[1]; o[i + 2] = GRASS[2]; o[i + 3] = 255;
  }
  const res = { img, trees: [], shrubs: [] };
  if (!plants) return res;

  // árvores: copa (escura/texturizada) pela leitura da foto já usada nas áreas verdes; todas avulsas
  const cls = classify(sat, veg);
  if (cls) { cls.core = new Float32Array(n); res.trees = singleTrees(cls, S, gh); }
  // arbustos: verde fora das copas, um a cada ~2,6 m (com sorteio fixo pela posição no mundo)
  const tree = cls ? cls.tree : new Float32Array(n), step = 2.6, gi = Math.max(1, Math.round(step / mpp));
  for (let j = 0; j < W; j += gi) for (let i = 0; i < W; i += gi) {
    const jx = Math.min(W - 1, i + Math.floor(h2(i, j, 21) * gi)), jy = Math.min(W - 1, j + Math.floor(h2(i, j, 22) * gi)), q = jy * W + jx;
    if (!veg[q] || tree[q] > 0.3 || h2(i, j, 23) > 0.75) continue;
    // longe da borda (prédio/rua): o arbusto não invade
    if (Fv[q] < 0.85) continue;
    const xm = (jx + 0.5) * mpp, zm = (jy + 0.5) * mpp;
    res.shrubs.push(xm, gh(xm, zm), zm, 0.7 + 0.6 * h2(i, j, 24), h2(i, j, 25));
  }
  return res;
}

/**
 * Plantas baixas das áreas verdes (parques, praças, jardins, matas), alternando espécies do bioma (engine/biome.js):
 *  - gramado aberto: canteiros e moitas agrupados em manchas (ruído de ~18 m), e plantas soltas raras fora delas;
 *  - borda de mata e chão sob árvores avulsas: arbustos e samambaias mais frequentes;
 *  - dentro da mata fechada (sob a casca da copa, shell): sub-bosque ralo (samambaia, bananeira, palmito...).
 * green = máscara MS×MS (0 fora, 1 parque/jardim, 2 mata); tree/core = campos de copa da foto (vegetation.js/classify)
 * ou null (sem foto: a mata do mapa vale como copa). (ox, oz) = canto do bloco no mundo (m). Devolve
 * [x, y, z, escala, espécie + variação] por planta (biome.js/packKind).
 */
export function greenPlants(green, tree, core, MS, S, gh, bio, ox, oz, shell) {
  return plantsLoop(green, tree, core, MS, S, gh, bio, ox, oz, shell);
}
function plantsLoop(green, tree, core, MS, S, gh, bio, ox, oz, shell) {
  const out = [], step = 2.6, mpp = S / MS, MAX = 5000;   // teto de segurança (custo de desenho)
  for (let zz = step / 2; zz < S; zz += step) for (let xx = step / 2; xx < S; xx += step) {
    const wx0 = xx + ox, wz0 = zz + oz, gi = Math.floor(wx0 / step), gj = Math.floor(wz0 / step);
    const xm = xx + (h2(gi, gj, 71) - 0.5) * step * 0.9, zm = zz + (h2(gi, gj, 72) - 0.5) * step * 0.9;
    const pi = Math.min(MS - 1, Math.max(0, Math.floor(xm / mpp))), pj = Math.min(MS - 1, Math.max(0, Math.floor(zm / mpp))), q = pj * MS + pi;
    const g = green[q];
    if (!g) continue;
    const wx = xm + ox, wz = zm + oz;
    const t = tree ? tree[q] : g === 2 ? 0.7 : 0, c = core ? core[q] : g === 2 ? 1 : 0;
    const u = h2(gi, gj, 73);
    let ctx, prob, sc = 0.75 + 0.5 * h2(gi, gj, 74);
    if (c > 0.5) { if (!shell) continue; ctx = 'under'; prob = 0.05; sc *= 1.1; }
    else if (t > 0.35) { ctx = 'under'; prob = g === 2 ? 0.22 : 0.08; }
    else {
      const n = patchNoise(wx, wz, 18, g === 2 ? 81 : 82);
      if (g === 2) { ctx = 'open'; prob = n > 0.55 ? 0.3 : 0.06; }                      // clareira / borda de mata
      else if (n > 0.79) { ctx = 'bed'; prob = 0.55; sc *= 0.9; }                       // canteiro / moita agrupada
      else if (n > 0.64) { ctx = 'open'; prob = 0.12; }
      else { ctx = 'open'; prob = 0.015; }
    }
    if (u > prob) continue;
    out.push(xm, gh(xm, zm), zm, sc, packKind(plantKind(bio, ctx, wx, wz), h2(gi, gj, 75)));
    if (out.length >= MAX * 5) return out;
  }
  return out;
}
