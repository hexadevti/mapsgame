// Sonda: PISTAS PARALELAS EM NÍVEIS DIFERENTES. As duas pistas de uma via dupla (mesma classe, mesma obra,
// mesmo layer, lado a lado) têm de estar na mesma cota em cada seção transversal.
//   node --no-warnings tools/validate/parallel.mjs lat,lng [raio m] [tolerância m]
import './env.mjs';
import { loadModel, mercX, mercY, lngOf, latOf, MZ } from './tile.mjs';
const [lat, lng] = process.argv[2].split(',').map(Number), R = +(process.argv[3] || 600), TOL = +(process.argv[4] || 0.5);
const N14 = 2 ** MZ, fx = mercX(lng) * N14, fy = mercY(lat) * N14;
const side0 = 40075016.686 * Math.cos(lat * Math.PI / 180) / N14, r = R / side0;
const seen = new Set();
let total = 0;
for (let ty = Math.floor(fy - r); ty <= Math.floor(fy + r); ty++) for (let tx = Math.floor(fx - r); tx <= Math.floor(fx + r); tx++) {
  const t = await loadModel(tx, ty);
  if (!t.model) continue;
  const { model, side, ext } = t, k = side / ext;
  const L = model.lines.filter((l) => l.pts && l.pts.length > 1 && !l.st.rail && l.st.rank >= 1);
  const lay = (l) => l.layer || (l.kind === 'bridge' ? 1 : l.kind === 'tunnel' ? -1 : 0);
  const Z = (q) => q[2] + q[4];
  const CELL = 40 / k, grid = new Map();
  L.forEach((l, li) => { for (let i = 0; i < l.pts.length - 1; i++) { const a = l.pts[i], b = l.pts[i + 1];
    for (let cy = Math.floor(Math.min(a[1], b[1]) / CELL); cy <= Math.floor(Math.max(a[1], b[1]) / CELL); cy++) for (let cx = Math.floor(Math.min(a[0], b[0]) / CELL); cx <= Math.floor(Math.max(a[0], b[0]) / CELL); cx++) {
      const key = cx + ',' + cy; (grid.get(key) || grid.set(key, []).get(key)).push(li, i); } } });
  const pairs = new Map();
  L.forEach((A, ai) => {
    const P = A.pts;
    for (let i = 0; i < P.length; i++) {
      const p = P[i], j = Math.min(i, P.length - 2), tx0 = P[j + 1][0] - P[j][0], ty0 = P[j + 1][1] - P[j][1], tl = Math.hypot(tx0, ty0) || 1;
      if (p[0] < 0 || p[1] < 0 || p[0] > ext || p[1] > ext) continue;
      const cx0 = Math.floor(p[0] / CELL), cy0 = Math.floor(p[1] / CELL), best = new Map();
      for (let cy = cy0 - 1; cy <= cy0 + 1; cy++) for (let cx = cx0 - 1; cx <= cx0 + 1; cx++) { const g = grid.get(cx + ',' + cy); if (!g) continue;
        for (let q = 0; q < g.length; q += 2) { const bi = g[q], B = L[bi]; if (bi === ai) continue;
          if (B.key !== A.key || B.kind !== A.kind || lay(B) !== lay(A) || !!B.p.ramp !== !!A.p.ramp) continue;
          const a = B.pts[g[q + 1]], b = B.pts[g[q + 1] + 1], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
          const u = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2; if (u < 0 || u > 1) continue;
          const d = Math.hypot(p[0] - a[0] - dx * u, p[1] - a[1] - dy * u) * k;
          const ow = (l) => (l.p.oneway === 1 || l.p.oneway === -1 ? l.p.oneway : 0);
          if (d < 1.5 || d > 25 || !ow(A) || !ow(B) || A.p.ramp) continue;
          if ((dx * tx0 + dy * ty0) / (Math.sqrt(l2) * tl) * ow(A) * ow(B) > -0.94) continue; // pista dupla = sentidos opostos
          const o = best.get(bi); if (!o || d < o.d) best.set(bi, { d, dz: Z(p) - (Z(a) + (Z(b) - Z(a)) * u), lb: a[2] + (b[2] - a[2]) * u }); } }
      for (const [bi, o] of best) { if (Math.abs(o.dz) < TOL) continue;
        const key = Math.min(ai, bi) + '-' + Math.max(ai, bi), w = pairs.get(key);
        if (!w || Math.abs(o.dz) > Math.abs(w.dz)) pairs.set(key, { ...o, n: (w?.n || 0) + 1, A, B: L[bi], la: p[2], x: p[0], y: p[1] }); else w.n++; }
    }
  });
  for (const w of [...pairs.values()].sort((a, b) => Math.abs(b.dz) - Math.abs(a.dz))) {
    const la = latOf((ty + w.y / ext) / N14), lo = lngOf((tx + w.x / ext) / N14), id = la.toFixed(5) + ',' + lo.toFixed(5);
    if (seen.has(id)) continue; seen.add(id); total++;
    console.log(`${tx}/${ty} ${id} ${w.A.p.class}${w.A.kind ? '/' + w.A.kind : ''} layer=${w.A.layer} ow=${w.A.p.oneway}/${w.B.p.oneway} dz=${w.dz.toFixed(2)} dist=${w.d.toFixed(1)} lift=${w.la.toFixed(2)}/${w.lb.toFixed(2)} pontos=${w.n}`);
  }
}
console.log(`total: ${total} par(es) acima de ${TOL} m`);
process.exit(0);
