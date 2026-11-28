// Altura estimada dos prédios sem dado de altura (camada "Altura estimada").
//
// O tile (esquema OpenMapTiles) traz render_height = altura do OSM, ou andares x 3,66 m, ou 5 m quando não
// há nada. O 5 m é o "não sei": vira um bairro inteiro de caixas iguais. Aqui cada prédio sem dado ganha uma
// altura plausível, deduzida dos prédios COM dado do mesmo tile. Regras (medidas em tiles reais de 16 áreas:
// Nova York, Los Angeles, Chicago, Boston, São Paulo, Rio, Buenos Aires, Berlim, Paris, Amsterdã, Tóquio):
//
//  1. Só se estima onde falta. Um tile "tem falta" quando há muito mais prédios com exatamente 5 m do que com
//     4 m e 6 m (pico do padrão). Sem pico, os 5 m são medidos (São Paulo, Nova York, Los Angeles) e nada muda.
//  2. Vizinho parecido tem altura parecida. A altura típica muda demais de cidade para cidade (casa: 4 m em São
//     Paulo, 9 m no Brooklyn, 16 m em Amsterdã), então a referência é local: mediana das alturas
//     conhecidas, pesada pela distância (~120 m) e pela semelhança de área da planta (fator ~1,8). Mediana, e não
//     média: casa e torre de planta parecida convivem na mesma rua, e a média não seria nenhuma das duas.
//  3. Sem vizinho parecido por perto, vale a relação área -> altura do tile inteiro; sem nenhum dado no tile,
//     vale a regra geral da planta: casa pequena ~5 m, planta maior alguns andares, galpão (planta com mais de
//     45 m de largura, funda demais para ter janela) ~8 m.
//  4. Quem tem etiqueta de altura costuma ser o prédio alto e notável; o sem etiqueta tende a ser o comum. Por
//     isso a evidência dos vizinhos é sempre misturada com a regra geral (peso fixo), puxando para baixo.
//  5. Limite físico: altura <= 7 x a largura da planta (esbeltez) e >= 2,5 m.
//  6. Peça cortada pela borda do tile não é estimada: cada metade veria vizinhos diferentes e o prédio sairia
//     com um degrau. Fica com o padrão, como antes.
//  7. Determinístico: mesma entrada, mesma altura (a variação de +-6 % sai da posição do prédio).

import { polygons } from './tiles.js';

const DEFAULT_H = 5;      // padrão do OpenMapTiles para prédio sem altura nem andares
const SPIKE = 2;          // pico: n(5 m) > SPIKE x média de n(4 m) e n(6 m)
const SIGMA_D = 120;      // m: alcance da vizinhança
const CUT_D = 300;        // m: além disso o vizinho não conta
const SIGMA_A = 0.6;      // em ln(área): plantas com até ~1,8x a área contam como parecidas
const TILE_W = 0.004;     // peso de cada prédio conhecido do tile, perto ou longe (regra 3)
const QUANT = 0.4;       // quantil da votação: um pouco abaixo da mediana (regra 4)
const PRIOR_W = 1.5;      // peso da regra geral, em "vizinhos parecidos colados" (regra 4)
const SLENDER = 7, MIN_H = 2.5, HALL_W = 45;
const CELL = 100;         // m: célula da grade de busca
const ABIN = 0.4;         // largura das faixas de ln(área) da estatística do tile

const hash2 = (x, y) => { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; };

/** Regra geral da planta, sem contexto (regra 3): área em m², largura equivalente em m. */
export function priorHeight(area, width) {
  if (area < 30) return 3;                       // edícula, garagem
  if (width > HALL_W) return 8;                  // galpão, mercado, pavilhão
  return Math.min(14, Math.max(4, 5 + 2.2 * Math.log(area / 80)));
}

/** Medidas da planta: centro, área e largura do retângulo de mesma área e mesmo perímetro. */
function measure(outer, m) {
  let a = 0, per = 0, cx = 0, cy = 0;
  for (let i = 1; i < outer.length; i++) {
    const p = outer[i - 1], q = outer[i];
    a += p[0] * q[1] - q[0] * p[1]; per += Math.hypot(q[0] - p[0], q[1] - p[1]);
    cx += q[0]; cy += q[1];
  }
  const n = outer.length - 1;
  a = Math.abs(a / 2) * m * m; per *= m;
  const s = per / 2, disc = s * s - 4 * a;
  return { x: (cx / n) * m, y: (cy / n) * m, area: a, width: disc > 0 ? (s - Math.sqrt(disc)) / 2 : Math.sqrt(a) };
}

/**
 * Estima a altura dos prédios sem dado de uma camada `building` de um tile vetorial.
 * @param layer   { extent, features } como sai de decodeTile
 * @param m       metros por unidade do tile
 * @param seed    número que identifica o tile (variação determinística)
 * @returns       null se o tile não tem falta de altura; senão est[i] = Float32Array com a altura de cada
 *                polígono da feição i (na ordem de polygons(geom)), 0 = não estimado; só nas feições sem dado
 */
