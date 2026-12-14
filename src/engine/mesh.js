// Malha em arrays (posição, normal, cor, índice) e teste de área ocupada. Usados pelo worker dos blocos e
// pelo validador (tools/validate).

// Inspetor (debug/inspect.js): onde no código cada parte de uma malha começa a ser montada. A linha é a de quem
// chamou part() (ou `up` chamadas acima), lida da pilha uma única vez por chave.
const PART_SRC = new Map();
function partSrc(key, up) {
  let s = PART_SRC.get(key);
  if (s === undefined) {
    const fr = (new Error().stack || '').split('\n').map((l) => /(\w+:\/\/[^\s)]+?):(\d+):\d+\)?\s*$/.exec(l)).filter(Boolean)[2 + up];
    PART_SRC.set(key, (s = fr ? fr[1].replace(/^\w+:\/\/[^/]*\//, '').replace(/\?.*$/, '') + ':' + fr[2] : ''));
  }
  return s;
}

export class Mesh {
  constructor(withColor = true, withUv = false) { this.p = []; this.n = []; this.c = withColor ? [] : null; this.uv = withUv ? [] : null; this.i = []; this.pk = null; this.pAt = []; this.pIx = []; this.pKey = []; this.pSrc = []; this.pMap = new Map(); }
  // daqui em diante os triângulos são da parte `key` (o inspetor diz qual parte da malha foi clicada)
  part(key, up = 0) {
    if (key === this.pk) return;
    this.pk = key;
    // tabela pequena de chaves + (início, nº da chave) por trecho: uma malha troca de parte milhares de vezes
    let ix = this.pMap.get(key);
    if (ix === undefined) { ix = this.pKey.length; this.pMap.set(key, ix); this.pKey.push(key); this.pSrc.push(partSrc(key, up)); }
    const A = this.pAt, at = this.i.length;
    if (A.length && A[A.length - 1] === at) this.pIx[A.length - 1] = ix; else { A.push(at); this.pIx.push(ix); }
  }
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
    if (this.pAt.length) {
      const key = [...this.pKey], src = [...this.pSrc], at = [...this.pAt], ix = [...this.pIx];
      if (at[0] > 0) { at.unshift(0); ix.unshift(key.length); key.push('?'); src.push(''); }
      o.parts = { at: new Uint32Array(at), ix: new Uint16Array(ix), key, src };
      transfer.push(o.parts.at.buffer, o.parts.ix.buffer);
    }
    return o;
  }
}

// (x, y) cai dentro de algum polígono das feições? Índice em grade: a feição só entra nas células que as
// arestas dela tocam, e cada célula guarda só as arestas que passam por ela mais a resposta no próprio centro
// (varredura por linha, regra par-ímpar). A célula sem aresta nenhuma é toda dentro ou toda fora. Na de borda
// o ponto parte da resposta do centro e troca a cada aresta cruzada no caminho centro → (cx, y) → (x, y), que
// não sai da célula: o custo é o das arestas da célula, não o do polígono inteiro.
export function occupancy(fts, cell) {
  const grid = new Map(), full = new Set();
  for (const ft of fts) {
    if (ft.type !== 3) continue;
    let n = 0;
    for (const r of ft.geom) n += r.length;
    if (!n) continue;
    const P = new Float64Array(n * 2), R = [0];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, o = 0;
    for (const r of ft.geom) {
      for (const q of r) { const x = q[0], y = q[1]; P[o++] = x; P[o++] = y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      R.push(o);
    }
    if (!(x1 >= x0)) continue;
    const I0 = Math.floor(x0 / cell), I1 = Math.floor(x1 / cell), J0 = Math.floor(y0 / cell), J1 = Math.floor(y1 / cell);
    const edge = new Map(); // célula → { P, E: pares (a, b) das arestas que a tocam, in: centro dentro? }
    for (let r = 0; r + 1 < R.length; r++) for (let a = R[r], e = R[r + 1], b = e - 2; a < e; b = a, a += 2) {
      const i0 = Math.floor(Math.min(P[a], P[b]) / cell), i1 = Math.floor(Math.max(P[a], P[b]) / cell);
      const j0 = Math.floor(Math.min(P[a + 1], P[b + 1]) / cell), j1 = Math.floor(Math.max(P[a + 1], P[b + 1]) / cell);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const c = i * 8191 + j;
        let it = edge.get(c);
        if (!it) edge.set(c, (it = { P, E: [], in: false }));
        it.E.push(a, b);
      }
    }
    for (const [c, it] of edge) { let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(it); }
    const xs = [];
    for (let j = J0; j <= J1; j++) {
      const y = (j + 0.5) * cell;
      xs.length = 0;
      for (let r = 0; r + 1 < R.length; r++) for (let a = R[r], e = R[r + 1], b = e - 2; a < e; b = a, a += 2) {
        if ((P[a + 1] > y) !== (P[b + 1] > y)) xs.push(P[b] + (P[a] - P[b]) * (y - P[b + 1]) / (P[a + 1] - P[b + 1]));
      }
      if (xs.length < 2) continue;
      xs.sort((p, q) => p - q);
      for (let i = I0, k = 0; i <= I1; i++) {
        const cx = (i + 0.5) * cell;
        while (k < xs.length && xs[k] <= cx) k++;
        if (!(k & 1)) continue;
        const c = i * 8191 + j, it = edge.get(c);
        if (it) it.in = true; else full.add(c);
      }
    }
  }
  return (x, y) => {
    const ci = Math.floor(x / cell), cj = Math.floor(y / cell), c = ci * 8191 + cj;
    if (full.has(c)) return true;
    const l = grid.get(c);
    if (!l) return false;
    const cx = (ci + 0.5) * cell, cy = (cj + 0.5) * cell;
    for (let k = 0; k < l.length; k++) {
      const it = l[k], P = it.P, E = it.E;
      let inside = it.in;
      for (let q = 0; q < E.length; q += 2) {
        const a = E[q], b = E[q + 1], xa = P[a], ya = P[a + 1], xb = P[b], yb = P[b + 1];
        if ((xa > cx) !== (xb > cx)) { const yi = ya + (yb - ya) * (cx - xa) / (xb - xa); if ((yi > cy) !== (yi > y)) inside = !inside; }
        if ((ya > y) !== (yb > y)) { const xi = xa + (xb - xa) * (y - ya) / (yb - ya); if ((xi > cx) !== (xi > x)) inside = !inside; }
      }
      if (inside) return true;
    }
    return false;
  };
}
