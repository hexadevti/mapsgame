// Arquitetura procedural: monta UM prédio a partir da planta real (OSM/Overture) e de um estilo (archi-defs.js).
// Roda no worker dos blocos, no lugar da extrusão simples, quando a camada "Arquitetura procedural" está ligada.
//
//   prédio = planta × pilha vertical × gramática da fachada × telhado × extras        (ver archi-defs.js)
//
// O que é geometria e o que é shader:
//   - janelas, portas, molduras e linhas de laje NÃO são triângulos: cada parede leva por vértice a grade
//     aWin = [vão, andar, semente, tipo] e o retângulo aArc = [largura, base, topo, código]; o shader
//     (layers/atmosphere.js) pinta o vidro de dia e acende à noite. Mais janelas = mesmos triângulos.
//   - relevo é geometria fechada e barata: varandas, bay windows, frisos, cornijas, platibanda, chaminés, caixas.
//   - telhados "de planos" (duas/quatro águas, shed, arco, dente de serra...) são células: a planta é recortada por
//     semiplanos no eixo dominante dela e cada pedaço sobe no seu plano; a parede sobe até o telhado onde o
//     contorno corta a célula (a empena aparece sozinha). Serve para qualquer planta quase retangular, em L, em T.
//   - telhados "de anel" (mansarda, torre escalonada, platibanda grossa) recuam o contorno; se o recuo não dá um
//     polígono válido, o prédio cai para a laje simples. Nenhuma planta fica sem telhado.
//
// Tudo sai de hash da posição no mundo (igual em todos os níveis de detalhe: o estilo não muda quando o bloco troca).
// Os laços ficam em funções de topo (V8 não otimiza função gigante) e nada aqui guarda closure entre prédios.

import { polygons } from './tiles.js';
import { STYLES, BASE, archRegion, archiDefaults } from './archi-defs.js';
import { lotsSetup, lotBuilding, lotRun } from './lots.js';
export { lotsFilter } from './lots.js';

const LINC = new Map();
export function lin(hex) {
  let v = LINC.get(hex);
  if (!v) {
    const n = parseInt(hex.slice(1), 16), f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    LINC.set(hex, (v = [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)]));
  }
  return v;
}
function hash2(x, y) { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; }
export function rnd(h, k) { let v = Math.imul(h ^ Math.imul(k + 1, 0x9e3779b1), 0x85ebca6b); v ^= v >>> 15; v = Math.imul(v, 0xc2b2ae35); v ^= v >>> 13; return (v >>> 0) / 4294967296; }
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const pick = (arr, r) => arr[Math.min(arr.length - 1, Math.floor(r * arr.length))];
function tint(c, sat, light) {
  const l = 0.3 * c[0] + 0.55 * c[1] + 0.15 * c[2];
  return [clamp((l + (c[0] - l) * sat) * light, 0, 1), clamp((l + (c[1] - l) * sat) * light, 0, 1), clamp((l + (c[2] - l) * sat) * light, 0, 1)];
}
export const mul = (c, k) => [Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)];

// ------------------------------------------------------------------ geometria 2D (anéis abertos [x, z] em metres)
function cleanRing(r, m) {
  const o = [];
  const n = r.length - (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? 1 : 0);
  for (let i = 0; i < n; i++) {
    const x = r[i][0] * m, z = r[i][1] * m;
    if (o.length && Math.hypot(x - o[o.length - 1][0], z - o[o.length - 1][1]) < 0.08) continue;
    o.push([x, z]);
  }
  while (o.length > 2 && Math.hypot(o[0][0] - o[o.length - 1][0], o[0][1] - o[o.length - 1][1]) < 0.08) o.pop();
  // vértice no meio de uma parede reta sai: a parede vira uma aresta só e a grade de janelas fecha nela inteira
  for (let i = 0; o.length > 3 && i < o.length;) {
    const p = o[(i + o.length - 1) % o.length], c = o[i], q = o[(i + 1) % o.length];
    const ax = c[0] - p[0], az = c[1] - p[1], bx = q[0] - c[0], bz = q[1] - c[1];
    const cr = ax * bz - az * bx, la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (Math.abs(cr) < 0.02 * la * lb && ax * bx + az * bz > 0) o.splice(i, 1); else i++;
  }
  return o;
}
function area2(r) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a; }
export function inRing(x, z, r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const xi = r[i][0], zi = r[i][1], xj = r[j][0], zj = r[j][1]; if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c; }
  return c;
}
function edgeDist(r, x, z) {
  let d = Infinity;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const ax = r[j][0], az = r[j][1], dx = r[i][0] - ax, dz = r[i][1] - az, t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    const e = Math.hypot(x - ax - dx * t, z - az - dz * t); if (e < d) d = e;
  }
  return d;
}
// desloca o contorno d metros para fora (d < 0: para dentro), canto em esquadria limitada
function offsetRing(r, d) {
  const n = r.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = r[(i + n - 1) % n], c = r[i], q = r[(i + 1) % n];
    const ax = c[0] - p[0], az = c[1] - p[1], bx = q[0] - c[0], bz = q[1] - c[1];
    const la = Math.hypot(ax, az) || 1, lb = Math.hypot(bx, bz) || 1;
    const n0x = az / la, n0z = -ax / la, n1x = bz / lb, n1z = -bx / lb;
    let mx = n0x + n1x, mz = n0z + n1z; const ml = Math.hypot(mx, mz);
    if (ml < 1e-6) { mx = n0x; mz = n0z; } else { mx /= ml; mz /= ml; }
    const k = d / Math.max(0.34, mx * n0x + mz * n0z);
    out[i] = [c[0] + mx * k, c[1] + mz * k];
  }
  return out;
}
function segX(a, b, c, d) {
  const d1x = b[0] - a[0], d1z = b[1] - a[1], d2x = d[0] - c[0], d2z = d[1] - c[1], den = d1x * d2z - d1z * d2x;
  if (Math.abs(den) < 1e-12) return false;
  const t = ((c[0] - a[0]) * d2z - (c[1] - a[1]) * d2x) / den, u = ((c[0] - a[0]) * d1z - (c[1] - a[1]) * d1x) / den;
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
}
// recuo para dentro com prova: mesmo sentido em cada aresta, sem laço, área que sobra; senão null
function inset(r, d, minArea) {
  const n = r.length;
  if (n > 72) return null;
  const o = offsetRing(r, -d);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if ((o[j][0] - o[i][0]) * (r[j][0] - r[i][0]) + (o[j][1] - o[i][1]) * (r[j][1] - r[i][1]) <= 1e-4) return null;
  }
  if (area2(o) / 2 < minArea) return null;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) { if (i === 0 && j === n - 1) continue; if (segX(o[i], o[(i + 1) % n], o[j], o[(j + 1) % n])) return null; }
  return o;
}
// caixa orientada pelo eixo dominante das paredes (direções módulo 90°, pesadas pelo comprimento); u = lado maior
function obb(r) {
  let s = 0, c = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const dx = r[i][0] - r[j][0], dz = r[i][1] - r[j][1], l = Math.hypot(dx, dz), a = Math.atan2(dz, dx) * 4; c += l * Math.cos(a); s += l * Math.sin(a); }
  const th = Math.atan2(s, c) / 4;
  let ux = Math.cos(th), uz = Math.sin(th), u0 = Infinity, u1 = -Infinity, w0 = Infinity, w1 = -Infinity;
  for (const p of r) { const u = p[0] * ux + p[1] * uz, w = -p[0] * uz + p[1] * ux; if (u < u0) u0 = u; if (u > u1) u1 = u; if (w < w0) w0 = w; if (w > w1) w1 = w; }
  let cu = (u0 + u1) / 2, cw = (w0 + w1) / 2, hu = (u1 - u0) / 2, hw = (w1 - w0) / 2;
  const ox = cu * ux - cw * uz, oz = cu * uz + cw * ux;
  if (hw > hu) { const t = ux; ux = -uz; uz = t; const h = hu; hu = hw; hw = h; }
  return { ux, uz, px: -uz, pz: ux, ox, oz, hu: Math.max(hu, 0.01), hw: Math.max(hw, 0.01), rect: 1 };
}
// plano (ou semiplano) dado no referencial da caixa: valor = al·u + be·w + ga  →  [a, b, c, flag] em x, z
function pl(F, al, be, ga, flag) {
  const a = al * F.ux + be * F.px, b = al * F.uz + be * F.pz;
  return [a, b, ga - a * F.ox - b * F.oz, flag || 0];
}
// recorte de polígono [x, z, etiqueta da aresta que sai do vértice] pelo semiplano a·x + b·z + c >= 0
function clipHP(P, a, b, c, tag) {
  const n = P.length, out = [];
  for (let i = 0; i < n; i++) {
    const C = P[i], N = P[(i + 1) % n], dc = a * C[0] + b * C[1] + c, dn = a * N[0] + b * N[1] + c;
    if (dc >= 0) {
      out.push(C);
      if (dn < 0) { const t = dc / (dc - dn); out.push([C[0] + (N[0] - C[0]) * t, C[1] + (N[1] - C[1]) * t, tag]); }
    } else if (dn >= 0) { const t = dc / (dc - dn); out.push([C[0] + (N[0] - C[0]) * t, C[1] + (N[1] - C[1]) * t, C[2]]); }
  }
  return out;
}

