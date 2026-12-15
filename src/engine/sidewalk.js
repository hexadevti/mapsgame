// CALÇADA: faixa de concreto de 2 m ao longo da borda do asfalto, só pintada no chão (decalque, sem meio-fio nem
// nenhum outro elemento 3D). Um modelo só, sobre a distância ao pavimento de carros (pave.js), regra a regra:
//  1. A faixa vai da borda do pavimento (pista, nós e cantos das esquinas — o arco da esquina já vem dali) até W m
//     dela. Para dentro da pista ela entra IN m, escondida sob o asfalto: a borda que se vê é a da pista.
//  2. Via expressa, alça, via de serviço (acesso, pátio, beco) e trilha não têm calçada. A calçada da rua é cortada
//     em linha reta nas bordas da boca do acesso (como no rebaixo de garagem) e, ao longo do acesso ou da expressa,
//     termina na linha de fora da calçada da rua (a W m do asfalto das vias com calçada).
//  3. Não há calçada sobre água, prédio, piso de estacionamento nem pátio de aeroporto.
//  4. Pela foto de satélite (quando há), por QUARTEIRÃO: a faixa em volta de um quarteirão é um pedaço contínuo
//     (pelas esquinas, cortado só pelo asfalto). A foto vota em cada ponto dele (planta/terra ou piso); se o
//     quarteirão tem um trecho de calçada (MIN_RUN m de faixa, ou a maioria dela), a calçada vai inteira até as
//     esquinas; senão (beira de mato, acostamento de terra) não há calçada em volta dele.
//  5. Árvore na faixa: buraco no concreto em volta do tronco, redondo ou quadrado (sorteio fixo pela posição), de
//     0,8 a 1,2 m; o quadrado alinhado com a rua.
//  6. JARDIM na frente dos lotes: logo atrás da calçada (a W + 1 m do asfalto), fora de prédio, acesso e árvore.
//     O estilo muda a cada lote de ~12 m de frente (sorteio fixo pela posição): no bairro de gramado, nada, cerca
//     viva, arbustos espaçados, flores com arbustos ou canteiro de flores; no chão de concreto, nada, floreiras ou
//     cerca viva. Saída: [x, y, z, tipo, rumo, variação] por peça (GARDEN = tipos, desenhados em world.js).
// CHÃO DOS QUARTEIRÕES (blockZone): o chão livre do quarteirão não fica na cor do mapa: é gramado no bairro e
// concreto na área urbana alta — muitos prédios altos em volta (média ponderada pela área de >= 12 m com >= 15%
// do chão construído, ou >= 55% construído) ou uso do solo comercial/industrial.
// O contorno sai por marching squares num campo g (g < 0 = concreto) amostrado a cada 2 células do raster do
// pavimento (~1,1 m), com as bordas interpoladas; os buracos são recortados na geometria (exatos).

const W = 2;             // m: largura da calçada
const IN = 0.4;          // m: quanto a faixa entra sob a pista
const LIFT = 0.03;       // m: acima do chão (o material ainda puxa para a frente com polygonOffset)
const UNPAVED = 0.65;    // fração de planta/terra na foto (média de ~8 m) a partir da qual o ponto vota "sem calçada"
const PIT = [0.4, 0.6];  // m: meio lado / raio do buraco da árvore
export const GARDEN = { shrub: 0, flower: 1, hedge: 2, planter: 3 };
const MIN_RUN = 15;      // m: trecho de calçada na foto que basta para o quarteirão inteiro ter calçada

// distância chanfrada (3-4 em células) a partir das células com 0, no lugar
function chamfer(D, R) {
  const a = 1, b = Math.SQRT2;
  for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
    const k = j * R + i; let v = D[k];
    if (v === 0) continue;
    if (i > 0) v = Math.min(v, D[k - 1] + a);
    if (j > 0) { v = Math.min(v, D[k - R] + a); if (i > 0) v = Math.min(v, D[k - R - 1] + b); if (i < R - 1) v = Math.min(v, D[k - R + 1] + b); }
    D[k] = v;
  }
  for (let j = R - 1; j >= 0; j--) for (let i = R - 1; i >= 0; i--) {
    const k = j * R + i; let v = D[k];
    if (v === 0) continue;
    if (i < R - 1) v = Math.min(v, D[k + 1] + a);
    if (j < R - 1) { v = Math.min(v, D[k + R] + a); if (i < R - 1) v = Math.min(v, D[k + R + 1] + b); if (i > 0) v = Math.min(v, D[k + R - 1] + b); }
    D[k] = v;
  }
}