export function estimateHeights(layer, m, seed = 0) {
  if (!layer?.features?.length) return null;
  const E = layer.extent;
  // regra 1: o tile tem pico em 5 m?
  const low = [0, 0, 0], items = [];
  for (let fi = 0; fi < layer.features.length; fi++) {
    const ft = layer.features[fi];
    if (ft.type !== 3 || ft.props.hide_3d) continue;
    const h = Number(ft.props.render_height) || 0, mh = Number(ft.props.render_min_height) || 0;
    if (mh > 0 || h <= 0) continue;
    const polys = polygons(ft.geom);
    if (h === 4 || h === 5 || h === 6) low[h - 4] += polys.length;
    items.push({ fi, h, polys });
  }
  if (low[1] === 0 || low[1] <= SPIKE * Math.max(1, (low[0] + low[2]) / 2)) return null;

  // conhecidos: grade de busca + estatística do tile por faixa de área
  const cols = Math.ceil((E * m) / CELL) + 2, grid = new Map(), bins = new Map();
  const unknown = [];
  for (const it of items) {
    for (let pi = 0; pi < it.polys.length; pi++) {
      const o = it.polys[pi].outer;
      if (o.length < 4) continue;
      const g = measure(o, m);
      if (!(g.area > 1)) continue;
      const la = Math.log(g.area);
      if (it.h === DEFAULT_H) {
        let cut = false; // regra 6
        for (const q of o) if (q[0] <= 0 || q[1] <= 0 || q[0] >= E || q[1] >= E) { cut = true; break; }
        if (!cut) unknown.push({ fi: it.fi, pi, n: it.polys.length, g, la });
        continue;
      }
      const lh = Math.log(it.h);
      const key = (Math.floor(g.y / CELL) + 1) * cols + Math.floor(g.x / CELL) + 1;
      let cell = grid.get(key); if (!cell) grid.set(key, cell = []);
      cell.push(g.x, g.y, la, lh);
      const b = Math.round(la / ABIN);
      const s = bins.get(b); if (s) { s.n++; s.sum += lh; } else bins.set(b, { n: 1, sum: lh });
    }
  }
  const binList = [...bins].map(([b, s]) => [b * ABIN, s.n, s.sum / s.n]);

  // regra 2: mediana ponderada de ln(altura), num histograma (faixas de 10 %): casa e torre de planta parecida
  // convivem na mesma rua, e a média daria uma altura intermediária que não é nem uma nem outra
  const HB = 64, H0 = Math.log(2), HS = 0.1, hist = new Float64Array(HB);
  const add = (lh, w) => { const b = Math.floor((lh - H0) / HS); hist[b < 0 ? 0 : b >= HB ? HB - 1 : b] += w; };
  const est = new Array(layer.features.length);
  const R = Math.ceil(CUT_D / CELL), iD = 1 / (2 * SIGMA_D * SIGMA_D), iA = 1 / (2 * SIGMA_A * SIGMA_A), cut2 = CUT_D * CUT_D;
  for (const u of unknown) {
    const { g, la } = u;
    hist.fill(0);
    add(Math.log(priorHeight(g.area, g.width)), PRIOR_W);
    for (const [ba, n, mean] of binList) add(mean, TILE_W * n * Math.exp(-((ba - la) ** 2) * iA));
    const gx = Math.floor(g.x / CELL) + 1, gy = Math.floor(g.y / CELL) + 1;
    for (let j = gy - R; j <= gy + R; j++) for (let i = gx - R; i <= gx + R; i++) {
      const cell = grid.get(j * cols + i);
      if (!cell) continue;
      for (let k = 0; k < cell.length; k += 4) {
        const dx = cell[k] - g.x, dy = cell[k + 1] - g.y, d2 = dx * dx + dy * dy;
        if (d2 > cut2) continue;
        const da = cell[k + 2] - la;
        add(cell[k + 3], Math.exp(-d2 * iD - da * da * iA));
      }
    }
    let sw = 0; for (let b = 0; b < HB; b++) sw += hist[b];
    let acc = 0, b = 0; const half = sw * QUANT;
    while (b < HB - 1 && acc + hist[b] < half) acc += hist[b++];
    let h = Math.exp(H0 + (b + (hist[b] > 0 ? (half - acc) / hist[b] : 0.5)) * HS);
    h *= 0.94 + 0.12 * (hash2(Math.round(g.x * 2) + seed, Math.round(g.y * 2) ^ seed) / 4294967296); // regra 7
    h = Math.max(MIN_H, Math.min(h, Math.max(4, SLENDER * g.width)));                                    // regra 5
    (est[u.fi] ??= new Float32Array(u.n))[u.pi] = Math.round(h * 2) / 2;
  }
  return est;
}
