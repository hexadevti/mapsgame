// PAVIMENTO: regra única de "nada em cima do asfalto".
//
// Sobre a pista só passa o que é feito para passar por cima dela: viaduto, ponte, fio, passarela, braço de
// semáforo. Todo o resto que nasce no chão — prédio, árvore, arbusto, copa, poste, placa — fica fora dela:
//  - prédio: o contorno é recortado pela pegada do asfalto (sobra o que está fora; pedaço sem uso some);
//  - objeto de ponto (árvore, poste…): vai para o ponto livre mais próximo; sem lugar perto, sai.
//
// A pegada vem de roads.js (buildRoads → pave: os triângulos do piso das pistas, nós e cantos dos cruzamentos,
// sem trilho, túnel, trilha e calçadão) ou, sem as ruas realistas, das vias do mapa na largura em que são
// pintadas (paveFromLines). Tabuleiro alto (mais que DECK_FREE acima do chão) não ocupa o chão embaixo dele.

const DECK_FREE = 12;   // m: tabuleiro mais alto que isso sobre o chão deixa o chão livre (vale do rio, várzea)
const TUNNEL = -4;      // m: piso mais fundo que isso sob o chão é túnel coberto (o chão em cima é livre)
const WALK = 1;         // m: calçada mínima entre a pista e a parede de um prédio recortado

/** pegada das vias do mapa (sem ruas realistas): faixa de largura `w` em cada trecho + disco em cada vértice.
 *  `roads` = roadsList do worker (geometria em unidades do bloco), m = metros por unidade */
export function paveFromLines(roads, m, gh) {
  const out = [];
  const tri = (ax, az, bx, bz, cx, cz) => out.push(ax, az, bx, bz, cx, cz, gh((ax + bx + cx) / 3, (az + bz + cz) / 3));
  for (const r of roads) {
    if (r.rail || r.p.brunnel === 'bridge' || r.p.brunnel === 'tunnel' || r.key === 'track' || r.key === 'pedestrian') continue;
    const hw = r.w / 2;
    for (const g of r.geom) {
      for (let k = 0; k < g.length; k++) {
        const x = g[k][0] * m, z = g[k][1] * m;
        for (let s = 0; s < 8; s++) {   // disco na emenda (cobre a cunha entre dois trechos)
          const a0 = (s / 8) * Math.PI * 2, a1 = ((s + 1) / 8) * Math.PI * 2;
          tri(x, z, x + Math.cos(a0) * hw, z + Math.sin(a0) * hw, x + Math.cos(a1) * hw, z + Math.sin(a1) * hw);
        }
        if (k === g.length - 1) continue;
        const x1 = g[k + 1][0] * m, z1 = g[k + 1][1] * m, l = Math.hypot(x1 - x, z1 - z);
        if (l < 0.01) continue;
        const nx = (-(z1 - z) / l) * hw, nz = ((x1 - x) / l) * hw;
        tri(x + nx, z + nz, x1 + nx, z1 + nz, x1 - nx, z1 - nz);
        tri(x + nx, z + nz, x1 - nx, z1 - nz, x - nx, z - nz);
      }
    }
  }
  return new Float32Array(out);
}

/**
 * Mapa do pavimento de um bloco de S m: tris = [ax, az, bx, bz, cx, cz, y] (m), gh = chão.
 *  dist(x, z)            distância (m) ao asfalto mais perto (0 em cima dele; capada em ~16 m)
 *  free(x, z, clear, R)  o ponto a ≥ clear m do asfalto mais perto de (x, z), a até R m dali; null se não há
 *  cut(rings, top)       contorno (anéis em m) menos a pegada do asfalto abaixo de `top` alargada em WALK (calçada)
 */
