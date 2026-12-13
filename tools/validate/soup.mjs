// Sopa de triângulos da malha de um tile, com grade de busca: piso sob um ponto e obstáculos num corte vertical.
// src de cada triângulo: 0 = malha das pistas (rm), 1 = estruturas (sm).
export class Soup {
  constructor(side, CELL = 4) { this.CELL = CELL; this.n = Math.ceil(side / CELL) + 1; this.cells = new Array(this.n * this.n); this.T = []; this.src = []; this.ny = []; this.mark = []; this.q = 0; }
  add(x0, y0, z0, x1, y1, z1, x2, y2, z2, src) {
    const CELL = this.CELL;
    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0, vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, l = Math.hypot(cx, cy, cz);
    if (l < 1e-9) return;
    const id = this.src.length, n = this.n, c = (v) => Math.min(n - 1, Math.max(0, Math.floor(v / CELL)));
    this.T.push(x0, y0, z0, x1, y1, z1, x2, y2, z2); this.src.push(src); this.ny.push(cy / l); this.mark.push(0);
    for (let j = c(Math.min(z0, z1, z2)); j <= c(Math.max(z0, z1, z2)); j++) for (let i = c(Math.min(x0, x1, x2)); i <= c(Math.max(x0, x1, x2)); i++) (this.cells[j * n + i] ??= []).push(id);
  }
  /** piso (face de pista virada para cima) mais próximo da cota yRef na vertical de (x, z); NaN se não há */
  floorAt(x, z, yRef) {
    const CELL = this.CELL;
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
    const CELL = this.CELL;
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