// ------------------------------------------------------------------ emissão (G = { bm, win, arc } do pedaço)
const W0 = { seed: 0, kind: 0, a0: 0, a1: 0, a2: 0, a3: 0 };
// código de aArc.w: parte inteira = bits (1 linha de laje, 2 montante, 4 moldura, 8 porta), fração = tom
function wspec(seed, kind, wf, lo, hi, flags, tone) { return { seed, kind, a0: clamp(wf, 0, 0.97), a1: lo, a2: hi, a3: flags + clamp(tone, 0.01, 0.98) }; }
function V(G, x, y, z, nx, ny, nz, c) { G.win.push(0, 0, 0, 0); G.arc.push(0, 0, 0, 0); return G.bm.v(x, y, z, nx, ny, nz, c); }
export function Q(G, ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, ny, nz, c) {
  const i = V(G, ax, ay, az, nx, ny, nz, c); V(G, bx, by, bz, nx, ny, nz, c); V(G, cx, cy, cz, nx, ny, nz, c); V(G, dx, dy, dz, nx, ny, nz, c);
  G.bm.tri(i, i + 1, i + 2, nx, ny, nz); G.bm.tri(i, i + 2, i + 3, nx, ny, nz);
}
// parede vertical com grade de janelas
function WQ(G, x0, z0, x1, z1, ya, yb, nx, nz, c, u0, u1, va, vb, W) {
  const bm = G.bm, w = G.win, a = G.arc, s = W.seed, k = W.kind, a0 = W.a0, a1 = W.a1, a2 = W.a2, a3 = W.a3;
  w.push(u0, va, s, k, u1, va, s, k, u1, vb, s, k, u0, vb, s, k);
  a.push(a0, a1, a2, a3, a0, a1, a2, a3, a0, a1, a2, a3, a0, a1, a2, a3);
  const i = bm.v(x0, ya, z0, nx, 0, nz, c); bm.v(x1, ya, z1, nx, 0, nz, c); bm.v(x1, yb, z1, nx, 0, nz, c); bm.v(x0, yb, z0, nx, 0, nz, c);
  bm.tri(i, i + 1, i + 2, nx, 0, nz); bm.tri(i, i + 2, i + 3, nx, 0, nz);
}
// caixa orientada: centro, eixo (ux, uz), meio comprimento a, meia profundidade b
export function BOX(G, cx, cz, ux, uz, a, b, y0, y1, cs, ct, back, bottom) {
  const px = -uz, pz = ux;
  const x0 = cx - ux * a - px * b, z0 = cz - uz * a - pz * b, x1 = cx + ux * a - px * b, z1 = cz + uz * a - pz * b;
  const x2 = cx + ux * a + px * b, z2 = cz + uz * a + pz * b, x3 = cx - ux * a + px * b, z3 = cz - uz * a + pz * b;
  Q(G, x3, y0, z3, x2, y0, z2, x2, y1, z2, x3, y1, z3, px, 0, pz, cs);
  Q(G, x2, y0, z2, x1, y0, z1, x1, y1, z1, x2, y1, z2, ux, 0, uz, cs);
  Q(G, x0, y0, z0, x3, y0, z3, x3, y1, z3, x0, y1, z0, -ux, 0, -uz, cs);
  if (back) Q(G, x1, y0, z1, x0, y0, z0, x0, y1, z0, x1, y1, z1, -px, 0, -pz, cs);
  Q(G, x0, y1, z0, x1, y1, z1, x2, y1, z2, x3, y1, z3, 0, 1, 0, ct);
  if (bottom) Q(G, x0, y0, z0, x1, y0, z1, x2, y0, z2, x3, y0, z3, 0, -1, 0, cs);
}
function CAP(G, E, rings, y, ny, c) {
  const flat = [], holes = [];
  for (let ri = 0; ri < rings.length; ri++) { if (ri > 0) holes.push(flat.length / 2); for (const p of rings[ri]) flat.push(p[0], p[1]); }
  const tr = E(flat, holes.length ? holes : null);
  if (!tr.length) return;
  const i0 = G.bm.p.length / 3;
  for (let k = 0; k < flat.length; k += 2) V(G, flat[k], y, flat[k + 1], 0, ny, 0, c);
  for (let k = 0; k < tr.length; k += 3) G.bm.tri(i0 + tr[k], i0 + tr[k + 1], i0 + tr[k + 2], 0, ny, 0);
}
// faixa saliente em volta do contorno (friso, cornija): face de fora, tampa e fundo
function ringBand(G, ring, flags, ya, yb, out, c) {
  const o = offsetRing(ring, out), n = ring.length, cd = mul(c, 0.8);
  for (let k = 0; k < n; k++) {
    if (flags && flags[k] & 9) continue;
    const j = (k + 1) % n, p = ring[k], q = ring[j], P = o[k], R = o[j];
    const dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const nx = dz / len, nz = -dx / len;
    Q(G, P[0], ya, P[1], R[0], ya, R[1], R[0], yb, R[1], P[0], yb, P[1], nx, 0, nz, c);
    Q(G, p[0], yb, p[1], q[0], yb, q[1], R[0], yb, R[1], P[0], yb, P[1], 0, 1, 0, c);
    Q(G, p[0], ya, p[1], q[0], ya, q[1], R[0], ya, R[1], P[0], ya, P[1], 0, -1, 0, cd);
  }
}