export function paveMap(tris, S, gh) {
  const keep = [];
  for (let t = 0; t < tris.length; t += 7) {
    const cl = tris[t + 6] - gh((tris[t] + tris[t + 2] + tris[t + 4]) / 3, (tris[t + 1] + tris[t + 3] + tris[t + 5]) / 3);
    if (cl < TUNNEL || cl > DECK_FREE) continue;
    keep.push(t);
  }
  if (!keep.length) return null;
  // raster de ~0,5 m (no máximo 1024²) + distância (chanfro 3-4) ao asfalto, em células
  const R = Math.min(1024, Math.ceil(S / 0.5)), cs = S / R, inv = 1 / cs;
  const D = new Float32Array(R * R).fill(1e9);
  for (const t of keep) {
    const ax = tris[t] * inv, az = tris[t + 1] * inv, bx = tris[t + 2] * inv, bz = tris[t + 3] * inv, cx = tris[t + 4] * inv, cz = tris[t + 5] * inv;
    const j0 = Math.max(0, Math.floor(Math.min(az, bz, cz))), j1 = Math.min(R - 1, Math.floor(Math.max(az, bz, cz)));
    const i0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), i1 = Math.min(R - 1, Math.floor(Math.max(ax, bx, cx)));
    const ar = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (Math.abs(ar) < 1e-9) continue;
    const sg = ar > 0 ? 1 : -1;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = i + 0.5, pz = j + 0.5;
      const w0 = ((bx - px) * (cz - pz) - (bz - pz) * (cx - px)) * sg, w1 = ((cx - px) * (az - pz) - (cz - pz) * (ax - px)) * sg, w2 = ((ax - px) * (bz - pz) - (az - pz) * (bx - px)) * sg;
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) D[j * R + i] = 0;
    }
  }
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
  const cell = (x, z) => Math.min(R - 1, Math.max(0, Math.floor(z * inv))) * R + Math.min(R - 1, Math.max(0, Math.floor(x * inv)));
  // a célula mede do centro; meia célula a menos dá a distância à borda do asfalto
  const dist = (x, z) => { const v = D[cell(x, z)]; return v === 0 ? 0 : Math.min(16, Math.max(0, (v - 0.5) * cs)); };
  // ponto livre mais perto: anéis de células em volta, o primeiro anel com célula boa (a mais perto dentro dele)
  const free = (x, z, clear, Rmax = 8) => {
    if (dist(x, z) >= clear) return [x, z];
    const ci = Math.floor(x * inv), cj = Math.floor(z * inv), need = clear * inv + 0.5, rn = Math.ceil(Rmax * inv);
    for (let r = 1; r <= rn; r++) {
      let best = null, bd = Infinity;
      for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const i = ci + di, j = cj + dj;
        if (i < 0 || j < 0 || i >= R || j >= R || D[j * R + i] < need) continue;
        const px = (i + 0.5) * cs, pz = (j + 0.5) * cs, d2 = (px - x) ** 2 + (pz - z) ** 2;
        if (d2 < bd) { bd = d2; best = [px, pz]; }
      }
      if (best && bd <= Rmax * Rmax) return best;
    }
    return null;
  };
  // triângulos por célula de 16 m (recorte dos prédios)
  const GC = 16, GN = Math.ceil(S / GC), grid = new Map();
  for (const t of keep) {
    const i0 = Math.max(-1, Math.floor(Math.min(tris[t], tris[t + 2], tris[t + 4]) / GC)), i1 = Math.min(GN, Math.floor(Math.max(tris[t], tris[t + 2], tris[t + 4]) / GC));
    const j0 = Math.max(-1, Math.floor(Math.min(tris[t + 1], tris[t + 3], tris[t + 5]) / GC)), j1 = Math.min(GN, Math.floor(Math.max(tris[t + 1], tris[t + 3], tris[t + 5]) / GC));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = i * 4099 + j; let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(t); }
  }
  const cut = async (rings, top) => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const q of rings[0]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1]; }
    // a área do prédio pisa no asfalto? (teste barato pelo raster antes de recortar)
    let wet = false;
    const st = cs;
    const near = WALK * inv + 0.5;
    for (let z = Math.max(0, z0); z <= Math.min(S - 1e-3, z1) && !wet; z += st) for (let x = Math.max(0, x0); x <= Math.min(S - 1e-3, x1); x += st) {
      if (D[cell(x, z)] < near && inRing(x, z, rings[0])) { wet = true; break; }
    }
    if (!wet) return null;
    const ts = new Set();
    for (let j = Math.floor((z0 - WALK) / GC); j <= Math.floor((z1 + WALK) / GC); j++) for (let i = Math.floor((x0 - WALK) / GC); i <= Math.floor((x1 + WALK) / GC); i++) for (const t of grid.get(i * 4099 + j) || []) {
      if (tris[t + 6] > top || ts.has(t)) continue;   // tabuleiro acima do topo do prédio: passa por cima
      // só o triângulo que chega a menos de WALK do contorno (caixa contra caixa, e depois o teste exato)
      if (Math.max(tris[t], tris[t + 2], tris[t + 4]) < x0 - WALK || Math.min(tris[t], tris[t + 2], tris[t + 4]) > x1 + WALK ||
          Math.max(tris[t + 1], tris[t + 3], tris[t + 5]) < z0 - WALK || Math.min(tris[t + 1], tris[t + 3], tris[t + 5]) > z1 + WALK) continue;
      if (!nearTri(tris, t, rings[0], WALK)) continue;
      ts.add(t);
    }
    if (!ts.size) return null;
    const pc = await clipper();
    if (!pc) return null;
    const ring = (r) => { const o = r.map((q) => [q[0], q[1]]); const a = o[0], b = o[o.length - 1]; if (a[0] !== b[0] || a[1] !== b[1]) o.push([a[0], a[1]]); return o; };
    const road = [...ts].map((t) => [grow(tris, t, WALK)]);
    let res;
    try { res = pc.difference([rings.map(ring)], ...road); } catch (e) { console.warn('[pave] recorte falhou:', e?.message || e); return null; }
    // pedaço sem uso de prédio (fiapo na borda da pista, menos de 6 m² ou mais estreito que ~1,5 m) some
    return res.filter((poly) => {
      const o = poly[0];
      let ar = 0, per = 0;
      for (let k = 1; k < o.length; k++) { ar += o[k - 1][0] * o[k][1] - o[k][0] * o[k - 1][1]; per += Math.hypot(o[k][0] - o[k - 1][0], o[k][1] - o[k - 1][1]); }
      ar = Math.abs(ar / 2);
      return ar >= 6 && (2 * ar) / per >= 0.75;
    });
  };
  return { dist, free, cut, D, R, cs };
}