// média móvel separável (raio r) de um campo W×W
function blur(F, Wd, r) {
  const tmp = new Float32Array(F.length), out = new Float32Array(F.length), k = 1 / (2 * r + 1);
  for (let y = 0; y < Wd; y++) {
    const o = y * Wd; let s = 0;
    for (let i = -r; i <= r; i++) s += F[o + Math.min(Wd - 1, Math.max(0, i))];
    for (let x = 0; x < Wd; x++) { tmp[o + x] = s * k; s += F[o + Math.min(Wd - 1, x + r + 1)] - F[o + Math.max(0, x - r)]; }
  }
  for (let x = 0; x < Wd; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(Wd - 1, Math.max(0, i)) * Wd + x];
    for (let y = 0; y < Wd; y++) { out[y * Wd + x] = s * k; s += tmp[Math.min(Wd - 1, y + r + 1) * Wd + x] - tmp[Math.max(0, y - r) * Wd + x]; }
  }
  return out;
}

const hash = (x, z, s) => { let h = Math.imul(Math.round(x * 100), 374761393) ^ Math.imul(Math.round(z * 100), 668265263) ^ Math.imul(s, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

// polígono convexo P cortado pelo semiplano à esquerda (sg = 1) ou à direita (sg = -1) de a→b
function clip(P, a, b, sg) {
  const ex = b[0] - a[0], ez = b[1] - a[1], o = [];
  const f = (p) => sg * (ex * (p[1] - a[1]) - ez * (p[0] - a[0]));
  for (let k = 0; k < P.length; k++) {
    const p = P[k], q = P[(k + 1) % P.length], fp = f(p), fq = f(q);
    if (fp >= 0) o.push(p);
    if ((fp >= 0) !== (fq >= 0)) { const t = fp / (fp - fq); o.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return o;
}
// convexo P menos convexo H (anti-horário): pedaços convexos disjuntos, um por lado de H
function subtract(P, H) {
  const out = [];
  let rest = P;
  for (let e = 0; e < H.length && rest.length >= 3; e++) {
    const a = H[e], b = H[(e + 1) % H.length], o = clip(rest, a, b, -1);
    if (o.length >= 3) out.push(o);
    rest = clip(rest, a, b, 1);
  }
  return out;
}

/**
 * Malha da calçada de um bloco de S m, em `mesh` (cor `col`).
 *  D, R, cs        raster de distância ao pavimento (paveMap: células de cs m, D em células, 0 = asfalto)
 *  E, m            unidades do bloco e metros por unidade (as feições dos desenhos estão em unidades do bloco)
 *  gh, gn          chão e normal (m)
 *  sat             foto do bloco { data, W } ou null
 *  drawBlock(c)    pinta (fill) onde não há calçada: água, prédio, estacionamento, aeroporto
 *  drawExcl(c)     risca a pegada das vias sem calçada (expressa, alça, serviço, trilha); devolve se riscou algo
 *  trees           listas [x, y, z, escala, variação] (m) das árvores e troncos do bloco
 *  zoneAt(x, z)    > 0 = área urbana de concreto (blockZone), senão bairro de gramado; null = sem jardim
 * Devolve o jardim (regra 6): [x, y, z, tipo, rumo, variação] por peça.
 */
export function sidewalk({ D, R, cs, S, m, gh, gn, sat, drawBlock, drawExcl, trees, mesh, col, zoneAt }) {
  const n = R * R;
  // distância com sinal à borda do pavimento (m): + fora, - dentro da pista
  const Din = new Float32Array(n);
  for (let k = 0; k < n; k++) Din[k] = D[k] > 0 ? 0 : 1e9;
  chamfer(Din, R);
  const sd = new Float32Array(n);
  for (let k = 0; k < n; k++) sd[k] = D[k] > 0 ? (D[k] - 0.5) * cs : -(Din[k] - 0.5) * cs;
  const cellAt = (x, z) => Math.min(R - 1, Math.max(0, Math.floor(z / cs))) * R + Math.min(R - 1, Math.max(0, Math.floor(x / cs)));

  // regra 2: sem calçada na pegada das vias sem calçada (a boca do acesso corta a calçada da rua em linha reta,
  // nas bordas do acesso) nem a mais de W do asfalto das vias com calçada (ao longo do acesso e da expressa a faixa
  // termina rente à linha de fora da calçada da rua). Os dois campos são contínuos: o fim da calçada sai nítido.
  let fp = null, dk = null;
  {
    const c = new OffscreenCanvas(R, R).getContext('2d', { willReadFrequently: true });
    c.setTransform(m / cs, 0, 0, m / cs, 0, 0);
    c.lineCap = 'butt'; c.lineJoin = 'round'; c.strokeStyle = '#fff';
    if (drawExcl(c)) {
      const px = c.getImageData(0, 0, R, R).data, Dk = new Float32Array(n);
      fp = new Float32Array(n); dk = new Float32Array(n);
      for (let k = 0; k < n; k++) { fp[k] = px[k * 4 + 3] / 255; Dk[k] = D[k] === 0 && fp[k] < 0.5 ? 0 : 1e9; }
      chamfer(Dk, R);
      for (let k = 0; k < n; k++) dk[k] = (Dk[k] - 0.5) * cs;
    }
  }

  // regra 3: cobertura (0..1, com antisserrilhado) de água, prédio, estacionamento e aeroporto em cada célula
  const blk = new Float32Array(n);
  {
    const c = new OffscreenCanvas(R, R).getContext('2d', { willReadFrequently: true });
    c.setTransform(m / cs, 0, 0, m / cs, 0, 0);
    c.fillStyle = '#fff';
    drawBlock(c);
    const px = c.getImageData(0, 0, R, R).data;
    for (let k = 0; k < n; k++) blk[k] = px[k * 4 + 3] / 255;
  }

  // regra 4: a decisão é por QUARTEIRÃO. A faixa em volta de um quarteirão é um pedaço só (contínua pelas
  // esquinas, cortada só pelo asfalto); a foto vota em cada ponto dela (planta/terra numa média de ~8 m ou não) e,
  // se o quarteirão tem um trecho de calçada de verdade, a calçada vai inteira até as esquinas.
  let drop = null;
  if (sat) {
    const { data, W: SW } = sat, sn = SW * SW, mpp = S / SW, F = new Float32Array(sn), V = new Float32Array(sn);
    for (let j = 0; j < SW; j++) for (let i = 0; i < SW; i++) {
      const k = cellAt((i + 0.5) * mpp, (j + 0.5) * mpp), s = sd[k];
      if (s < 0.8 || s > 3.5 || blk[k] > 0.5) continue;
      const q = j * SW + i, r = data[q * 4], g = data[q * 4 + 1], b = data[q * 4 + 2];
      if (Math.max(r, g, b) < 55) continue;   // sombra: não vota
      F[q] = 1;
      // planta: verde dominante; terra: avermelhada/amarronzada (concreto e asfalto são cinza, quase sem cor)
      if (2 * g - r - b > 14 || (r - b > 40 && r >= g)) V[q] = 1;
    }
    const rb = Math.max(1, Math.round(4 / mpp)), Fb = blur(F, SW, rb), Vb = blur(V, SW, rb);
    const fracAt = (k) => { const x = ((k % R) + 0.5) * cs, z = (Math.floor(k / R) + 0.5) * cs, q = Math.min(SW - 1, Math.floor(z / mpp)) * SW + Math.min(SW - 1, Math.floor(x / mpp)); return Fb[q] > 0.01 ? Vb[q] / Fb[q] : -1; };
    // pedaços contínuos da faixa (4-vizinhança, sem atravessar asfalto; prédio e acesso não cortam o pedaço)
    const lab = new Int32Array(n).fill(-1), stack = new Int32Array(n), ok = [];
    const band = (k) => D[k] > 0 && sd[k] <= W + 0.6;
    for (let k0 = 0; k0 < n; k0++) {
      if (lab[k0] >= 0 || !band(k0)) continue;
      const id = ok.length;
      let top = 0, paved = 0, unp = 0;
      stack[top++] = k0; lab[k0] = id;
      while (top) {
        const k = stack[--top], i = k % R;
        if (sd[k] >= 0.3 && sd[k] <= W && blk[k] < 0.5 && !(fp && (fp[k] >= 0.5 || dk[k] > W))) {
          const f = fracAt(k);
          if (f >= 0) { if (f < UNPAVED) paved++; else unp++; }
        }
        if (i > 0 && lab[k - 1] < 0 && band(k - 1)) { lab[k - 1] = id; stack[top++] = k - 1; }
        if (i < R - 1 && lab[k + 1] < 0 && band(k + 1)) { lab[k + 1] = id; stack[top++] = k + 1; }
        if (k >= R && lab[k - R] < 0 && band(k - R)) { lab[k - R] = id; stack[top++] = k - R; }
        if (k < n - R && lab[k + R] < 0 && band(k + R)) { lab[k + R] = id; stack[top++] = k + R; }
      }
      // tem calçada: sem voto da foto, um trecho de calçada (MIN_RUN m de faixa) ou a maioria (quarteirão pequeno)
      const tot = paved + unp;
      ok.push(tot === 0 || paved >= 0.5 * tot || paved * cs * cs >= MIN_RUN * W);
    }
    // a parte da faixa sob a pista fica com o pedaço vizinho
    for (const dir of [1, -1]) for (let k = dir > 0 ? 0 : n - 1; k >= 0 && k < n; k += dir) {
      if (lab[k] >= 0 || D[k] > 0 || sd[k] < -IN - 2 * cs) continue;
      const i = k % R;
      lab[k] = i > 0 && lab[k - 1] >= 0 ? lab[k - 1] : i < R - 1 && lab[k + 1] >= 0 ? lab[k + 1] : k >= R && lab[k - R] >= 0 ? lab[k - R] : k < n - R && lab[k + R] >= 0 ? lab[k + R] : -1;
    }
    drop = new Uint8Array(n);
    for (let k = 0; k < n; k++) if (lab[k] >= 0 && !ok[lab[k]]) drop[k] = 1;
  }

  // nós do campo: a cada 2 células (h m), do canto 0 ao S. Campo g (g < 0 = concreto): o maior dos "não" de cada
  // regra, em metros, com a média das 4 células em volta do nó (a borda sai interpolada entre os nós)
  const NG = (R >> 1) + 1, h = 2 * cs, G = new Float32Array(NG * NG);
  for (let j = 0; j < NG; j++) for (let i = 0; i < NG; i++) {
    let s = 0, f = 0, kd = 0, b = 0, dr = 0;
    for (const dj of [-1, 0]) for (const di of [-1, 0]) {
      const k = Math.min(R - 1, Math.max(0, 2 * j + dj)) * R + Math.min(R - 1, Math.max(0, 2 * i + di));
      s += sd[k]; b += blk[k];
      if (fp) { f += fp[k]; kd += dk[k]; }
      if (drop) dr += drop[k];
    }
    s /= 4; f /= 4; kd /= 4; b /= 4; dr /= 4;
    let g = Math.max(s - W, -s - IN);
    if (g < 1) {
      if (fp) g = Math.max(g, (f - 0.5) * h, kd - W);
      g = Math.max(g, (b - 0.5) * h);
      if (drop) g = Math.max(g, (dr - 0.5) * h);
    }
    G[j * NG + i] = g;
  }
  const gAt = (x, z) => G[Math.min(NG - 1, Math.max(0, Math.round(z / h))) * NG + Math.min(NG - 1, Math.max(0, Math.round(x / h)))];

  // regra 5: buraco em volta de cada árvore na faixa
  const holes = [], HB = new Map();
  const sdAt = (x, z) => sd[cellAt(x, z)];
  for (const Lst of trees) if (Lst) for (let t = 0; t < Lst.length; t += 5) {
    const x = Lst[t], z = Lst[t + 2];
    if (x < 0 || z < 0 || x >= S || z >= S) continue;
    const s = sdAt(x, z);
    if (s < 0 || s > W + 0.5 || gAt(x, z) > h) continue;   // fora da faixa (ou ali não há calçada)
    const r = PIT[0] + (PIT[1] - PIT[0]) * hash(x, z, 2);
    let nx = sdAt(x + 2 * cs, z) - sdAt(x - 2 * cs, z), nz = sdAt(x, z + 2 * cs) - sdAt(x, z - 2 * cs);
    const nl = Math.hypot(nx, nz);
    if (nl > 1e-6) { nx /= nl; nz /= nl; } else { nx = 1; nz = 0; }
    const tx = -nz, tz = nx;
    let H;
    if (hash(x, z, 1) < 0.5) {   // redondo
      H = [];
      for (let k = 0; k < 20; k++) { const a = (k / 20) * Math.PI * 2; H.push([x + Math.cos(a) * r, z + Math.sin(a) * r]); }
    } else H = [[x + (nx + tx) * r, z + (nz + tz) * r], [x + (-nx + tx) * r, z + (-nz + tz) * r], [x + (-nx - tx) * r, z + (-nz - tz) * r], [x + (nx - tx) * r, z + (nz - tz) * r]];
    let ar = 0;
    for (let k = 0; k < H.length; k++) { const p = H[k], q = H[(k + 1) % H.length]; ar += p[0] * q[1] - q[0] * p[1]; }
    if (ar < 0) H.reverse();
    const hi = holes.length, rr = r * Math.SQRT2;
    holes.push(H);
    for (let j = Math.floor((z - rr) / h); j <= Math.floor((z + rr) / h); j++) for (let i = Math.floor((x - rr) / h); i <= Math.floor((x + rr) / h); i++) {
      const k = j * NG + i; let l = HB.get(k); if (!l) HB.set(k, (l = [])); l.push(hi);
    }
  }

  // marching squares: em cada célula de nós, o contorno dos cantos dentro + cruzamentos nas arestas, na ordem da
  // volta (polígono convexo: todos os vértices na borda do quadrado). Vértices de canto e de aresta compartilhados.
  mesh.part('calçada');
  const vid = new Int32Array(NG * NG * 3).fill(-1);
  const vert = (key, x, z) => {
    if (vid[key] >= 0) return vid[key];
    const nr = gn(x, z);
    return (vid[key] = mesh.v(x, gh(x, z) + LIFT, z, nr[0], nr[1], nr[2], col));
  };
  const free = (x, z) => { const nr = gn(x, z); return mesh.v(x, gh(x, z) + LIFT, z, nr[0], nr[1], nr[2], col); };
  const poly = [], keys = [];
  for (let j = 0; j < NG - 1; j++) for (let i = 0; i < NG - 1; i++) {
    const c = [j * NG + i, j * NG + i + 1, (j + 1) * NG + i + 1, (j + 1) * NG + i];
    const g = [G[c[0]], G[c[1]], G[c[2]], G[c[3]]];
    if (g[0] >= 0 && g[1] >= 0 && g[2] >= 0 && g[3] >= 0) continue;
    const cx = [i * h, (i + 1) * h, (i + 1) * h, i * h], cz = [j * h, j * h, (j + 1) * h, (j + 1) * h];
    poly.length = 0; keys.length = 0;
    for (let e = 0; e < 4; e++) {
      const a = e, b = (e + 1) & 3;
      if (g[a] < 0) { poly.push([cx[a], cz[a]]); keys.push(c[a] * 3); }
      if ((g[a] < 0) !== (g[b] < 0)) {
        // cruzamento calculado sempre do nó de menor índice (o mesmo ponto para as duas células da aresta)
        const [p, q] = c[a] < c[b] ? [a, b] : [b, a], t = g[p] / (g[p] - g[q]);
        poly.push([cx[p] + (cx[q] - cx[p]) * t, cz[p] + (cz[q] - cz[p]) * t]);
        keys.push(c[p] * 3 + (e === 0 || e === 2 ? 1 : 2));
      }
    }
    if (poly.length < 3) continue;
    const hl = HB.get(j * NG + i);
    if (!hl) {
      const ids = poly.map((p, k) => vert(keys[k], p[0], p[1]));
      for (let k = 1; k < ids.length - 1; k++) mesh.tri(ids[0], ids[k], ids[k + 1], 0, 1, 0);
      continue;
    }
    let pieces = [poly.map((p) => p)];
    for (const hi of hl) pieces = pieces.flatMap((P) => subtract(P, holes[hi]));
    for (const P of pieces) {
      const ids = P.map((p) => free(p[0], p[1]));
      for (let k = 1; k < ids.length - 1; k++) mesh.tri(ids[0], ids[k], ids[k + 1], 0, 1, 0);
    }
  }
  // regra 6: jardim na frente dos lotes
  const garden = [];
  if (!zoneAt) return garden;
  const TG = W + 1, near = new Map(), GC = 2;
  const tg = new Map();   // árvores por célula de 2 m (o jardim não encosta no tronco)
  for (const Lst of trees) if (Lst) for (let t = 0; t < Lst.length; t += 5) { const k = Math.floor(Lst[t] / GC) * 4099 + Math.floor(Lst[t + 2] / GC); let l = tg.get(k); if (!l) tg.set(k, (l = [])); l.push(Lst[t], Lst[t + 2]); }
  const close = (map, x, z, r) => {
    const i0 = Math.floor(x / GC), j0 = Math.floor(z / GC), n = Math.ceil(r / GC);
    for (let j = j0 - n; j <= j0 + n; j++) for (let i = i0 - n; i <= i0 + n; i++) {
      const l = map.get(i * 4099 + j); if (!l) continue;
      for (let q = 0; q < l.length; q += 2) if ((l[q] - x) ** 2 + (l[q + 1] - z) ** 2 < r * r) return true;
    }
    return false;
  };
  const busy = (x, z) => { const k = cellAt(x, z); return blk[k] > 0.05 || (fp && (fp[k] > 0.05 || dk[k] > W + 2.5)); };
  const SP = 0.5;
  for (let z0 = SP / 2; z0 < S; z0 += SP) for (let x0 = SP / 2; x0 < S; x0 += SP) {
    const s = sd[cellAt(x0, z0)];
    if (s < W + 0.6 || s > W + 1.4) continue;
    let nx = sdAt(x0 + 2 * cs, z0) - sdAt(x0 - 2 * cs, z0), nz = sdAt(x0, z0 + 2 * cs) - sdAt(x0, z0 - 2 * cs);
    const nl = Math.hypot(nx, nz);
    if (nl < 1e-6) continue;
    nx /= nl; nz /= nl;
    const x = x0 - nx * (s - TG), z = z0 - nz * (s - TG), tx = -nz, tz = nx;
    if (x < 0.5 || z < 0.5 || x > S - 0.5 || z > S - 0.5) continue;
    if (gAt(x - nx * (TG - W / 2), z - nz * (TG - W / 2)) >= 0) continue;   // só atrás de calçada que existe
    if (busy(x, z) || busy(x + tx * 0.7, z + tz * 0.7) || busy(x - tx * 0.7, z - tz * 0.7) || busy(x + nx * 0.7, z + nz * 0.7)) continue;
    if (close(tg, x, z, 1.6)) continue;
    // estilo do lote (~12 m de frente)
    const st = hash(Math.floor(x / 12) * 12, Math.floor(z / 12) * 12, 7), urban = zoneAt(x, z) > 0;
    let kind, sp;
    if (urban) {
      if (st < 0.55) continue;
      if (st < 0.85) { kind = GARDEN.planter; sp = 4; } else { kind = GARDEN.hedge; sp = 1; }
    } else {
      if (st < 0.3) continue;
      if (st < 0.5) { kind = GARDEN.hedge; sp = 1; }
      else if (st < 0.72) { kind = GARDEN.shrub; sp = 2.4; }
      else if (st < 0.9) { kind = hash(x, z, 9) < 0.55 ? GARDEN.flower : GARDEN.shrub; sp = 1.4; }
      else { kind = GARDEN.flower; sp = 1.1; }
    }
    if (close(near, x, z, sp * 0.95)) continue;
    const k = Math.floor(x / GC) * 4099 + Math.floor(z / GC); let l = near.get(k); if (!l) near.set(k, (l = [])); l.push(x, z);
    garden.push(x, gh(x, z), z, kind, Math.atan2(-tz, tx), hash(x, z, 11));
  }
  return garden;
}

/**
 * Chão dos quarteirões (ver o cabeçalho): campo de "urbano" num grid de ZS células por bloco, pelos prédios e pelo uso
 * do solo do tile (feições em unidades do bloco, E por lado; S m por lado). at(x, z) > 0 = concreto; paint(T) =
 * imagem T×T (RGBA) do chão: gramado ou concreto, com a borda entre os dois suave (limiar do campo interpolado).
 */
export const ZONE_COL = { grass: [191, 216, 162], concrete: [212, 208, 199] };
const URBAN_LU = new Set(['commercial', 'retail', 'industrial', 'railway', 'garages', 'bus_station']);
export function blockZone({ bld, landuse, E, S }) {
  const ZS = 64, M = 8, ZW = ZS + 2 * M, cm = S / ZS, n = ZW * ZW;
  // uso do solo comercial/industrial (cobertura 0..1 por célula)
  const c = new OffscreenCanvas(ZW, ZW).getContext('2d', { willReadFrequently: true });
  c.setTransform(ZS / E, 0, 0, ZS / E, M, M); c.fillStyle = '#fff';
  for (const ft of landuse) {
    if (ft.type !== 3 || !URBAN_LU.has(ft.props.class)) continue;
    c.beginPath(); for (const r of ft.geom) { c.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) c.lineTo(r[i][0], r[i][1]); } c.fill();
  }
  const px = c.getImageData(0, 0, ZW, ZW).data, com = new Float32Array(n);
  for (let k = 0; k < n; k++) com[k] = px[k * 4 + 3] / 255;
  // área construída e área x altura por célula (anel a anel: os prédios do tile vêm fundidos em multipolígonos)
  const A = new Float32Array(n), AH = new Float32Array(n), k2 = S / E;
  for (const ft of bld) {
    if (ft.type !== 3) continue;
    const h = Number(ft.props.render_height) || 6;
    let sg = 0;
    for (const r of ft.geom) {
      let a = 0, cx = 0, cz = 0;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const f = r[j][0] * r[i][1] - r[i][0] * r[j][1]; a += f; cx += (r[j][0] + r[i][0]) * f; cz += (r[j][1] + r[i][1]) * f; }
      if (Math.abs(a) < 1e-12) continue;
      cx /= 3 * a; cz /= 3 * a;
      if (!sg) sg = Math.sign(a);
      const ar = (a / 2) * sg * k2 * k2, i = Math.floor((cx / E) * ZS) + M, j = Math.floor((cz / E) * ZS) + M;
      if (i < 0 || j < 0 || i >= ZW || j >= ZW) continue;
      A[j * ZW + i] += ar; AH[j * ZW + i] += ar * h;
    }
  }
  const rb = Math.max(1, Math.round(50 / cm)), Ab = blur(A, ZW, rb), AHb = blur(AH, ZW, rb), Cb = blur(com, ZW, 1);
  const F = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const cov = Ab[k] / (cm * cm), mh = Ab[k] > 1 ? AHb[k] / Ab[k] : 0;
    F[k] = Math.max(Cb[k] - 0.5, Math.min(cov - 0.15, (mh - 12) / 40), cov - 0.55);
  }
  const at = (x, z) => {
    const fx = Math.min(ZW - 1.001, Math.max(0, (x / S) * ZS - 0.5 + M)), fz = Math.min(ZW - 1.001, Math.max(0, (z / S) * ZS - 0.5 + M));
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, k = j * ZW + i;
    return (F[k] * (1 - tx) + F[k + 1] * tx) * (1 - tz) + (F[k + ZW] * (1 - tx) + F[k + ZW + 1] * tx) * tz;
  };
  const paint = (T) => {
    const img = new ImageData(T, T), o = img.data, g = ZONE_COL.grass, q = ZONE_COL.concrete;
    for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
      const col = at(((i + 0.5) / T) * S, ((j + 0.5) / T) * S) > 0 ? q : g, p = (j * T + i) * 4;
      o[p] = col[0]; o[p + 1] = col[1]; o[p + 2] = col[2]; o[p + 3] = 255;
    }
    return img;
  };
  return { at, paint };
}