// ------------------------------------------------------------------ telhado de células
// célula = { pl: plano da água, hp: semiplanos que a limitam (flag 1 = face vertical de vidro no corte) }
function planeCells(pls) {
  return pls.map((p, i) => ({ pl: p, hp: pls.filter((_, j) => j !== i).map((q) => [q[0] - p[0], q[1] - p[1], q[2] - p[2], 0]) }));
}
function roofAt(cells, x, z) {
  for (const c of cells) {
    let ok = true;
    for (const h of c.hp) if (h[0] * x + h[1] * z + h[2] < -1e-6) { ok = false; break; }
    if (ok) return Math.max(0, c.pl[0] * x + c.pl[1] * z + c.pl[2]);
  }
  return 0;
}
function roofCells(G, E, ring, cells, yE, lift, cRoof, cWall, cGlass, surf, wall, fascia, cov) {
  const bm = G.bm;
  for (const cell of cells) {
    let P = ring.map((p) => [p[0], p[1], -1]);
    for (let j = 0; j < cell.hp.length && P.length >= 3; j++) { const h = cell.hp[j]; P = clipHP(P, h[0], h[1], h[2], j); }
    if (P.length < 3) continue;
    const a = cell.pl[0], b = cell.pl[1], c = cell.pl[2];
    if (surf) {
      const flat = [];
      for (const p of P) flat.push(p[0], p[1]);
      const tr = E(flat), nl = Math.hypot(a, 1, b), nx = -a / nl, ny = 1 / nl, nz = -b / nl, i0 = bm.p.length / 3;
      for (const p of P) V(G, p[0], yE + lift + a * p[0] + b * p[1] + c, p[1], nx, ny, nz, cRoof);
      for (let k = 0; k < tr.length; k += 3) bm.tri(i0 + tr[k], i0 + tr[k + 1], i0 + tr[k + 2], nx, ny, nz);
    }
    for (let i = 0; i < P.length; i++) {
      const A = P[i], B = P[(i + 1) % P.length], dx = B[0] - A[0], dz = B[1] - A[1], len = Math.hypot(dx, dz);
      if (len < 1e-3) continue;
      const hA = a * A[0] + b * A[1] + c, hB = a * B[0] + b * B[1] + c;
      if (A[2] < 0) {
        const ex = dz / len, ez = -dx / len;
        if (wall && (hA > 0.02 || hB > 0.02)) for (const [s0, s1] of uncovered(ring, cov, A[0], A[1], B[0], B[1])) {
          const x0 = A[0] + dx * s0, z0 = A[1] + dz * s0, x1 = A[0] + dx * s1, z1 = A[1] + dz * s1, h0 = Math.max(0, hA + (hB - hA) * s0), h1 = Math.max(0, hA + (hB - hA) * s1);
          Q(G, x0, yE, z0, x1, yE, z1, x1, yE + h1, z1, x0, yE + h0, z0, ex, 0, ez, cWall);
        }
        if (fascia) Q(G, A[0], yE + lift + hA - 0.2, A[1], B[0], yE + lift + hB - 0.2, B[1], B[0], yE + lift + hB, B[1], A[0], yE + lift + hA, A[1], ex, 0, ez, fascia);
      } else if (surf && cell.hp[A[2]][3] && (hA > 0.05 || hB > 0.05)) {
        const h = cell.hp[A[2]], l = Math.hypot(h[0], h[1]) || 1;
        Q(G, A[0], yE, A[1], B[0], yE, B[1], B[0], yE + Math.max(0, hB), B[1], A[0], yE + Math.max(0, hA), A[1], -h[0] / l, 0, -h[1] / l, cGlass);
      }
    }
  }
}
const CELL_ROOF = { gable: 1, hip: 1, shed: 1, saltbox: 1, gambrel: 1, barrel: 1, sawtooth: 1, multigable: 1, monitor: 1 };
const EAVE_ROOF = { gable: 1, hip: 1, shed: 1, saltbox: 1, gambrel: 1 };
// altura natural do telhado (antes dos limites) para o vão 2·hw
function roofRise(rk, F, t) {
  const hw = F.hw;
  switch (rk) {
    case 'gable': case 'hip': case 'shed': return t * hw;
    case 'saltbox': return t * hw * 0.667;
    case 'gambrel': return t * hw * 0.94;
    case 'barrel': return Math.min(0.6 * hw, t * hw * 1.2);
    case 'sawtooth': return 2.2;
    case 'multigable': return t * hw / Math.ceil(hw / 13);
    case 'monitor': return t * hw + 1.2;
    default: return 0;
  }
}
function roofPlan(rk, F, t, rH, flip) {
  const hu = F.hu, hw = F.hw, sg = flip ? -1 : 1;
  const capped = (pls, nat) => planeCells(nat > rH + 0.05 ? [...pls, [0, 0, rH, 0]] : pls);
  switch (rk) {
    case 'gable': return capped([pl(F, 0, t, t * hw), pl(F, 0, -t, t * hw)], t * hw);
    case 'hip': return capped([pl(F, 0, t, t * hw), pl(F, 0, -t, t * hw), pl(F, t, 0, t * hu), pl(F, -t, 0, t * hu)], t * hw);
    case 'shed': { const ts = rH / (2 * hw); return [{ pl: pl(F, 0, sg * ts, rH / 2), hp: [] }]; }
    case 'saltbox': return capped([pl(F, 0, sg * t, t * hw), pl(F, 0, -sg * t * 0.5, t * hw * 0.5)], t * hw * 0.667);
    case 'gambrel': { const t1 = 2.2 * t, t2 = 0.45 * t, k = (t1 - t2) * 0.28 * hw; return capped([pl(F, 0, t1, t1 * hw), pl(F, 0, -t1, t1 * hw), pl(F, 0, t2, t2 * hw + k), pl(F, 0, -t2, t2 * hw + k)], t * hw * 0.94); }
    case 'barrel': {
      const N = 6, R = (hw * hw + rH * rH) / (2 * rH), pls = [], hh = (w) => Math.sqrt(Math.max(0, R * R - w * w)) - (R - rH);
      for (let k = 0; k < N; k++) { const wa = -hw + (2 * hw * k) / N, wb = -hw + (2 * hw * (k + 1)) / N, be = (hh(wb) - hh(wa)) / (wb - wa); pls.push(pl(F, 0, be, hh(wa) - be * wa)); }
      return planeCells(pls);
    }
    case 'multigable': {
      const nS = Math.ceil(hw / 13), sw = (2 * hw) / nS, tm = rH / (sw / 2), cells = [];
      for (let k = 0; k < nS; k++) {
        const wa = -hw + k * sw, wm = wa + sw / 2, wb = wa + sw;
        cells.push({ pl: pl(F, 0, tm, -tm * wa), hp: [pl(F, 0, 1, -wa), pl(F, 0, -1, wm)] }, { pl: pl(F, 0, -tm, tm * wb), hp: [pl(F, 0, 1, -wm), pl(F, 0, -1, wb)] });
      }
      return cells;
    }
    case 'sawtooth': {
      const nT = Math.max(1, Math.round((2 * hu) / 7)), s = (2 * hu) / nT, cells = [];
      for (let k = 0; k < nT; k++) { const ua = sg * (-hu + k * s), ub = sg * (-hu + (k + 1) * s); cells.push({ pl: pl(F, (sg * rH) / s, 0, (-sg * rH * ua) / s), hp: [pl(F, sg, 0, -sg * ua), pl(F, -sg, 0, sg * ub, 1)] }); }
      return cells;
    }
    case 'monitor': {
      const up = 1.2, tg = Math.max(0.02, (rH - up) / hw), wm = 0.25 * hw;
      return [
        { pl: pl(F, 0, tg, tg * hw), hp: [pl(F, 0, -1, -wm)] }, { pl: pl(F, 0, -tg, tg * hw), hp: [pl(F, 0, 1, -wm)] },
        { pl: pl(F, 0, tg, tg * hw + up), hp: [pl(F, 0, 1, wm, 1), pl(F, 0, -1, 0)] }, { pl: pl(F, 0, -tg, tg * hw + up), hp: [pl(F, 0, 1, 0), pl(F, 0, -1, wm, 1)] },
      ];
    }
    default: return null;
  }
}

// ------------------------------------------------------------------ preparo por bloco
const LU_USE = { residential: 'res', suburb: 'res', neighbourhood: 'res', quarter: 'res', commercial: 'com', retail: 'com', industrial: 'ind', railway: 'ind', garages: 'ind',
  school: 'inst', university: 'inst', college: 'inst', kindergarten: 'inst', hospital: 'inst', library: 'inst', military: 'inst' };
const BALC0 = { p: 0, mode: 'bay', every: 2, depth: 1.2, wf: 0.85, rail: 'solid', sides: 'front', floors: 'all' };
const SHOPC = ['#c8553a', '#3f6fb0', '#2f6f4f', '#e6b84a', '#3a3d42', '#8a3f5a', '#e6e2d8', '#d9782f', '#5a4a8a', '#2c2c2e'];

