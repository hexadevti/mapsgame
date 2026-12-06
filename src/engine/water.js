// Nível da água, a partir das margens.
//
// Regras do mundo real que o modelo segue:
//  1. Água parada (lago, represa, lagoa, tanque, doca) tem superfície horizontal: um único nível para o corpo
//     inteiro, e a margem é a curva de nível desse valor.
//  2. Água corrente (rio, canal) é plana de uma margem à outra e só desce aos poucos ao longo do curso.
//  3. A água não fica acima da margem mais baixa (transbordaria): o nível é um valor baixo das alturas da margem.
//  4. Mar fica no nível 0.
// Um único modelo cobre 1 e 2: o nível num ponto é a média (com peso suave) do nível "baixo" da margem ao redor,
// num raio R. Água parada = R infinito (um valor só); rio = R maior que a largura (as duas margens entram juntas,
// então a seção fica plana), mas pequeno perto do comprimento (o nível acompanha a descida).
//
// O modelo é feito por tile vetorial (z14), com o relevo bruto do tile, e compartilhado por todos os blocos
// dentro dele: todos os níveis de detalhe veem a mesma água na mesma altura. Margens que são só o corte do
// tile (fora de [0, ext]) não contam.

const FLOW = new Set(['river', 'canal', 'stream']);
const LOW_Q = 0.15;      // quantil "baixo" das alturas da margem (regra 3, robusto a ruído do relevo)
const cache = new Map();

/** feats: feições da camada water do tile, em unidades do tile [0, ext]; mpu = metros por unidade;
 *  getDem() → promessa de dem(u, v) = altura do relevo bruto. Devolve { polys, level(poly, u, v) } ou null se não há água. */
export async function waterModel(key, feats, ext, mpu, getDem) {
  if (cache.has(key)) return cache.get(key);
  if (!feats.some((ft) => ft.type === 3 && ft.props.brunnel !== 'tunnel')) { cache.set(key, null); return null; }
  const dem = await getDem();
  const polys = [];
  for (const ft of feats) {
    if (ft.type !== 3 || ft.props.brunnel === 'tunnel') continue;
    const cls = ft.props.class;
    const rings = ft.geom.filter((r) => r.length >= 4);
    if (!rings.length) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0, per = 0;
    for (const r of rings) {
      for (let k = 0; k < r.length; k++) {
        const q = r[k];
        if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1];
        if (k) { const p = r[k - 1]; area += p[0] * q[1] - q[0] * p[1]; per += Math.hypot(q[0] - p[0], q[1] - p[1]); }
      }
    }
    if (x1 < -ext * 0.05 || y1 < -ext * 0.05 || x0 > ext * 1.05 || y0 > ext * 1.05) continue;
    const poly = { cls, rings, x0, y0, x1, y1, still: !FLOW.has(cls), flat: 0, S: null };
    if (cls === 'ocean') { poly.flat = 0; polys.push(poly); continue; }
    // amostras da margem a cada ~1 pixel do relevo (só margem de verdade, dentro do tile)
    const step = ext / 256, S = [];
    for (const r of rings) {
      for (let k = 1; k < r.length; k++) {
        const p = r[k - 1], q = r[k], len = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.ceil(len / step));
        for (let s = 0; s < n; s++) {
          const u = p[0] + (q[0] - p[0]) * (s / n), v = p[1] + (q[1] - p[1]) * (s / n);
          if (u < 0 || v < 0 || u > ext || v > ext) continue;
          S.push({ u, v, h: dem(u, v), s: 0 });
        }
      }
    }
    if (S.length < 3) {
      // margem toda fora do tile (o tile está dentro de um lago grande): fundo baixo do próprio relevo
      const hs = [];
      for (let v = Math.max(0, y0); v <= Math.min(ext, y1); v += step * 4) for (let u = Math.max(0, x0); u <= Math.min(ext, x1); u += step * 4) {
        if (inside(rings, u, v)) hs.push(dem(u, v));
      }
      if (!hs.length) continue;
      poly.flat = quant(hs, LOW_Q); poly.still = true; polys.push(poly); continue;
    }
    if (poly.still) { poly.flat = quant(S.map((o) => o.h), LOW_Q); polys.push(poly); continue; }
    // rio: largura típica ≈ 2·área/perímetro; raio cobre as duas margens com folga
    const width = (2 * Math.abs(area / 2)) / Math.max(per, 1e-6);
    const R = Math.max(80 / mpu, width * 1.6);
    const grid = new Map(), cell = R;
    const gk = (i, j) => i * 73856093 ^ j * 19349663;
    for (const o of S) { const k = gk(Math.floor(o.u / cell), Math.floor(o.v / cell)); let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(o); }
    const near = (u, v, fn) => {
      const i0 = Math.floor(u / cell), j0 = Math.floor(v / cell);
      for (let j = j0 - 1; j <= j0 + 1; j++) for (let i = i0 - 1; i <= i0 + 1; i++) { const l = grid.get(gk(i, j)); if (l) for (const o of l) fn(o); }
    };
    // nível baixo da margem em volta de cada amostra (as duas margens juntas)
    for (const o of S) {
      const hs = [];
      near(o.u, o.v, (p) => { if ((p.u - o.u) ** 2 + (p.v - o.v) ** 2 <= R * R) hs.push(p.h); });
      o.s = quant(hs, LOW_Q);
    }
    poly.R = R; poly.near = near; poly.S = S; poly.flat = quant(S.map((o) => o.s), 0.5);
    polys.push(poly);
  }
  const model = polys.length ? { polys, level } : null;
  cache.set(key, model);
  if (cache.size > 64) cache.delete(cache.keys().next().value);
  return model;
}

/** Nível da água do polígono no ponto (u, v) do tile. */
function level(poly, u, v) {
  if (!poly.S) return poly.flat;
  const R2 = poly.R * poly.R;
  let sw = 0, sh = 0, best = Infinity, bh = 0;
  poly.near(u, v, (o) => {
    const r2 = (o.u - u) ** 2 + (o.v - v) ** 2;
    if (r2 < best) { best = r2; bh = o.s; }
    if (r2 >= R2) return;
    const w = (1 - r2 / R2) ** 2;
    sw += w; sh += w * o.s;
  });
  return sw > 1e-6 ? sh / sw : best < Infinity ? bh : poly.flat;
}

/** Ponto dentro do polígono (par-ímpar com os furos). */
export function inside(rings, u, v) {
  let c = false;
  for (const r of rings) for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
    if ((r[a][1] > v) !== (r[b][1] > v) && u < r[b][0] + (r[a][0] - r[b][0]) * (v - r[b][1]) / (r[a][1] - r[b][1])) c = !c;
  }
  return c;
}

/** Distância do ponto à borda do polígono (unidades do tile). */
export function edgeDist(rings, u, v) {
  let best = Infinity;
  for (const r of rings) for (let k = 1; k < r.length; k++) {
    const p = r[k - 1], q = r[k], dx = q[0] - p[0], dy = q[1] - p[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((u - p[0]) * dx + (v - p[1]) * dy) / l2)) : 0;
    const d = Math.hypot(u - p[0] - dx * t, v - p[1] - dy * t);
    if (d < best) best = d;
  }
  return best;
}

function quant(a, q) {
  if (!a.length) return 0;
  const s = Float64Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
}
