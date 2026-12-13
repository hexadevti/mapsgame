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
export const SAT_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const tiles = new Map();

function satTile(z, x, y) {
  const k = `${z}/${x}/${y}`;
  let p = tiles.get(k);
  if (!p) {
    p = fetch(SAT_URL(z, x, y)).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? createImageBitmap(b) : null)).catch(softFail(null));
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
 *  shell (blocos perto): a copa é uma casca fechada que começa a ~2,5 m do chão (dá para ver por baixo), com
 *  troncos sob os centros das copas, devolvidos como [x, y, z, altura, grossura] por tronco.
 *  Sem shell (blocos longe): a manta desce até o chão na borda, mais barata. */
export function canopyMesh(cls, S, gs, gh, isWood, bm, ox, oz, shell) {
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
  // a mata é a união das copas: cada copa tem a sua altura de árvore (9 a 20 m, mesma faixa das árvores
  // avulsas) e forma de domo; entre copas fica um "piso" de folhagem mais baixo
  const crownH = (i, j) => 9 + 11 * h2(i, j, seed + 4) ** 1.3;
  const crowns = (xm, zm) => {
    xm += ox; zm += oz;
    const ci = Math.floor(xm / cr), cj = Math.floor(zm / cr);
    let best = 0, sum = 0;
    for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) {
      const [px, pz, r0] = center(i, j), hc = crownH(i, j), rr = Math.max(r0, hc * 0.4);   // árvore alta = copa larga
      sum += hc;
      const d2 = ((xm - px) ** 2 + (zm - pz) ** 2) / (rr * rr);
      if (d2 < 1) best = Math.max(best, hc * (0.6 + 0.4 * Math.sqrt(Math.sqrt(1 - d2))));
    }
    return Math.max(best, (sum / 9) * 0.6);
  };
  const BASE = [0.2, 0.36, 0.13];       // mesma cor da copa das árvores avulsas (linear)
  const CLEAR = shell ? 2.5 : 0;        // vão livre sob a copa (m)
  const nx = Math.ceil(S / gs) + 1, step = S / (nx - 1);
  const H = new Float32Array(nx * nx), top = new Int32Array(nx * nx).fill(-1), bot = new Int32Array(nx * nx).fill(-1);
  for (let j = 0; j < nx; j++) for (let i = 0; i < nx; i++) {
    const xm = i * step, zm = j * step;
    const cov = sstep(0.28, 0.62, at(tree, xm, zm));
    if (cov <= 0) continue;
    const big = (isWood(xm, zm) ? 1.08 : 0.95) * (0.9 + 0.2 * h2(Math.floor((xm + ox) / 80), Math.floor((zm + oz) / 80), seed + 3));
    H[j * nx + i] = Math.max(0, cov * (crowns(xm, zm) * big - CLEAR));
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
  for (let k = 0; k < nx * nx; k++) {
    if (!(H[k] > 0)) continue;
    const f = Math.min(1, (Dg[k] * step) / RE);
    H[k] *= Math.sqrt(f * (2 - f));
  }
  const vert = (k, under) => {
    const xm = (k % nx) * step, zm = Math.floor(k / nx) * step, h = H[k], g = gh(xm, zm);
    if (h < 0.8) return bm.v(xm, shell ? g + CLEAR : g - 0.6, zm, 0, 1, 0, BASE.map((x) => x * 0.55));   // borda: comum às duas faces
    if (under) return bm.v(xm, g + CLEAR + h * 0.22, zm, 0, -1, 0, BASE.map((x) => x * 0.45));
    const s = colAt(xm, zm).map(s2l), l = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2] + 1e-4;
    const hue = s.map((x) => Math.min(1.6, Math.max(0.5, x / l)));            // tom da foto (mais amarelo / mais azul)
    const lit = Math.min(1.3, Math.max(0.75, (l / 0.035) ** 0.3));           // copa clara / escura na foto
    const tip = 0.72 + 0.28 * Math.min(1, h / 10);                           // mais escuro por baixo
    return bm.v(xm, g + CLEAR + h, zm, 0, 1, 0, BASE.map((x, q) => x * (0.5 + 0.5 * hue[q]) * lit * tip));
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
  // troncos: sob cada centro de copa onde a copa é cheia
  const trunks = [];
  if (shell) {
    for (let cj = Math.floor(oz / cr); cj <= Math.floor((oz + S) / cr); cj++) for (let ci = Math.floor(ox / cr); ci <= Math.floor((ox + S) / cr); ci++) {
      const [px, pz, rr] = center(ci, cj), xm = px - ox, zm = pz - oz;
      if (xm < 0 || zm < 0 || xm >= S || zm >= S) continue;
      const k = Math.min(nx - 1, Math.round(zm / step)) * nx + Math.min(nx - 1, Math.round(xm / step));
      if (H[k] < 3) continue;
      trunks.push(xm, gh(xm, zm) - 0.3, zm, CLEAR + H[k] * 0.3 + 0.6, 0.45 + 0.8 * rr / cr);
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
      trunks.push(xm, gh(xm, zm) - 0.3, zm, CLEAR + H[k] * 0.25 + 0.6, 0.6 + 0.5 * h2(wx, wz, seed + 8));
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
 * Chão livre (camada "Chão pela foto"): onde não há prédio, via, água nem área verde do mapa (free[i] = 1), a foto
 * de satélite só serve para ler o que há ali; nada da foto vai para o chão.
 *  - verde de planta: árvores avulsas onde a foto mostra copa, plantas baixas (arbustos) no resto; por baixo,
 *    calçada cinza;
 *  - outras cores: cada mancha vira um piso de cor lisa da paleta (concreto, piso claro, cimento, cerâmica
 *    vermelha, pedra bege, terra), escolhido pela cor média da foto em volta e limpo por voto da vizinhança.
 * S = lado do bloco (m); gh(x,z) = chão; plants = pôr árvores e arbustos (só nos blocos perto).
 * Devolve { img (ImageData, transparente fora do chão livre), trees, shrubs } ou null se quase nada é livre.
 * trees/shrubs: [x, y, z, escala, variação] por planta.
 */
const FLOOR = [
  [196, 194, 188],   // 0 concreto / calçada (base)
  [226, 223, 214],   // 1 piso claro
  [146, 145, 141],   // 2 cimento escuro, pátio
  [176, 116, 92],    // 3 cerâmica vermelha
  [204, 186, 152],   // 4 pedra / areia bege
  [150, 122, 94],    // 5 terra batida
];
export function freeGround(sat, free, S, gh, plants) {
  const { data, W } = sat, n = W * W, mpp = S / W;
  let cnt = 0;
  for (let i = 0; i < n; i++) cnt += free[i];
  if (cnt < n * 0.02) return null;
  // planta: verde dominante na foto (~1,5 m em volta)
  const F = new Float32Array(n), V = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!free[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    F[i] = 1; V[i] = clamp01((2 * g - r - b - 4) / 30);
  }
  const rv = Math.max(1, Math.round(1.5 / mpp)), Fv = blur(F, W, rv), Vv = blur(V, W, rv);
  const veg = new Uint8Array(n);
  let nveg = 0;
  for (let i = 0; i < n; i++) if (free[i] && Vv[i] > 0.38 * Fv[i]) { veg[i] = 1; nveg++; }

  // pisos: cor média (~1 m) só entre pixels livres sem planta; sombra sobe ao claro típico da área
  const P = new Float32Array(n), R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), hist = new Uint32Array(256);
  let np = 0;
  for (let i = 0; i < n; i++) {
    if (!free[i] || veg[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    P[i] = 1; R[i] = r; G[i] = g; B[i] = b; np++;
    hist[Math.round(0.3 * r + 0.59 * g + 0.11 * b)]++;
  }
  const pct = (p) => { let s = 0; for (let v = 0; v < 256; v++) { s += hist[v]; if (s >= np * p) return v; } return 255; };
  const med = Math.max(40, np ? pct(0.5) : 128);
  const rc = Math.max(1, Math.round(1 / mpp)), Pb = blur(P, W, rc), Rb = blur(R, W, rc), Gb = blur(G, W, rc), Bb = blur(B, W, rc);
  const K = FLOOR.length, vote = Array.from({ length: K }, () => new Float32Array(n));
  for (let i = 0; i < n; i++) {
    if (!free[i]) continue;
    let k = 0;
    if (!veg[i] && Pb[i] > 0.05) {
      let r = Rb[i] / Pb[i], g = Gb[i] / Pb[i], b = Bb[i] / Pb[i];
      const l = Math.max(1, 0.3 * r + 0.59 * g + 0.11 * b);
      // brilho relativo à mediana da área (a foto de cada lugar tem exposição diferente), levado à escala da paleta
      const lt = 196 * Math.min(1.25, Math.max(0.7, l / med)), f = lt / l;
      r *= f; g *= f; b *= f;
      let best = 1e9;
      for (let c = 0; c < K; c++) {
        const q = FLOOR[c], dr = r - q[0], dg = g - q[1], db = b - q[2];
        // matiz pesa mais que brilho: a foto varia muito em claro/escuro, pouco no tom
        const dl = 0.3 * dr + 0.59 * dg + 0.11 * db, d = 0.35 * dl * dl + (dr - dl) ** 2 + (dg - dl) ** 2 + (db - dl) ** 2 + (c ? 120 : 0);
        if (d < best) { best = d; k = c; }
      }
    }
    vote[k][i] = 1;
  }
  // limpeza por voto (~2,5 m), duas rodadas: manchas pequenas e as faixas finas da borda (cor misturada de dois
  // pisos, que cai num terceiro) são engolidas pelos vizinhos
  const rm = Math.max(1, Math.round(2.5 / mpp));
  let vb = vote.map((v) => blur(v, W, rm));
  for (let i = 0; i < n; i++) {
    if (!free[i]) continue;
    let k = 0, bv = -1;
    for (let c = 0; c < K; c++) { if (vb[c][i] > bv) { bv = vb[c][i]; k = c; } vote[c][i] = 0; }
    vote[k][i] = 1;
  }
  vb = vote.map((v) => blur(v, W, rm));
  // saída no dobro da resolução, sem borrado: os campos de voto (suaves) são interpolados e cada pixel fica com o
  // piso que vence ali; a borda sai nítida mas segue a curva da mancha (sem degraus de pixel da foto)
  const Ff = blur(F, W, 1), U = 2, WO = W * U, img = new ImageData(WO, WO), o = img.data;
  const at = (A, fx, fy) => {
    const x0 = Math.min(W - 1, Math.max(0, Math.floor(fx))), y0 = Math.min(W - 1, Math.max(0, Math.floor(fy)));
    const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(W - 1, y0 + 1), tx = clamp01(fx - x0), ty = clamp01(fy - y0);
    return (A[y0 * W + x0] * (1 - tx) + A[y0 * W + x1] * tx) * (1 - ty) + (A[y1 * W + x0] * (1 - tx) + A[y1 * W + x1] * tx) * ty;
  };
  for (let y = 0; y < WO; y++) for (let x = 0; x < WO; x++) {
    const fx = (x + 0.5) / U - 0.5, fy = (y + 0.5) / U - 0.5;
    if (at(Ff, fx, fy) < 0.5) continue;
    let k = 0, bv = -1;
    for (let c = 0; c < K; c++) { const v = at(vb[c], fx, fy); if (v > bv) { bv = v; k = c; } }
    const q = FLOOR[k], i = (y * WO + x) * 4;
    o[i] = q[0]; o[i + 1] = q[1]; o[i + 2] = q[2]; o[i + 3] = 255;
  }
  const res = { img, trees: [], shrubs: [] };
  if (!plants || nveg < 20) return res;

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