export function archiSetup({ P, earcut, blds, m, E, gh, full, z, x, y, roads, landuse, lot, lotCfg }) {
  const n = 2 ** z, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI, lng = ((x + 0.5) / n) * 360 - 180;
  P = { ...archiDefaults(), ...P };
  const A = { P, E: earcut, m, gh, full, EU: E, wx: x, wy: y, wk: 2 ** (24 - z), region: P.region !== 'auto' ? P.region : archRegion(lat, lng),
    styles: new Map(), cand: new Map(), lu: [], bgrid: null, bcell: 24 / m, rgrid: null, blds };
  for (const ft of landuse || []) {
    const use = LU_USE[ft.props.class];
    if (!use || ft.type !== 3) continue;
    for (const pg of polygons(ft.geom)) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of pg.outer) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
      A.lu.push({ x0, x1, y0, y1, o: pg.outer, use, a: (x1 - x0) * (y1 - y0) });
    }
  }
  A.lu.sort((a, b) => a.a - b.a); // o uso mais específico (polígono menor) ganha
  {
    // vizinhos (parede de divisa, fachada compartilhada): grade simples, em todo nível de detalhe
    const bg = (A.bgrid = new Map()), bc = A.bcell;
    for (let i = 0; i < blds.length; i++) {
      const o = blds[i].poly.outer; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of o) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
      blds[i].bb = [x0, y0, x1, y1]; blds[i]._ix = i;
      if ((x1 - x0) * (y1 - y0) > bc * bc * 900) continue;
      for (let j = Math.floor(y0 / bc); j <= Math.floor(y1 / bc); j++) for (let k = Math.floor(x0 / bc); k <= Math.floor(x1 / bc); k++) { const key = k * 4096 + j; let l = bg.get(key); if (!l) bg.set(key, (l = [])); l.push(i); }
    }
  }
  if (full) {
    // ruas (fachada da frente): grade simples
    const rg = (A.rgrid = new Map());
    for (const r of roads || []) {
      if (r.rail || !r.geom || r.p?.brunnel === 'tunnel' || r.p?.brunnel === 'bridge') continue;
      const hw = (r.w || 6) / 2;
      for (const g of r.geom) for (let k = 0; k < g.length - 1; k++) {
        const sg = [g[k][0] * m, g[k][1] * m, g[k + 1][0] * m, g[k + 1][1] * m, hw];
        const i0 = Math.floor(Math.min(sg[0], sg[2]) / RC), i1 = Math.floor(Math.max(sg[0], sg[2]) / RC), j0 = Math.floor(Math.min(sg[1], sg[3]) / RC), j1 = Math.floor(Math.max(sg[1], sg[3]) / RC);
        if ((i1 - i0 + 1) * (j1 - j0 + 1) > 200) continue;
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const key = i * 4096 + j; let l = rg.get(key); if (!l) rg.set(key, (l = [])); l.push(sg); }
      }
    }
    if (lot && P.lots) lotsSetup(A, lot, lotCfg || {});
  }
  return A;
}
const RC = 40;
export function roadDist(A, x, z) {
  const i0 = Math.floor(x / RC), j0 = Math.floor(z / RC); let d = 99;
  for (let j = j0 - 1; j <= j0 + 1; j++) for (let i = i0 - 1; i <= i0 + 1; i++) {
    const l = A.rgrid.get(i * 4096 + j);
    if (!l) continue;
    for (const s of l) {
      const dx = s[2] - s[0], dz = s[3] - s[1], t = clamp(((x - s[0]) * dx + (z - s[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      const e = Math.hypot(x - s[0] - dx * t, z - s[1] - dz * t) - s[4]; if (e < d) d = e;
    }
  }
  return d;
}
export function isInsideOther(A, b, x, z) {
  const xu = x / A.m, yu = z / A.m, l = A.bgrid.get(Math.floor(xu / A.bcell) * 4096 + Math.floor(yu / A.bcell));
  if (!l) return false;
  for (const i of l) {
    const o = A.blds[i];
    if (o === b || o.poly === b.poly) continue;
    const bb = o.bb;
    if (xu < bb[0] || xu > bb[2] || yu < bb[1] || yu > bb[3]) continue;
    if (inRing(xu, yu, o.poly.outer)) return true;
  }
  return false;
}
// ---- fachada compartilhada: dois contornos do OSM com uma parede na mesma linha e virada para o mesmo lado (pódio e
// torre alinhados, peças de um mesmo prédio, contornos que se sobrepõem) dão duas paredes coplanares de cor e janela
// diferentes — o z-buffer alterna entre elas a cada movimento da câmera. Regra: a linha é de um prédio só, o
// dominante (topo mais alto; empate, o primeiro da lista), e só se ele cobre a faixa de altura inteira do outro; no
// trecho coberto o outro não desenha parede (nem friso). Anel em metros, orientado com o lado de fora à direita.
const COV_D = 0.3, COV_PAR = 0.05;
function bldRing(A, o) {
  if (o._rm) return o._rm;
  const r = cleanRing(o.poly.outer, A.m);
  if (r.length >= 3 && area2(r) < 0) r.reverse();
  let g = 0; for (const p of r) g += A.gh(p[0], p[1]);
  g /= Math.max(1, r.length);
  o._top = g + o.h; o._bot = o.mh > 0 ? g + o.mh : -Infinity;
  return (o._rm = r);
}
function dominates(o, b) {
  const d = o._top - b._top;
  return (d > 0.05 || (d >= -0.05 && o._ix < b._ix)) && o._bot <= b._bot + 0.05 && o._top >= b._top - 0.05;
}
// trechos [t0, t1] de cada aresta do anel (em metros) cobertos pela parede de um prédio dominante; null se nenhum
function coverSpans(A, b, ring) {
  if (!A.bgrid) return null;
  bldRing(A, b);
  const n = ring.length, bc = A.bcell, m = A.m, seen = new Set();
  let out = null;
  for (let k = 0; k < n; k++) {
    const p = ring[k], q = ring[(k + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
    if (len < 0.3) continue;
    const ux = dx / len, uz = dz / len;
    seen.clear();
    let sp = null;
    const c0 = Math.floor(Math.min(p[0], q[0]) / m / bc), c1 = Math.floor(Math.max(p[0], q[0]) / m / bc);
    const r0 = Math.floor(Math.min(p[1], q[1]) / m / bc), r1 = Math.floor(Math.max(p[1], q[1]) / m / bc);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > 400) continue;
    for (let j = r0; j <= r1; j++) for (let i = c0; i <= c1; i++) {
      const l = A.bgrid.get(i * 4096 + j);
      if (l) for (const oi of l) {
        if (seen.has(oi)) continue;
        seen.add(oi);
        const o = A.blds[oi];
        if (o === b || o.poly === b.poly) continue;
        const bb = o.bb, pad = COV_D / m;
        if (Math.max(p[0], q[0]) / m < bb[0] - pad || Math.min(p[0], q[0]) / m > bb[2] + pad || Math.max(p[1], q[1]) / m < bb[1] - pad || Math.min(p[1], q[1]) / m > bb[3] + pad) continue;
        const ro = bldRing(A, o);
        if (ro.length < 3 || !dominates(o, b)) continue;
        for (let e = 0; e < ro.length; e++) {
          const a = ro[e], c = ro[(e + 1) % ro.length], ex = c[0] - a[0], ez = c[1] - a[1], el = Math.hypot(ex, ez);
          if (el < 0.3 || (ex * ux + ez * uz) / el < 1 - COV_PAR * COV_PAR / 2) continue; // paralela e no mesmo sentido (mesmo lado de fora)
          const da = (a[0] - p[0]) * uz - (a[1] - p[1]) * ux, dc = (c[0] - p[0]) * uz - (c[1] - p[1]) * ux;
          if (Math.abs(da) > COV_D || Math.abs(dc) > COV_D) continue;
          const ta = ((a[0] - p[0]) * ux + (a[1] - p[1]) * uz) / len, tc = ((c[0] - p[0]) * ux + (c[1] - p[1]) * uz) / len;
          const s0 = Math.max(0, Math.min(ta, tc)), s1 = Math.min(1, Math.max(ta, tc));
          if ((s1 - s0) * len > 0.05) (sp || (sp = [])).push([s0, s1]);
        }
      }
    }
    if (!sp) continue;
    sp.sort((u, v) => u[0] - v[0]);
    const mg = [sp[0]];
    for (let i = 1; i < sp.length; i++) { const t = mg[mg.length - 1]; if (sp[i][0] <= t[1] + 0.02 / len) t[1] = Math.max(t[1], sp[i][1]); else mg.push(sp[i]); }
    for (const s of mg) { if (s[0] * len < 0.4) s[0] = 0; if ((1 - s[1]) * len < 0.4) s[1] = 1; } // sobra de menos de 40 cm vai junto
    (out || (out = new Array(n).fill(null)))[k] = mg;
  }
  return out;
}
// partes visíveis [s0, s1] (0..1) do segmento a→b que corre sobre uma aresta do anel (empena, parede de mansarda)
const ALL = [[0, 1]];
function uncovered(ring, cov, ax, az, bx, bz) {
  if (!cov) return ALL;
  const n = ring.length, mx = (ax + bx) / 2, mz = (az + bz) / 2;
  for (let k = 0; k < n; k++) {
    const sp = cov[k];
    if (!sp) continue;
    const p = ring[k], q = ring[(k + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], l2 = dx * dx + dz * dz;
    if (l2 < 1e-6 || Math.abs((mx - p[0]) * dz - (mz - p[1]) * dx) / Math.sqrt(l2) > 0.05) continue;
    const ta = ((ax - p[0]) * dx + (az - p[1]) * dz) / l2, tb = ((bx - p[0]) * dx + (bz - p[1]) * dz) / l2;
    if (Math.abs(tb - ta) < 1e-9) return ALL;
    const out = []; let s = 0;
    // spans no t da aresta → no parâmetro do segmento (pode correr ao contrário)
    const S = sp.map((v) => { const u0 = (v[0] - ta) / (tb - ta), u1 = (v[1] - ta) / (tb - ta); return [Math.max(0, Math.min(u0, u1)), Math.min(1, Math.max(u0, u1))]; }).filter((v) => v[1] > v[0]).sort((u, v) => u[0] - v[0]);
    for (const v of S) { if (v[0] > s + 1e-4) out.push([s, v[0]]); s = Math.max(s, v[1]); }
    if (s < 1 - 1e-4) out.push([s, 1]);
    return out;
  }
  return ALL;
}
// prédio inteiro escondido dentro de outro (contorno repetido, peça contida e mais baixa): sai da lista. Usado no
// worker para os dois caminhos (caixa simples e archi); blds em unidades do bloco, m metros por unidade
export function dropHidden(blds, m, gh) {
  const n = blds.length;
  if (n < 2) return blds;
  const bc = 24 / m, grid = new Map(), info = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = blds[i].poly.outer; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, g = 0;
    for (const q of o) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; g += gh(q[0] * m, q[1] * m); }
    g /= o.length;
    info[i] = { x0, x1, y0, y1, top: g + blds[i].h, bot: blds[i].mh > 0 ? g + blds[i].mh : -Infinity, dead: false };
    if ((x1 - x0) * (y1 - y0) > bc * bc * 900) continue;
    for (let j = Math.floor(y0 / bc); j <= Math.floor(y1 / bc); j++) for (let k = Math.floor(x0 / bc); k <= Math.floor(x1 / bc); k++) { const key = k * 4096 + j; let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(i); }
  }
  const tol = 0.3 / m;
  for (let i = 0; i < n; i++) {
    const a = info[i], ring = blds[i].poly.outer, cx = blds[i].cx, cy = blds[i].cy;
    const l = grid.get(Math.floor(cx / bc) * 4096 + Math.floor(cy / bc));
    if (!l) continue;
    for (const oi of l) {
      const o = info[oi];
      if (oi === i || o.dead || blds[oi].poly === blds[i].poly) continue;
      if (a.x0 < o.x0 - tol || a.x1 > o.x1 + tol || a.y0 < o.y0 - tol || a.y1 > o.y1 + tol) continue;
      if (a.top > o.top + 0.05 || a.bot < o.bot - 0.05) continue;
      let inside = true;
      for (const q of ring) { // vértice puxado 30 cm para o centro: o que cai na linha do outro conta como dentro
        const dx = cx - q[0], dy = cy - q[1], d = Math.hypot(dx, dy) || 1, s = Math.min(1, tol / d);
        if (!inRing(q[0] + dx * s, q[1] + dy * s, blds[oi].poly.outer)) { inside = false; break; }
      }
      if (inside) { a.dead = true; break; }
    }
  }
  return blds.filter((_, i) => !info[i].dead);
}
// bits por aresta: 1 divisa (encosta em outro prédio), 2 dá para a rua, 4 é a frente (porta), 8 tem trecho coberto
// por um vizinho dominante (não é rua nem frente; sem friso)
function edgeFlags(A, b, ring, cov) {
  const n = ring.length, fl = new Uint8Array(n);
  let best = -1, bs = 0, lon = -1, ll = 0;
  for (let k = 0; k < n; k++) {
    const p = ring[k], q = ring[(k + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
    if (cov && cov[k]) { fl[k] = 8; continue; }
    if (len < 0.3) continue;
    const nx = dz / len, nz = -dx / len, mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2;
    if (isInsideOther(A, b, mx + nx * 0.6, mz + nz * 0.6)) { fl[k] = 1; continue; }
    if (len > ll) { ll = len; lon = k; }
    if (len < 2) continue;
    const d0 = roadDist(A, mx, mz);
    if (d0 < 32 && roadDist(A, mx + nx * 2, mz + nz * 2) < d0 - 0.8) { fl[k] = 2; const s = len / (8 + d0); if (s > bs) { bs = s; best = k; } }
  }
  if (best < 0) best = lon;
  if (best >= 0) fl[best] |= 6;
  return fl;
}
function useAt(A, cx, cy) {
  for (const l of A.lu) if (cx >= l.x0 && cx <= l.x1 && cy >= l.y0 && cy <= l.y1 && inRing(cx, cy, l.o)) return l.use;
  return null;
}
function styleOf(A, id) {
  let S = A.styles.get(id);
  if (S) return S;
  S = { ...BASE, ...(STYLES[id] || STYLES.intl_house), id };
  S.win = S.win.slice();
  if (S.balc) S.balc = { ...BALC0, ...S.balc };
  const ov = A.P.ov && A.P.ov[id];
  if (ov) for (const k in ov) {
    const v = +ov[k];
    if (!isFinite(v)) continue;
    const [a, b] = k.split('.');
    if (b === undefined) S[a] = v; else if (a === 'win') S.win[+b] = v; else if (a === 'balc') { S.balc = S.balc || { ...BALC0 }; S.balc[b] = v; }
  }
  A.styles.set(id, S);
  return S;
}
function candidates(region, cls, use) {
  for (let pass = 0; pass < 4; pass++) {
    const list = []; let tot = 0;
    for (const id in STYLES) {
      const s = STYLES[id];
      if (!s.cls.includes(cls) || (pass < 2 && !s.use.includes(use))) continue;
      const w = pass & 1 ? 1 : s.w[region] ?? s.w._ ?? 0;
      if (w > 0) { list.push([id, w]); tot += w; }
    }
    if (tot > 0) return { list, tot };
  }
  return { list: [['intl_house', 1]], tot: 1 };
}
function pickStyle(A, cls, use, r) {
  if (A.P.style !== 'auto' && STYLES[A.P.style]) return styleOf(A, A.P.style);
  const key = cls + '|' + use; let C = A.cand.get(key);
  if (!C) A.cand.set(key, (C = candidates(A.region, cls, use)));
  let t = r * C.tot;
  for (const e of C.list) { t -= e[1]; if (t <= 0) return styleOf(A, e[0]); }
  return styleOf(A, C.list[C.list.length - 1][0]);
}
function pickRoof(w, r) {
  let tot = 0; for (const k in w) tot += w[k];
  let t = r * tot; for (const k in w) { t -= w[k]; if (t <= 0) return k; }
  return 'flat';
}

// ------------------------------------------------------------------ fachada
function vOf(B, y) { return y <= B.yG ? (B.gH > 0 ? (y - B.g0) / B.gH : 0) : 1 + (y - B.yG) / B.fh; }
// trecho de parede (uma unidade, uma cor): pilha vertical recortada a [y0, y1] + relevo
function wallRun(A, B, G, xa, za, xb, zb, L, nx, nz, fl, unit, y0, y1, main, ends) {
  const S = B.S, party = fl & 1, nb = party || L < 1.6 || B.plain ? 0 : Math.max(1, Math.round(L / B.bay));
  const cw = party ? B.cParty : B.unitCols ? B.unitCols[unit] : B.cWall, Wt = nb && S.win[0] > 0.02 ? B.Wt : W0;
  const bm = G.bm;
  bm.part('bld:wall', 1);
  if (main && y0 < B.g0 - 1e-3) WQ(G, xa, za, xb, zb, y0, Math.min(B.g0, y1), nx, nz, B.cBase, 0, 0, 0, 0, W0);
  // térreo
  let ya = Math.max(y0, B.g0), yb = Math.min(y1, B.yG);
  const street = fl & 2, shop = B.shop && street && nb > 0;
  if (B.gH > 0 && yb > ya + 0.01) {
    const Wg = !nb ? W0 : shop ? B.Wshop : B.Wg, cg = shop ? B.cShop : cw;
    const va = vOf(B, ya), vb = vOf(B, yb), yp = main && A.full && B.plinth > 0.05 && yb - ya > B.plinth + 1.2 ? ya + B.plinth : ya;
    const piece = (f0, f1, W) => {
      const x0 = xa + (xb - xa) * f0, z0 = za + (zb - za) * f0, x1 = xa + (xb - xa) * f1, z1 = za + (zb - za) * f1, u0 = f0 * nb, u1 = f1 * nb;
      if (yp > ya) { const vp = vOf(B, yp); WQ(G, x0, z0, x1, z1, ya, yp, nx, nz, W.a3 >= 8 ? cg : B.cBase, u0, u1, va, vp, W); WQ(G, x0, z0, x1, z1, yp, yb, nx, nz, cg, u0, u1, vp, vb, W); } else WQ(G, x0, z0, x1, z1, ya, yb, nx, nz, cg, u0, u1, va, vb, W);
    };
    let dBay = -1, gBay = -1, raise = 0, rampBay = false;
    if (main && (fl & 4) && nb && !shop) {
      const side = ((unit + B.flip) & 1) === 0;
      if (B.door) dBay = B.nU > 1 || nb < 3 ? (side ? 0 : nb - 1) : nb >> 1;
      if (B.garage && nb >= 2) gBay = dBay === 0 ? nb - 1 : 0;
    }
    // lote da frente: decide a soleira (degraus) e se o vão da garagem leva carro, e de que jeito (nível ou rampa)
    if (main && (fl & 4) && nb && B.lot && !party) {
      const gc = nb >= 2 && !shop && (B.garage || B.lot.L.ramp > 0) ? (dBay === 0 ? nb - 1 : 0) : -1;
      const r = lotRun(A, B, G, xa, za, xb, zb, L, nx, nz, unit, nb, dBay, gc, shop, ends ?? 3);
      raise = r.raise; gBay = r.gBay; rampBay = r.ramp;
      bm.part('bld:wall', 1);
    }
    if (dBay < 0 && gBay < 0 && !(main && B.docks && street && nb >= 2)) piece(0, 1, Wg);
    else {
      const bw = L / nb, gH = B.gH;
      const Wd = wspec(B.wseed + unit * 0.137, 0, clamp(1.0 / bw, 0.2, 0.8), raise > 0.02 ? raise / gH - 0.01 : -0.06, Math.min(0.95, (raise + 2.15) / gH), 8, 0.2);
      const Wr = B.docks ? wspec(B.wseed, 0, clamp(3.6 / bw, 0.3, 0.86), -0.06, Math.min(0.9, 4.2 / gH), 8, 0.78) : wspec(B.wseed, 0, clamp(2.5 / bw, 0.3, 0.9), -0.06, Math.min(0.92, 2.25 / gH), 8, 0.86);
      for (let i = 0; i < nb; i++) piece(i / nb, (i + 1) / nb, i === dBay ? Wd : i === gBay ? (rampBay ? W0 : Wr) : B.docks && street && i % 3 === 1 ? Wr : Wg);
    }
  }
  // andares-tipo
  ya = Math.max(y0, B.yG); yb = Math.min(y1, B.yF);
  if (yb > ya + 0.01) WQ(G, xa, za, xb, zb, ya, yb, nx, nz, cw, 0, nb, vOf(B, ya), vOf(B, yb), Wt);
  // coroamento (platibanda): cego
  ya = Math.max(y0, B.yF);
  if (y1 > ya + 0.01) WQ(G, xa, za, xb, zb, ya, y1, nx, nz, cw, 0, 0, 0, 0, W0);
  if (!A.full || !main || party || !nb) return;
  const ex = (xb - xa) / L, ez = (zb - za) / L;
  // loja: testeira colorida acima da vitrine
  if (shop && B.gH > 3) {
    bm.part('bld:detail', 1);
    BOX(G, (xa + xb) / 2 + nx * 0.18, (za + zb) / 2 + nz * 0.18, ex, ez, L / 2 - 0.12, 0.18, B.yG - 0.75, B.yG - 0.12, lin(pick(SHOPC, rnd(B.seed, 40 + unit * 7 + (fl & 4)))), B.cTrim, false, true);
  }
  // bay window (corpo saliente de três faces, térreo e às vezes o 1º andar)
  if (B.bayWin && (fl & 4) && nb >= 2 && !shop && rnd(B.seed, 60 + unit) < B.bayWin) {
    bm.part('bld:detail', 1);
    const side = ((unit + B.flip) & 1) === 0, bw = L / nb, w = Math.min(2.6, bw * 0.92), dep = 0.75, ch = Math.min(0.55, w / 4);
    const fc = (side ? nb - 0.5 : 0.5) / nb, cx = xa + (xb - xa) * fc, cz = za + (zb - za) * fc;
    const yt = B.nF >= 1 && rnd(B.seed, 61 + unit) < 0.6 ? Math.min(B.yF, B.yG + B.fh) : B.yG;
    const p0x = cx - ex * w / 2, p0z = cz - ez * w / 2, p3x = cx + ex * w / 2, p3z = cz + ez * w / 2;
    const p1x = p0x + ex * ch + nx * dep, p1z = p0z + ez * ch + nz * dep, p2x = p3x - ex * ch + nx * dep, p2z = p3z - ez * ch + nz * dep;
    const sl = Math.hypot(ch, dep), s1x = (-ex * dep + nx * ch) / sl, s1z = (-ez * dep + nz * ch) / sl, s2x = (ex * dep + nx * ch) / sl, s2z = (ez * dep + nz * ch) / sl;
    const Wb = B.Wbay, Ws = B.Wbs;
    for (const [qa, qb] of [[B.g0, B.yG], [B.yG, yt]]) {
      if (qb <= qa + 0.01) continue;
      const va = vOf(B, qa), vb = vOf(B, qb);
      WQ(G, p0x, p0z, p1x, p1z, qa, qb, s1x, s1z, B.cTrim, 0, 1, va, vb, Ws);
      WQ(G, p1x, p1z, p2x, p2z, qa, qb, nx, nz, B.cTrim, 0, 1, va, vb, Wb);
      WQ(G, p2x, p2z, p3x, p3z, qa, qb, s2x, s2z, B.cTrim, 0, 1, va, vb, Ws);
    }
    Q(G, p0x, yt, p0z, p1x, yt, p1z, p2x, yt, p2z, p3x, yt, p3z, 0, 1, 0, B.cRoof);
  }
  // varandas
  const bc = B.balc;
  if (bc && ((fl & 2) || bc.all) && B.nF >= 1 && B.nBalc < 160) {
    bm.part('bld:balcony', 1);
    const bw = L / nb, dep = bc.depth, hR = bc.rail === 'solid' ? 1.08 : 1.0;
    for (let j = bc.from; j < B.nF; j++) {
      if (bc.haus && j !== 1 && j !== B.nF - 1) continue;
      const ys = B.yG + j * B.fh;
      if (ys < y0 || ys + hR > y1) continue;
      if (bc.cont || B.nBalc > 110) {
        BOX(G, (xa + xb) / 2 + nx * dep / 2, (za + zb) / 2 + nz * dep / 2, ex, ez, L / 2 - 0.25, dep / 2, ys - 0.14, ys + hR, bc.col, bc.top, false, true);
        B.nBalc++;
      } else for (let i = 0; i < nb; i++) {
        if ((i + bc.phase + (bc.stag ? j : 0)) % bc.every) continue;
        const f = (i + 0.5) / nb;
        BOX(G, xa + (xb - xa) * f + nx * dep / 2, za + (zb - za) * f + nz * dep / 2, ex, ez, (bw * bc.wf) / 2, dep / 2, ys - 0.14, ys + hR, bc.col, bc.top, false, true);
        B.nBalc++;
      }
    }
  }
}
// paredes de um anel entre y0 e y1; a parede comprida é fatiada nas unidades geminadas (no eixo da caixa)
// cov: trechos cobertos por fachada vizinha dominante (coverSpans) — ali não há parede
function walls(A, B, G, ring, flags, y0, y1, main, cov) {
  const n = ring.length;
  for (let k = 0; k < n; k++) {
    const p = ring[k], q = ring[(k + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const fl = flags ? flags[k] : 0, sp = cov && cov[k];
    if (!sp) { wallEdge(A, B, G, p[0], p[1], q[0], q[1], fl, y0, y1, main, 3); continue; }
    let a = 0;
    for (const s of sp) {
      if ((s[0] - a) * len > 0.05) wallEdge(A, B, G, p[0] + dx * a, p[1] + dz * a, p[0] + dx * s[0], p[1] + dz * s[0], fl, y0, y1, main, a === 0 ? 1 : 0);
      a = Math.max(a, s[1]);
    }
    if ((1 - a) * len > 0.05) wallEdge(A, B, G, p[0] + dx * a, p[1] + dz * a, q[0], q[1], fl, y0, y1, main, a === 0 ? 3 : 2);
  }
}
// um trecho reto de parede; ends: bit 1 começa num canto do prédio, bit 2 termina num canto
function wallEdge(A, B, G, px, pz, qx, qz, fl, y0, y1, main, ends) {
  const F = B.F, uW = B.uW, dx = qx - px, dz = qz - pz, len = Math.hypot(dx, dz);
  const nx = dz / len, nz = -dx / len;
  if (!(uW > 0)) { wallRun(A, B, G, px, pz, qx, qz, len, nx, nz, fl, 0, y0, y1, main, ends); return; }
  const ia = ((px - F.ox) * F.ux + (pz - F.oz) * F.uz + F.hu) / uW, ib = ((qx - F.ox) * F.ux + (qz - F.oz) * F.uz + F.hu) / uW;
  let t0 = 0;
  const d = ib - ia, st = d > 0 ? 1 : -1;
  if (Math.abs(d) > 1e-6) for (let j = d > 0 ? Math.ceil(ia + 1e-6) : Math.floor(ia - 1e-6); d > 0 ? j < ib - 1e-6 : j > ib + 1e-6; j += st) {
    const t = (j - ia) / d;
    if ((t - t0) * len < 0.5 || (1 - t) * len < 0.5) continue;
    wallRun(A, B, G, px + dx * t0, pz + dz * t0, px + dx * t, pz + dz * t, (t - t0) * len, nx, nz, fl, clamp(Math.floor(ia + d * (t0 + t) / 2), 0, B.nU - 1), y0, y1, main, t0 === 0 ? ends & 1 : 0);
    t0 = t;
  }
  wallRun(A, B, G, px + dx * t0, pz + dz * t0, qx, qz, (1 - t0) * len, nx, nz, fl, clamp(Math.floor(ia + d * (t0 + 1) / 2), 0, B.nU - 1), y0, y1, main, (t0 === 0 ? ends & 1 : 0) | (ends & 2));
}

// ------------------------------------------------------------------ telhados de anel e extras
function flatRoof(A, B, G, ring, holes, top, ph) {
  const E = A.E, yR = top - ph;
  G.bm.part('bld:roof', 1);
  if (!A.full || ph < 0.08) { CAP(G, E, [ring, ...holes], A.full ? yR : top, 1, B.cRoof); return A.full ? yR : top; }
  const inner = holes.length ? null : inset(ring, 0.28, 6), n = ring.length, r2 = inner || ring;
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n, p = ring[k], q = ring[j], P = r2[k], R = r2[j], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const nx = dz / len, nz = -dx / len;
    if (inner) Q(G, p[0], top, p[1], q[0], top, q[1], R[0], top, R[1], P[0], top, P[1], 0, 1, 0, B.cTrim);
    Q(G, P[0], yR, P[1], R[0], yR, R[1], R[0], top, R[1], P[0], top, P[1], -nx, 0, -nz, B.cParty);
  }
  CAP(G, E, [r2, ...holes], yR, 1, B.cRoof);
  return yR;
}
function mansardRoof(A, B, G, ring, holes, yE, top) {
  const rH = top - yE, d = rH / 2.9, inner = inset(ring, d, 8);
  if (!inner) return false;
  for (const h of holes) for (const p of h) if (!inRing(p[0], p[1], inner) || edgeDist(inner, p[0], p[1]) < 0.4) return false;
  const n = ring.length, nl = Math.hypot(rH, d), W = B.Wm, v0 = B.nF + 1;
  G.bm.part('bld:roof', 1);
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n, p = ring[k], q = ring[j], P = inner[k], R = inner[j], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const nx = (dz / len) * rH / nl, nz = (-dx / len) * rH / nl, ny = d / nl, nb = len < 2 || !A.full ? 0 : Math.max(1, Math.round(len / B.bay)), Wk = nb ? W : W0, bm = G.bm;
    G.win.push(0, v0, Wk.seed, Wk.kind, nb, v0, Wk.seed, Wk.kind, nb, v0 + 1, Wk.seed, Wk.kind, 0, v0 + 1, Wk.seed, Wk.kind);
    for (let i = 0; i < 4; i++) G.arc.push(Wk.a0, Wk.a1, Wk.a2, Wk.a3);
    const i0 = bm.v(p[0], yE, p[1], nx, ny, nz, B.cRoof); bm.v(q[0], yE, q[1], nx, ny, nz, B.cRoof); bm.v(R[0], top, R[1], nx, ny, nz, B.cRoof); bm.v(P[0], top, P[1], nx, ny, nz, B.cRoof);
    bm.tri(i0, i0 + 1, i0 + 2, nx, ny, nz); bm.tri(i0, i0 + 2, i0 + 3, nx, ny, nz);
  }
  CAP(G, A.E, [inner, ...holes], top, 1, mul(B.cRoof, 1.12));
  return true;
}
function spot(F, ring, holes, fu, fw, mar) {
  const x = F.ox + F.ux * fu * F.hu + F.px * fw * F.hw, z = F.oz + F.uz * fu * F.hu + F.pz * fw * F.hw;
  if (!inRing(x, z, ring) || edgeDist(ring, x, z) < mar) return null;
  for (const h of holes) if (inRing(x, z, h) || edgeDist(h, x, z) < mar) return null;
  return [x, z];
}
function extras(A, B, G, ring, holes, yR, cells, yE) {
  const S = B.S, F = B.F, k = A.P.extras, sd = B.seed, flat = !cells;
  if (k <= 0) return;
  G.bm.part('bld:detail', 1);
  const yAt = (p) => (flat ? yR : yE + roofAt(cells, p[0], p[1]));
  const TRY = [[0, 0], [0.35, 0], [-0.35, 0], [0, 0.3], [0, -0.3], [0.5, 0.3], [-0.5, -0.3]];
  let mach = null;
  if (flat && B.area > 110 && rnd(sd, 70) < S.machine * k) {
    const a = clamp(F.hu * 0.3, 1.4, 5), b = clamp(F.hw * 0.36, 1.2, 4), o = Math.floor(rnd(sd, 71) * TRY.length);
    for (let i = 0; i < TRY.length && !mach; i++) mach = spot(F, ring, holes, TRY[(i + o) % TRY.length][0], TRY[(i + o) % TRY.length][1], Math.max(a, b) * 0.9 + 0.4);
    if (mach) {
      BOX(G, mach[0], mach[1], F.ux, F.uz, a, b, yR, yR + 2.7, B.cParty, B.cRoof, true, false);
      if (rnd(sd, 72) < S.tank * k) BOX(G, mach[0], mach[1], F.ux, F.uz, a * 0.6, b * 0.65, yR + 2.7, yR + 4.3, lin(S.tankC), mul(lin(S.tankC), 0.85), true, false);
    }
  }
  if (!mach && rnd(sd, 73) < S.tank * k) {
    const p = spot(F, ring, holes, (rnd(sd, 74) - 0.5) * 1.1, (rnd(sd, 75) - 0.5) * 1.1, 1.1);
    if (p) { const y = yAt(p) - (flat ? 0 : 0.15), c = lin(S.tankC); BOX(G, p[0], p[1], F.ux, F.uz, 0.62, 0.62, y, y + (flat ? 1.5 : 1.0), c, mul(c, 0.8), true, false); }
  }
  if (flat && rnd(sd, 76) < S.ac * k) {
    const n = B.cls === 'hall' ? 3 + Math.floor(rnd(sd, 77) * 5) : 1 + Math.floor(rnd(sd, 77) * 3), c = lin('#c9ccce');
    for (let i = 0; i < n; i++) { const p = spot(F, ring, holes, (rnd(sd, 80 + i * 2) - 0.5) * 1.6, (rnd(sd, 81 + i * 2) - 0.5) * 1.6, 1.4); if (p) BOX(G, p[0], p[1], F.ux, F.uz, 0.8, 0.55, yR, yR + 0.95, c, mul(c, 0.8), true, false); }
  }
  if (rnd(sd, 78) < S.stack * k) {
    const p = spot(F, ring, holes, rnd(sd, 79) < 0.5 ? 0.7 : -0.7, (rnd(sd, 90) - 0.5) * 0.8, 1.2);
    if (p) { const c = lin('#8c5340'), y = yAt(p) - 0.3; BOX(G, p[0], p[1], F.ux, F.uz, 0.75, 0.75, y, y + clamp(B.H * 0.7, 6, 14), c, mul(c, 0.5), true, false); }
  }
  if (!flat && rnd(sd, 91) < S.vent * k) {
    const c = B.cRoof, cd = mul(c, 0.8);
    for (const fu of [-0.5, 0, 0.5]) { const p = spot(F, ring, holes, fu, B.ridgeW, 0.8); if (p) { const y = yAt(p) - 0.1; BOX(G, p[0], p[1], F.ux, F.uz, 1.1, 0.4, y, y + 0.7, cd, c, true, false); } }
  }
  if (S.chimney > 0) {
    const c = lin(pick(['#8c5340', '#7a4234', '#9a5b45', '#6b655d'], rnd(sd, 92))), ct = mul(c, 0.45);
    const put = (fu, fw) => { const p = spot(F, ring, holes, fu, fw, 0.5); if (p) { const y = yAt(p); BOX(G, p[0], p[1], F.px, F.pz, 0.45, 0.3, y - 0.3, y + (flat ? 1.6 : 1.25), c, ct, true, false); } };
    if (B.nU > 1) { for (let i = 0; i < B.nU; i += 1) if (rnd(sd, 100 + i) < S.chimney * k) put(clamp(-1 + (2 * (i + (((i + B.flip) & 1) ? 0.93 : 0.07))) / B.nU, -0.96, 0.96), 0.12); }
    else if (rnd(sd, 93) < S.chimney * k) { put(rnd(sd, 94) < 0.5 ? 0.6 : -0.6, 0.15); if (rnd(sd, 95) < 0.3) put(rnd(sd, 94) < 0.5 ? -0.5 : 0.5, -0.2); }
  }
}

// ------------------------------------------------------------------ o prédio
export function archiBuilding(A, b, G) {
  const m = A.m, P = A.P, E = A.E, gh = A.gh, bm = G.bm;
  const outer = cleanRing(b.poly.outer, m);
  if (outer.length < 3) return;
  if (area2(outer) < 0) outer.reverse(); // fora = lado direito de cada aresta
  const holes = [];
  for (const h of b.poly.holes) { const r = cleanRing(h, m); if (r.length < 3) continue; if (area2(r) > 0) r.reverse(); holes.push(r); }
  let gmin = Infinity, gsum = 0;
  for (const p of outer) { const g = gh(p[0], p[1]); if (g < gmin) gmin = g; gsum += g; }
  const g0a = gsum / outer.length, floating = b.mh > 0;
  let top = g0a + b.h;
  const base = floating ? g0a + b.mh : gmin - 1.2;
  if (top - base < 1) return;
  const area = area2(outer) / 2;
  let per = 0;
  for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) per += Math.hypot(outer[i][0] - outer[j][0], outer[i][1] - outer[j][1]);
  const eqW = (4 * area) / Math.max(per, 1e-3), F = obb(outer);
  F.rect = area / (4 * F.hu * F.hw);
  const seed = hash2(Math.round((A.wx + b.cx / A.EU) * A.wk) + P.seed * 7919, Math.round((A.wy + b.cy / A.EU) * A.wk));
  const h0 = b.h;
  // porte e uso
  const cls = area < 30 && h0 < 4.6 ? 'shed' : area >= 500 && h0 <= 16 && eqW >= 16 ? 'hall' : h0 >= 36 ? 'tower' : h0 >= 14 ? 'mid' : h0 >= 8.5 || area > 450 ? 'low' : 'house';
  let use = useAt(A, b.cx, b.cy);
  const ru = rnd(seed, 1);
  if (cls === 'hall') { if (use === 'res' || !use) use = ru < (use ? 0.3 : 0.6) ? 'ind' : 'com'; }
  else if (!use) use = cls === 'tower' ? (ru < 0.6 ? 'res' : 'com') : cls === 'mid' ? (ru < 0.75 ? 'res' : 'com') : ru < 0.9 ? 'res' : 'com';
  else if (use === 'ind' && (cls === 'tower' || (cls === 'house' && ru < 0.5))) use = cls === 'tower' ? 'com' : 'res';
  else if (use === 'com' && cls === 'house' && ru < 0.35) use = 'res';
  const S = pickStyle(A, cls, use, rnd(seed, 2));
  const fhS = S.fh * P.fhMul;
  if (!floating && P.floorsAdd) top = Math.max(g0a + 2.6, top + P.floorsAdd * fhS);
  const H = top - g0a, thin = H < 2.3 || eqW < 2.2 || H > eqW * 7, plain = thin || floating;
  // cores
  const lv = 1 + (rnd(seed, 3) - 0.5) * 0.16 * P.vari, light = P.light * lv;
  let cWall = tint(lin(pick(S.wall, rnd(seed, 4))), P.sat, light);
  if (typeof b.colour === 'string' && /^#[0-9a-f]{6}$/i.test(b.colour) && P.osmMix > 0) { const c = lin(b.colour.toLowerCase()), k = P.osmMix; cWall = cWall.map((v, i) => v * (1 - k) + c[i] * k); }
  const cTrim = tint(lin(pick(S.trim, rnd(seed, 5))), P.sat, P.light), cRoof = tint(lin(pick(S.roofC, rnd(seed, 6))), P.sat, P.light * (1 + (rnd(seed, 7) - 0.5) * 0.12 * P.vari));
  // telhado: tipo e altura
  const t = Math.tan((clamp(S.pitch * P.pitchMul, 3, 70) * Math.PI) / 180);
  let rk = plain ? 'flat' : P.roof !== 'auto' ? P.roof : pickRoof(S.roof, rnd(seed, 8)), rH = 0;
  if (CELL_ROOF[rk] && (holes.length || F.rect < 0.58 || F.hw < 1.2)) rk = 'flat';
  if (CELL_ROOF[rk]) { rH = Math.min(roofRise(rk, F, t), 0.45 * H, H - 2.3, cls === 'hall' ? 7 : 8.5); if (rH < 0.35 || (rk === 'monitor' && rH < 1.8)) rk = 'flat'; }
  if (rk === 'mansard') { rH = Math.min(Math.max(2.6, fhS), 0.34 * H); if (H < 6 || !(outer.length <= 72)) rk = 'flat'; }
  if (rk === 'flat') rH = 0;
  const par = rk === 'flat' && !plain ? Math.min(S.parapet * P.parapetMul, H * 0.2) : 0;
  const yE = top - rH;
  // pilha vertical
  const g0 = floating ? base : g0a, Hw = yE - par - g0;
  let gH = plain ? 0 : Math.min(S.gh * P.ghMul, Hw), nF, fh;
  if (!plain && Hw - gH < 2.2) { gH = Hw; nF = 0; fh = fhS; } else { nF = Math.max(1, Math.round((Hw - gH) / fhS)); fh = (Hw - gH) / nF; }
  const yG = g0 + gH, yF = yG + nF * fh;
  // unidades geminadas
  const uN = P.units && S.unitW > 0 && !plain ? Math.max(1, Math.round((2 * F.hu) / S.unitW)) : 1;
  const wseed = (seed % 1000) / 1000, fr = P.frames ? 1 : 0, glass = S.glass + P.glass;
  const fT = (S.slab * fr) + (S.split * fr) * 2 + (S.frame * fr) * 4;
  const wA = S.win[0] * P.winW, wLo = S.win[1], wHi = Math.min(0.97, wLo + (S.win[2] - wLo) * P.winH);
  const gw = S.gwin || S.win, gLo = gw[1], gHi = Math.min(0.97, gLo + (gw[2] - gLo) * (S.gwin ? 1 : P.winH));
  const bcS = S.balc, hasBalc = !!bcS && A.full && !plain && rnd(seed, 9) < bcS.p * P.balcP;
  const B = {
    S, F, seed, wseed, cls, area, H, plain, g0, gH, yG, fh, nF, yF, bay: S.bay * P.bayMul, plinth: S.plinth * Math.min(1, P.relief),
    uW: uN > 1 ? (2 * F.hu) / uN : 0, nU: uN, flip: seed >>> 9 & 1, unitCols: null,
    cWall, cParty: mul(cWall, 0.9), cBase: plain ? mul(cWall, 0.5) : mul(cWall, 0.62), cTrim, cRoof, cShop: mul(cTrim, 0.92),
    Wt: wspec(wseed, S.lit, wA, wLo, wHi, fT, glass), Wg: wspec(wseed, S.lit, (S.gwin ? gw[0] : gw[0] * P.winW), gLo, gHi, fT & 6, glass),
    Wshop: wspec(wseed, 2, 0.9, 0.06, Math.min(0.84, 1 - 0.9 / Math.max(gH, 1.2)), 4 * fr, glass + 0.12),
    Wbay: wspec(wseed, S.lit, 0.74, wLo, wHi, 6 * fr, glass), Wbs: wspec(wseed, S.lit, 0.5, wLo, wHi, 4 * fr, glass), Wm: wspec(wseed, S.lit, 0.3, 0.22, 0.74, 4 * fr, glass),
    shop: !plain && gH >= 2.6 && rnd(seed, 10) < S.shop * P.shops, door: !plain && S.door > 0, garage: !plain && rnd(seed, 11) < S.garage, docks: S.garage >= 1 && (cls === 'hall' || use === 'ind'),
    bayWin: plain ? 0 : S.bayWin * P.bayWin, balc: null, nBalc: 0, ridgeW: 0,
  };
  B.ring = outer; B.bref = b;
  B.lot = A.lot && A.full && !plain && !floating ? lotBuilding(A, B, S, cls, use) : null;
  if (uN > 1 && S.unitCol) { B.unitCols = []; for (let i = 0; i < uN; i++) B.unitCols.push(tint(lin(pick(S.wall, rnd(seed, 200 + i))), P.sat, P.light * (1 + (rnd(seed, 300 + i) - 0.5) * 0.16 * P.vari))); }
  if (hasBalc) {
    const mode = P.balcMode !== 'auto' ? P.balcMode : bcS.mode, rc = bcS.rail === 'glass' ? lin('#9fbccb') : bcS.rail === 'bar' ? lin('#3a3d42') : rnd(seed, 12) < 0.6 ? cTrim : mul(cWall, 0.92);
    B.balc = { cont: mode === 'cont', every: Math.max(1, Math.round(P.balcEvery || bcS.every)), depth: bcS.depth * P.balcDepth, wf: bcS.wf, rail: bcS.rail, all: bcS.sides === 'all' || P.balcAll,
      haus: bcS.floors === 'haus' && nF >= 4, from: nF >= 6 && rnd(seed, 13) < 0.5 ? 1 : 0, phase: Math.floor(rnd(seed, 14) * 4), stag: rnd(seed, 15) < 0.12, col: rc, top: mul(rc, 0.7) };
  }
  // escalonado (torres): os últimos andares recuam
  const segs = [{ ring: outer, y0: base, y1: rk === 'flat' ? top : yE }];
  if (S.tiers > 0 && P.tiers && rk === 'flat' && !plain && !holes.length && nF >= 8) {
    const nT = Math.round(S.tiers), tf = Math.max(1, Math.round(nF * 0.1)), d = clamp(eqW * 0.09, 1.2, 4);
    let cur = outer, y = yG + (nF - nT * tf) * fh;
    for (let i = 0; i < nT; i++) {
      const r2 = inset(cur, d, 60);
      if (!r2) break;
      segs[segs.length - 1].y1 = y;
      segs.push({ ring: r2, y0: y, y1: top });
      cur = r2; y += tf * fh;
    }
  }
  const cov = coverSpans(A, b, outer);
  const flags = A.full && !plain ? edgeFlags(A, b, outer, cov) : cov ? cov.map((s) => (s ? 8 : 0)) : null;
  // paredes
  for (let i = 0; i < segs.length; i++) {
    const sg = segs[i];
    walls(A, B, G, sg.ring, i === 0 ? flags : null, sg.y0, sg.y1, i === 0, i === 0 ? cov : null);
    if (i < segs.length - 1) { bm.part('bld:roof'); CAP(G, E, [sg.ring], sg.y1, 1, cRoof); }
  }
  const hTop = rk === 'mansard' ? top : segs[0].y1;
  for (const h of holes) walls(A, B, G, h, null, base, hTop, false);
  if (floating) { bm.part('bld:roof'); CAP(G, E, [outer, ...holes], base, -1, B.cBase); }
  // frisos e cornijas
  if (A.full && !plain && P.relief > 0) {
    bm.part('bld:detail');
    if (S.band > 0 && gH > 0 && nF > 0) ringBand(G, outer, flags, yG - 0.22, yG + 0.04, S.band * P.relief, cTrim);
    if (S.cornice > 0) { const sg = segs[segs.length - 1]; ringBand(G, sg.ring, segs.length === 1 ? flags : null, sg.y1 - 0.42, sg.y1, S.cornice * P.relief, cTrim); }
  }
  // telhado
  const rTop = segs[segs.length - 1].ring;
  let cells = null, yR = top;
  if (CELL_ROOF[rk]) {
    cells = roofPlan(rk, F, t * (rk === 'multigable' ? 1 : 1), rH, rnd(seed, 16) < 0.5);
    bm.part('bld:roof');
    const cGl = lin('#5f7f93'), eave = A.full && EAVE_ROOF[rk] ? S.eave * P.eaveMul : 0;
    if (eave > 0.05) { roofCells(G, E, offsetRing(outer, eave), cells, yE, 0.06, cRoof, cWall, cGl, true, false, mul(cRoof, 0.7)); roofCells(G, E, outer, cells, yE, 0, cRoof, cWall, cGl, false, true, null, cov); }
    else roofCells(G, E, outer, cells, yE, 0, cRoof, cWall, cGl, true, true, null, cov);
    B.ridgeW = rk === 'multigable' && Math.ceil(F.hw / 13) % 2 === 0 ? 1 / Math.ceil(F.hw / 13) : 0;
  } else if (rk === 'mansard' && mansardRoof(A, B, G, outer, holes, yE, top)) yR = top;
  else {
    if (rk === 'mansard') { bm.part('bld:wall'); for (const r of [outer]) { const n = r.length; for (let k = 0; k < n; k++) { const p = r[k], q = r[(k + 1) % n], len = Math.hypot(q[0] - p[0], q[1] - p[1]); if (len > 0.05) for (const [s0, s1] of uncovered(r, cov, p[0], p[1], q[0], q[1])) { const dx = q[0] - p[0], dz = q[1] - p[1]; WQ(G, p[0] + dx * s0, p[1] + dz * s0, p[0] + dx * s1, p[1] + dz * s1, yE, top, dz / len, -dx / len, cWall, 0, 0, 0, 0, W0); } } } }
    yR = flatRoof(A, B, G, rTop, segs.length > 1 ? [] : holes, top, par);
  }
  if (A.full && !plain) extras(A, B, G, rTop, segs.length > 1 ? [] : holes, yR, cells, yE);
}
