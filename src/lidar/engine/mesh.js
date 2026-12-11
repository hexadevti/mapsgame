// Malha em arrays (posição, normal, cor, índice) e teste de área ocupada. Usados pelo worker dos blocos e
// pelo validador (tools/validate).

export class Mesh {
  constructor(withColor = true, withUv = false) { this.p = []; this.n = []; this.c = withColor ? [] : null; this.uv = withUv ? [] : null; this.i = []; }
  v(x, y, z, nx, ny, nz, col) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz);
    if (this.c) this.c.push(col[0], col[1], col[2]);
    return this.p.length / 3 - 1;
  }
  // triângulo com a frente para o lado de (nx, ny, nz)
  tri(a, b, c, nx, ny, nz) {
    const p = this.p;
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az;
    const vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * nx + cy * ny + cz * nz >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
  }
  get empty() { return this.i.length === 0; }
  out(transfer) {
    if (this.empty) return null;
    const o = { pos: new Float32Array(this.p), nrm: new Float32Array(this.n), idx: new Uint32Array(this.i) };
    if (this.c) o.col = new Float32Array(this.c);
    if (this.uv) o.uv = new Float32Array(this.uv);
    for (const k of Object.keys(o)) transfer.push(o[k].buffer);
    return o;
  }
}

// (x, y) cai dentro de algum polígono das feições? Índice em grade pelas caixas; regra par-ímpar por feição.
export function occupancy(fts, cell) {
  const grid = new Map(), items = [];
  for (const ft of fts) {
    if (ft.type !== 3) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of ft.geom) for (const q of r) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    if (!(x1 >= x0)) continue;
    const id = items.push(ft.geom) - 1;
    for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++) for (let j = Math.floor(y0 / cell); j <= Math.floor(y1 / cell); j++) {
      const c = i * 8191 + j; let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(id);
    }
  }
  return (x, y) => {
    const l = grid.get(Math.floor(x / cell) * 8191 + Math.floor(y / cell));
    if (!l) return false;
    for (const id of l) {
      let inside = false;
      for (const r of items[id]) for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
        if ((r[a][1] > y) !== (r[b][1] > y) && x < r[b][0] + (r[a][0] - r[b][0]) * (y - r[b][1]) / (r[a][1] - r[b][1])) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  };
}