// triângulo alargado em w: casco convexo dos vértices somados a um octógono de apótema w (todo ponto a menos
// de w do triângulo fica dentro), anel fechado
const OCT = Array.from({ length: 8 }, (_, k) => [Math.cos((k + 0.5) * Math.PI / 4) / Math.cos(Math.PI / 8), Math.sin((k + 0.5) * Math.PI / 4) / Math.cos(Math.PI / 8)]);
function grow(tris, t, w) {
  const pts = [];
  for (let v = 0; v < 3; v++) for (const o of OCT) pts.push([tris[t + v * 2] + o[0] * w, tris[t + v * 2 + 1] + o[1] * w]);
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let k = pts.length - 1; k >= 0; k--) { const p = pts[k]; while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  h.push([h[0][0], h[0][1]]);
  return h;
}

// triângulo e anel a menos de w um do outro? (vértice de um dentro do outro, ou dois lados a menos de w)
function nearTri(tris, t, ring, w) {
  const A = [[tris[t], tris[t + 1]], [tris[t + 2], tris[t + 3]], [tris[t + 4], tris[t + 5]]];
  if (inRing(A[0][0], A[0][1], ring)) return true;
  const ar = (A[1][0] - A[0][0]) * (A[2][1] - A[0][1]) - (A[1][1] - A[0][1]) * (A[2][0] - A[0][0]);
  if (ar !== 0) {
    const [px, pz] = ring[0], sg = Math.sign(ar);
    let ins = true;
    for (let k = 0; k < 3 && ins; k++) { const a = A[k], b = A[(k + 1) % 3]; if (((b[0] - a[0]) * (pz - a[1]) - (b[1] - a[1]) * (px - a[0])) * sg < 0) ins = false; }
    if (ins) return true;
  }
  const w2 = w * w;
  for (let k = 0; k < 3; k++) {
    const a = A[k], b = A[(k + 1) % 3];
    for (let n = 1; n < ring.length; n++) if (segD2(a, b, ring[n - 1], ring[n]) < w2) return true;
  }
  return false;
}
function segD2(a, b, c, d) {
  const cr = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cr(a, b, c), d2 = cr(a, b, d), d3 = cr(c, d, a), d4 = cr(c, d, b);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(ptD2(c, a, b), ptD2(d, a, b), ptD2(a, c, d), ptD2(b, c, d));
}
function ptD2(p, a, b) {
  const vx = b[0] - a[0], vz = b[1] - a[1], L = vx * vx + vz * vz;
  const u = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / L)) : 0;
  return (a[0] + u * vx - p[0]) ** 2 + (a[1] + u * vz - p[1]) ** 2;
}

function inRing(x, y, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// recorte de polígonos (diferença): polygon-clipping, carregado só quando um prédio pisa no asfalto
let clipP = null;
function clipper() {
  clipP ??= import('https://esm.sh/polygon-clipping@0.15.7').then((m) => m.default || m).catch((e) => { console.warn('[pave] sem recorte de polígonos:', e?.message || e); return null; });
  return clipP;
}

/** objetos de ponto em `list` (passo `stride`, x em [0] e z em [2]) fora do asfalto: cada um vai para o ponto
 *  livre mais perto (a ≥ clear m da pista, até R m dali) e o y vira o chão de lá; sem lugar, sai */
export function offPave(pm, list, stride, clear, R, gh) {
  if (!pm || !list?.length) return list;
  const out = [];
  for (let i = 0; i < list.length; i += stride) {
    const p = pm.free(list[i], list[i + 2], clear, R);
    if (!p) continue;
    const k = out.length;
    for (let s = 0; s < stride; s++) out.push(list[i + s]);
    if (p[0] !== list[i] || p[1] !== list[i + 2]) { out[k] = p[0]; out[k + 2] = p[1]; out[k + 1] = gh(p[0], p[1]); }
  }
  return out;
}

