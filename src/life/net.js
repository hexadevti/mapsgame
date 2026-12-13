// Rede de trânsito (sem three.js: roda igual no navegador e no validador em Node — tools/validate/traffic.mjs).
//
// Os eixos das vias de cada bloco (engine/roads.js → packNet) viram um grafo: nó = ponto em comum entre vias.
// Aqui fica também a GEOMETRIA DO CAMINHO de um veículo — deslocamento da faixa em relação ao eixo, movimentos
// possíveis num nó e a curva dentro do cruzamento. life.js (a simulação) e o validador usam as MESMAS funções:
// o que o validador mede é exatamente a trajetória que o veículo faz no jogo.

export const RANK = [6, 5, 4, 3, 2, 1, 1, 0, 0, 0]; // motorway, trunk, primary, secondary, tertiary, minor, busway, service, track, pedestrian
export const BUSWAY = 6;
export const hash2 = (x, z) => { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s); };

// ------------------------------------------------------------------------------------------------ rede
// amostra de um trecho na distância sA (a partir da ponta a): posição, tangente a→b suavizada e rampa
const SMP = { x: 0, y: 0, z: 0, tx: 0, tz: 1, g: 0 };
export function sample(e, sA, ag) {
  const cum = e.cum, n = e.n; let k = ag.k;
  if (k > n - 2) k = n - 2; if (k < 0) k = 0;
  while (k < n - 2 && cum[k + 1] < sA) k++;
  while (k > 0 && cum[k] > sA) k--;
  ag.k = k;
  const l = cum[k + 1] - cum[k] || 1e-6, t = Math.min(1, Math.max(0, (sA - cum[k]) / l)), u = 1 - t;
  SMP.x = e.x[k] * u + e.x[k + 1] * t; SMP.y = e.y[k] * u + e.y[k + 1] * t; SMP.z = e.z[k] * u + e.z[k + 1] * t;
  let tx = e.tx[k] * u + e.tx[k + 1] * t, tz = e.tz[k] * u + e.tz[k + 1] * t; const tl = Math.hypot(tx, tz) || 1;
  SMP.vl = e.vk[k] * u + e.vk[k + 1] * t;                                // velocidade que a curva do eixo permite ali
  SMP.sc = e.sc[k] * u + e.sc[k + 1] * t;                                // fração da seção nominal que a pista tem ali
  SMP.tx = tx / tl; SMP.tz = tz / tl; SMP.g = (e.y[k + 1] - e.y[k]) / l;
  return SMP;
}

// comprimentos e tangentes de um trecho cujos vértices mudaram de lugar
function retan(e) {
  const n = e.n;
  for (let k = 1; k < n; k++) e.cum[k] = e.cum[k - 1] + Math.hypot(e.x[k] - e.x[k - 1], e.z[k] - e.z[k - 1]);
  e.len = e.cum[n - 1];
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1), l = Math.hypot(e.x[b] - e.x[a], e.z[b] - e.z[a]) || 1;
    e.tx[k] = (e.x[b] - e.x[a]) / l; e.tz[k] = (e.z[b] - e.z[a]) / l;
  }
  e.mx = (e.x[0] + e.x[n - 1]) / 2; e.mz = (e.z[0] + e.z[n - 1]) / 2;
}

export class Net {
  constructor(tune = () => {}) { this.tune = tune; this.chunks = new Map(); this.edges = []; this.nodes = []; this.ctls = []; this.rails = []; this.rsrc = []; this.ver = 0; this.eid = 0; }

  /** Acompanha os blocos z16 visíveis com rede; devolve true se o grafo mudou. */
  sync(world, side) {
    const want = new Map();
    for (const c of world.visible) if (c.z === 16 && c.net && c.net.length) want.set(c.key, c);
    let changed = false;
    for (const [k, rec] of this.chunks) if (want.get(k)?.net !== rec.net) { for (const e of rec.edges) e.dead = true; for (const e of rec.rails) e.dead = true; this.chunks.delete(k); changed = true; }
    for (const [k, c] of want) if (!this.chunks.has(k)) { const rails = []; this.chunks.set(k, { net: c.net, edges: this.parse(c, rails), rails }); changed = true; }
    if (changed) this.relink(side);
    return changed;
  }

  parse(c, rails) {
    const A = c.net, ox = c.box.x0, oz = c.box.z0, S = c.box.S, pieces = [];
    for (let i = 0; i < A.length;) {
      const n = A[i]; pieces.push({ n, cls: A[i + 1], lanes: A[i + 2], lw: A[i + 3], w: A[i + 4], ow: A[i + 5], kind: A[i + 6], ramp: A[i + 7], o: i + 8 });
      i += 8 + n * 4;
    }
    // nó = ponta de pedaço, ou vértice interno em comum com outro pedaço QUE SE SEPARA dele ali: a ponta de outra
    // via (entroncamento) ou uma via que cruza (rumos diferentes). Dois eixos que correm juntos não se cruzam: a
    // alça chega tangente ao eixo da via principal e os dois ficam colados por metros antes do nó de verdade —
    // cada vértice coincidente virava um cruzamento, com trechos de 20 cm entre eles, e os carros trocavam de via
    // (e de faixa) ali, aos trancos.
    const dirOf = (q, k) => { const a = q.o + Math.max(0, k - 1) * 4, b = q.o + Math.min(q.n - 1, k + 1) * 4, dx = A[b] - A[a], dz = A[b + 2] - A[a + 2], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
    const near = (o, x, z) => Math.abs(A[o] - x) < 0.35 && Math.abs(A[o + 2] - z) < 0.35;
    const grid = new Map(), cell = (x, z) => Math.floor(x * 2) * 73856 + Math.floor(z * 2);
    pieces.forEach((p, pi) => { for (let k = 0; k < p.n; k++) { const c2 = cell(A[p.o + k * 4], A[p.o + k * 4 + 2]); let l = grid.get(c2); if (!l) grid.set(c2, (l = [])); l.push(pi, k); } });
    const edges = [];
    // via que dá a volta e encosta NELA MESMA (laço de uma ilha, retorno em gota): também é entroncamento — sem o
    // corte, a ponta do laço virava um toco sem saída colado na própria via, e quem entrava nele travava a ilha.
    // Só vale longe ao longo do eixo (vértices vizinhos de um canto arredondado não contam) e não no anel fechado.
    const path = (q, a, b) => { let d = 0; for (let k = Math.min(a, b); k < Math.max(a, b) && d < 3; k++) d += Math.hypot(A[q.o + k * 4 + 4] - A[q.o + k * 4], A[q.o + k * 4 + 6] - A[q.o + k * 4 + 2]); return d; };
    pieces.forEach((p, pi) => {
      const cuts = [0], pe = p.o + (p.n - 1) * 4, ring = near(p.o, A[pe], A[pe + 2]);
      for (let k = 1; k < p.n - 1; k++) {
        const x = A[p.o + k * 4], y = A[p.o + k * 4 + 1], z = A[p.o + k * 4 + 2]; let hit = false;
        for (let dx = -0.5; dx <= 0.5 && !hit; dx += 0.5) for (let dz = -0.5; dz <= 0.5 && !hit; dz += 0.5) {
          const l = grid.get(cell(x + dx, z + dz)); if (!l) continue;
          for (let j = 0; j < l.length; j += 2) {
            const self = l[j] === pi;
            if (self && (ring || path(p, k, l[j + 1]) < 3)) continue;
            const q = pieces[l[j]], o = q.o + l[j + 1] * 4;
            if ((q.cls >= 10) !== (p.cls >= 10)) continue;                    // trilho só emenda com trilho, via com via
            if (!near(o, x, z) || Math.abs(A[o + 1] - y) >= 1.5) continue;
            if (!self && (near(p.o, A[o], A[o + 2]) || near(pe, A[o], A[o + 2]))) continue; // esse nó é a minha ponta
            const qk = l[j + 1];
            if (qk > 0 && qk < q.n - 1) { const d = dirOf(p, k), g = dirOf(q, qk); if (Math.abs(d[0] * g[1] - d[1] * g[0]) < 0.26) continue; } // correm juntas (< 15°)
            hit = true; break;
          }
        }
        if (hit) cuts.push(k);
      }
      cuts.push(p.n - 1);
      for (let ci = 0; ci < cuts.length - 1; ci++) {
        const k0 = cuts[ci], n = cuts[ci + 1] - k0 + 1;
        const e = { id: this.eid++, cls: p.cls, rank: RANK[p.cls] ?? 0, lanes: Math.max(1, Math.round(p.lanes)), lw: p.lw, w: p.w, ow: p.ow, kind: p.kind, ramp: p.ramp, n,
          x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), sc: new Float32Array(n), vk: new Float32Array(n), tx: new Float32Array(n), tz: new Float32Array(n), cum: new Float32Array(n), len: 0,
          na: null, nb: null, ena: null, enb: null, q: [[], []], dead: false };
        for (let k = 0; k < n; k++) {
          const o = p.o + (k0 + k) * 4; e.x[k] = A[o] + ox; e.y[k] = A[o + 1]; e.z[k] = A[o + 2] + oz; e.sc[k] = A[o + 3] || 1;
          if (k) e.cum[k] = e.cum[k - 1] + Math.hypot(e.x[k] - e.x[k - 1], e.z[k] - e.z[k - 1]);
        }
        e.len = e.cum[n - 1];
        if (e.len < 0.05) continue;
        for (let k = 0; k < n; k++) {
          const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1), l = Math.hypot(e.x[b] - e.x[a], e.z[b] - e.z[a]) || 1;
          e.tx[k] = (e.x[b] - e.x[a]) / l; e.tz[k] = (e.z[b] - e.z[a]) / l;
        }
        // VELOCIDADE QUE O TRAÇADO PERMITE em cada vértice: v² = a·R, com R = raio local do eixo (dobra do vértice
        // sobre o arco que a cerca, no máximo 6 m: uma quina não vira curva suave só porque os trechos vizinhos são
        // longos); depois, de trás para a frente e de frente para trás, o que dá para frear/acelerar a 2 m/s².
        for (let k = 0; k < n; k++) {
          let v = 60;
          if (k > 0 && k < n - 1) {
            const ax = e.x[k] - e.x[k - 1], az = e.z[k] - e.z[k - 1], bx = e.x[k + 1] - e.x[k], bz = e.z[k + 1] - e.z[k];
            const phi = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz)), arc = Math.min(6, (Math.hypot(ax, az) + Math.hypot(bx, bz)) / 2);
            if (phi > 0.01) v = Math.min(60, Math.max(2.5, Math.sqrt(2 * arc / phi)));
          }
          e.vk[k] = v;
        }
        for (let k = 1; k < n; k++) e.vk[k] = Math.min(e.vk[k], Math.sqrt(e.vk[k - 1] ** 2 + 4 * (e.cum[k] - e.cum[k - 1])));
        for (let k = n - 2; k >= 0; k--) e.vk[k] = Math.min(e.vk[k], Math.sqrt(e.vk[k + 1] ** 2 + 4 * (e.cum[k + 1] - e.cum[k])));
        // ponta na divisa do bloco: a via continua no bloco vizinho (se ele não está carregado, é borda da área viva)
        const edgeOf = (k) => { const lx = e.x[k] - ox, lz = e.z[k] - oz; return lx < 0.4 || lz < 0.4 || lx > S - 0.4 || lz > S - 0.4; };
        e.openA = edgeOf(0); e.openB = edgeOf(n - 1);
        e.nd = e.ow ? e.lanes : Math.max(1, e.lanes >> 1);                // faixas por sentido
        e.lwd = e.ow ? e.lw : Math.min(e.lw, e.w / 2 / e.nd);
        e.mx = (e.x[0] + e.x[n - 1]) / 2; e.mz = (e.z[0] + e.z[n - 1]) / 2;
        if (p.cls >= 10) rails.push(e); else edges.push(e);
      }
    });
    return edges;
  }

  // ---- trilhos: liga as pontas, dá um sentido a cada via (mão do país; a via vizinha fica do lado de dentro) e
  // acha onde cada via começa (emboque de túnel ou borda da área viva) — é dali que os trens saem
  linkRails(side) {
    const R = this.rails = []; this.rsrc = [];
    const grid = new Map(), cell = (x, z) => Math.floor(x) * 73856 + Math.floor(z);
    const nodeAt = (x, y, z) => {
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const l = grid.get(cell(x + dx, z + dz)); if (!l) continue;
        for (const n of l) if (Math.abs(n.x - x) < 0.8 && Math.abs(n.z - z) < 0.8 && Math.abs(n.y - y) < 2) return n;
      }
      const n = { x, y, z, e: [] }, c = cell(x, z); let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(n);
      return n;
    };
    for (const rec of this.chunks.values()) for (const e of rec.rails) {
      const L = e.n - 1; R.push(e); e.rdir = 0; e.comp = -1;
      e.ra = nodeAt(e.x[0], e.y[0], e.z[0]); e.rb = nodeAt(e.x[L], e.y[L], e.z[L]);
      e.ra.e.push({ e, end: 0 }); e.rb.e.push({ e, end: 1 });
    }
    // direção de saída do trecho pela ponta `end`
    const outX = (e, end) => (end ? e.tx[e.n - 1] : -e.tx[0]), outZ = (e, end) => (end ? e.tz[e.n - 1] : -e.tz[0]);
    const comps = [];
    for (const e0 of R) {
      if (e0.rdir) continue;
      const comp = [], st = [e0]; e0.rdir = 1; e0.comp = comps.length;
      while (st.length) {
        const g = st.pop(); comp.push(g);
        for (let end = 0; end < 2; end++) {
          const n = end ? g.rb : g.ra, out = end ? g.rdir : -g.rdir;       // saindo por esta ponta, ando a favor (+1) ou contra o sentido
          for (const o of n.e) {
            const f = o.e; if (f.rdir) continue;
            if (-(outX(g, end) * outX(f, o.end) + outZ(g, end) * outZ(f, o.end)) < 0.3) continue;   // só continua em frente (não dobra no desvio)
            const fd = o.end === 0 ? 1 : -1; f.rdir = out > 0 ? fd : -fd; f.comp = e0.comp; st.push(f);
          }
        }
      }
      comps.push(comp);
    }
    // via dupla: amostra pontos de todas as vias e vê de que lado fica a vizinha
    const pg = new Map(), pc = (x, z) => Math.floor(x / 8) * 73856 + Math.floor(z / 8), ag = { k: 0 };
    for (const e of R) for (let s = 3; s < e.len; s += 6) { const p = sample(e, s, ag), c = pc(p.x, p.z); let l = pg.get(c); if (!l) pg.set(c, (l = [])); l.push(p.x, p.y, p.z, e.comp); }
    for (const comp of comps) {
      let vote = 0;
      for (const e of comp) for (let s = e.len / 2, i = 0; i < 1; i++) {
        const p = sample(e, s, ag), x = p.x, y = p.y, z = p.z, tx = p.tx * e.rdir, tz = p.tz * e.rdir; let best = 9, lat = 0;
        for (let ix = -1; ix <= 1; ix++) for (let iz = -1; iz <= 1; iz++) {
          const l = pg.get(pc(x + ix * 8, z + iz * 8)); if (!l) continue;
          for (let j = 0; j < l.length; j += 4) {
            if (l[j + 3] === e.comp || Math.abs(l[j + 1] - y) > 2) continue;
            const dx = l[j] - x, dz = l[j + 2] - z, d = Math.hypot(dx, dz), la = dx * -tz + dz * tx;   // la > 0: à direita de quem anda
            if (d < best && Math.abs(la) > 2.2 && Math.abs(dx * tx + dz * tz) < 5) { best = d; lat = la; }
          }
        }
        if (lat) vote += (lat < 0 ? 1 : -1) * side * e.len;
      }
      if (vote < 0) for (const e of comp) e.rdir = -e.rdir;
    }
    // começo de via: nenhum trecho chega nele
    for (const e of R) {
      const end = e.rdir > 0 ? 0 : 1, n = end ? e.rb : e.ra;
      if (n.e.some((o) => o.e !== e && o.e.rdir === (o.end === 1 ? 1 : -1) && -(outX(e, end) * outX(o.e, o.end) + outZ(e, end) * outZ(o.e, o.end)) > 0.3)) continue;
      let len = e.len, g = e, d = e.rdir, guard = 0;                         // quanto trilho há pela frente
      while (len < 1700 && guard++ < 400) {
        const m = d > 0 ? g.rb : g.ra, k = d > 0 ? 1 : 0; let nx = null, bd = 0.5;
        for (const o of m.e) { const f = o.e; if (f === g || f.rdir !== (o.end === 0 ? 1 : -1)) continue; const dot = -(outX(g, k) * outX(f, o.end) + outZ(g, k) * outZ(f, o.end)); if (dot > bd) { bd = dot; nx = f; } }
        if (!nx) break; g = nx; d = nx.rdir; len += nx.len;
      }
      if (len > 180) this.rsrc.push({ e, dir: e.rdir, len });
    }
  }

  relink(side = 1) {
    this.ver++; this.linkRails(side);
    this.edges = []; this.nodes = []; this.ctls = [];
    const grid = new Map(), cell = (x, z) => Math.floor(x * 2) * 73856 + Math.floor(z * 2);
    const nodeAt = (x, y, z) => {
      for (let dx = -0.5; dx <= 0.5; dx += 0.5) for (let dz = -0.5; dz <= 0.5; dz += 0.5) {
        const l = grid.get(cell(x + dx, z + dz)); if (!l) continue;
        for (const n of l) if (Math.abs(n.x - x) < 0.4 && Math.abs(n.z - z) < 0.4 && Math.abs(n.y - y) < 1.5) return n;
      }
      const n = { id: this.nodes.length, x, y, z, e: [], ve: 0, ctl: null, box: [], open: false };
      this.nodes.push(n); const c = cell(x, z); let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(n);
      return n;
    };
    for (const rec of this.chunks.values()) for (const e of rec.edges) {
      e.ena = e.enb = null;
      if (e.gx) { e.x.set(e.gx); e.z.set(e.gz); e.gx = e.gz = null; retan(e); }   // eixo como veio do mapa (ver "alças" abaixo)
      const L = e.n - 1;
      e.na = nodeAt(e.x[0], e.y[0], e.z[0]); e.nb = nodeAt(e.x[L], e.y[L], e.z[L]);
      // pedaço de centímetros cujas duas pontas caem no MESMO nó (vértices colados de um canto arredondado): não é
      // via, é ruído — como braço, entrava e saía do próprio nó e travava o cruzamento
      if (e.na === e.nb) continue;
      this.edges.push(e);
      // braço: direção para fora do nó; `arr` = dá para chegar ao nó por aqui; `dep` = dá para sair
      e.ena = { edge: e, end: 0, dx: e.tx[0], dz: e.tz[0], arr: e.ow !== 1, dep: e.ow !== -1, ph: -2, stop: 0, axis: 0, sd: 2 };
      e.enb = { edge: e, end: 1, dx: -e.tx[L], dz: -e.tz[L], arr: e.ow !== -1, dep: e.ow !== 1, ph: -2, stop: 0, axis: 0, sd: 2 };
      e.na.e.push(e.ena); e.nb.e.push(e.enb);
    }
    const sigNodes = [];
    for (const n of this.nodes) {
      const ve = n.e.filter((en) => en.edge.cls <= BUSWAY);
      n.ve = ve.length;
      n.open = n.e.length === 1 && (n.e[0].end === 0 ? n.e[0].edge.openA : n.e[0].edge.openB);
      if (ve.length < 3) continue;
      // eixo principal = o do braço de maior classe; quem está alinhado com ele é o tempo 0 (e a via preferencial)
      ve.sort((a, b) => b.edge.rank - a.edge.rank || b.edge.w - a.edge.w);
      const m = ve[0]; let r1 = -1, arr0 = false, arr1 = false, bad = false;
      for (const en of ve) {
        const cs = Math.abs(en.dx * m.dx + en.dz * m.dz);
        en.axis = cs > 0.77 ? 0 : 1;
        if (en.axis) { r1 = Math.max(r1, en.edge.rank); arr1 ||= en.arr; } else arr0 ||= en.arr;
        if (en.edge.kind || en.edge.ramp || en.edge.rank >= 5) bad = true;
        // linha de retenção: antes da borda da via cruzada
        let sd = 2;
        for (const o of ve) if (o !== en && Math.abs(o.dx * en.dx + o.dz * en.dz) < 0.8) sd = Math.max(sd, o.edge.w / 2 + 1.2);
        en.sd = Math.min(sd, en.edge.len * 0.45);
      }
      const r0 = m.edge.rank;
      n.r0 = r0; n.r1 = r1;
      if (!bad && arr0 && arr1 && ((r0 >= 3 && r1 >= 2) || (r0 >= 4 && r1 >= 1 && hash2(Math.round(n.x), Math.round(n.z)) < 0.4))) sigNodes.push(n);
      else {
        for (const en of ve) if (en.axis && en.arr && en.edge.rank < r0) en.stop = en.edge.ramp ? 2 : 1; // 1 = PARE, 2 = dê a preferência
        // CONFLUÊNCIA: a preferência é de quem já está na via principal. Dá a preferência a alça que entra numa
        // via que não é alça, e a pista de mão única com menos faixas que se junta (mesmo rumo) a uma maior da
        // mesma classe — mesmo quando as duas têm a mesma classe no mapa.
        for (const en of ve) {
          const g = en.edge; if (!en.arr || en.stop) continue;
          for (const o of ve) {
            const h = o.edge; if (o === en || !o.arr || o.stop || h.rank < g.rank) continue;
            if ((g.ramp && !h.ramp) || (g.ow && h.rank === g.rank && !!g.ramp === !!h.ramp && g.nd < h.nd && en.dx * o.dx + en.dz * o.dz > 0.5)) { en.stop = 2; break; }
          }
        }
      }
    }
    // semáforos: nós a menos de 32 m (as pistas de uma avenida dupla) formam UM cruzamento, com um plano só
    const used = new Set();
    for (const n of sigNodes) {
      if (used.has(n)) continue;
      const grp = [n]; used.add(n);
      for (let i = 0; i < grp.length; i++) for (const o of sigNodes) if (!used.has(o) && Math.hypot(o.x - grp[i].x, o.z - grp[i].z) < 32) { used.add(o); grp.push(o); }
      const best = grp.reduce((a, b) => (b.r0 > a.r0 ? b : a));
      const m = best.e.filter((en) => en.edge.cls <= BUSWAY).sort((a, b) => b.edge.rank - a.edge.rank || b.edge.w - a.edge.w)[0];
      const r0 = Math.max(...grp.map((g) => g.r0)), r1 = Math.max(...grp.map((g) => g.r1));
      const ctl = { b0: 26 + r0 * 5, b1: 18 + r1 * 4, g0: 0, g1: 0, Y: 0, AR: 0, cyc: 1, off: hash2(Math.round(best.x / 8), Math.round(best.z / 8)) * 120, code: -1, heads: [] };
      for (const g of grp) {
        g.ctl = ctl;
        for (const en of g.e) {
          if (en.edge.cls > BUSWAY) continue;
          en.ph = Math.abs(en.dx * m.dx + en.dz * m.dz) > 0.77 ? 0 : 1;
          en.stop = 0;
        }
      }
      for (const g of grp) for (const en of g.e) { // trecho dentro do cruzamento (entre as duas pistas): sempre livre
        const o = en.end === 0 ? en.edge.nb : en.edge.na;
        if (o.ctl === ctl && en.edge.len < 45) en.ph = -1;
      }
      this.tune(ctl); this.ctls.push(ctl);
    }
    // ALÇAS: no mapa, o eixo da alça é desenhado até o EIXO da pista principal; na via de verdade ela encosta na
    // faixa da ponta (faixa de aceleração / de saída) e nunca passa dela. Quem seguisse o eixo desenhado
    // atravessava até a faixa do meio e só depois voltava para a da ponta. Aqui o fim (ou o começo) do eixo da
    // alça é levado para a faixa que ela alimenta, com a correção diminuindo até sumir onde a alça já está a duas
    // faixas de distância da pista.
    const jobs = [], seen = new Set();
    for (const n of this.nodes) for (const me of n.e) {
      const e = me.edge; if (!me.arr || e.cls > BUSWAY || !e.ow) continue;
      for (const m of movements(e, me.end === 1 ? 1 : -1, side)) {
        const f = m.en.edge; if (m.ts !== 0 || m.out < 0) continue;
        if (m.mer && e.nd === 1) jobs.push([n, me, -m.ref.dx, -m.ref.dz, laneOffset(f, m.out, false, 0, side), m.ref.edge]);                    // confluência: fim da alça
        else if (m.div && f.ow && f.nd === 1 && m.need >= 0) jobs.push([n, m.en, m.ref.dx, m.ref.dz, laneOffset(e, m.need, false, 0, side), m.ref.edge]); // bifurcação: começo da saída
      }
    }
    const touched = new Set();
    // afastamento (para o lado ux, uz) do ponto até o eixo da pista de referência; devolve também a normal ali
    const LT = { l: 0, nx: 0, nz: 0, sc: 1 };
    const latTo = (g, x, z, ux, uz) => {
      let bd = Infinity;
      for (let k = 0; k < g.n - 1; k++) {
        const ax = g.x[k], az = g.z[k], dx = g.x[k + 1] - ax, dz = g.z[k + 1] - az, l2 = dx * dx + dz * dz || 1e-9;
        let t = ((x - ax) * dx + (z - az) * dz) / l2; if (k > 0 && t < 0) t = 0; if (k < g.n - 2 && t > 1) t = 1;   // além das pontas: em linha reta
        const px = x - ax - dx * t, pz = z - az - dz * t, d = px * px + pz * pz;
        if (d < bd) { bd = d; const il = 1 / Math.sqrt(l2), sg = -dz * ux + dx * uz >= 0 ? il : -il; LT.nx = -dz * sg; LT.nz = dx * sg; LT.l = px * LT.nx + pz * LT.nz; const tc = Math.min(1, Math.max(0, t)); LT.sc = g.sc[k] * (1 - tc) + g.sc[k + 1] * tc; }
      }
      return LT;
    };
    for (const [n, en, hx, hz, so, ref] of jobs) {
      if (seen.has(en) || Math.abs(so) < 0.3) continue; seen.add(en);
      // novo afastamento L' = máximo SUAVE entre o afastamento L do eixo desenhado e o da faixa da ponta: longe da
      // pista nada muda; perto, o caminho encosta na faixa e segue por ela (nunca sai mais que ~0,8 m do traçado)
      const ux = -hz * Math.sign(so), uz = hx * Math.sign(so), A = Math.abs(so), chain = [];   // (ux, uz): para o lado da alça
      const raw = (r) => (Math.hypot(r - 1, 0.45) - (r - 1)) / 2, r3 = raw(3), sh = (l, B) => B * Math.max(0, raw(Math.max(0, l) / B) - r3) / (raw(0) - r3);   // B = afastamento da faixa da ponta ali (a pista estreita e alarga)
      let tot = 0, a = en, far3 = false;
      for (let g = 0; g < 8 && tot < 120 && !far3; g++) {
        const e = a.edge; chain.push(a, tot); tot += e.len;
        const k = a.end === 0 ? e.n - 1 : 0; far3 = latTo(ref, e.x[k], e.z[k], ux, uz).l >= 3 * A;
        const far = a.end === 0 ? e.nb : e.na; let nx = null, cnt = 0;
        for (const o of far.e) if (o.edge !== e && o.edge.cls <= BUSWAY) { cnt++; nx = o; }
        if (cnt !== 1 || nx.arr !== a.arr || nx.dep !== a.dep || !nx.edge.ow || nx.edge.nd !== 1) break;   // a alça continua só enquanto é uma via só
        a = nx;
      }
      let end = false, yd = 0, in0 = true;
      for (let i = 0; i < chain.length && !end; i += 2) {
        const c = chain[i], e = c.edge, s0 = chain[i + 1];
        if (!e.gx) { e.gx = e.x.slice(); e.gz = e.z.slice(); }
        for (let j = 0; j < e.n; j++) {
          const k = c.end === 0 ? j : e.n - 1 - j, s = s0 + (c.end === 0 ? e.cum[k] : e.len - e.cum[k]), l = latTo(ref, e.x[k], e.z[k], ux, uz).l;
          if (l >= 3 * A) { end = true; break; }
          const w = sh(l, A * LT.sc) * (far3 ? 1 : Math.min(1, (tot - s) / Math.min(15, tot)));   // alça que acaba antes de se afastar: some até a ponta
          e.x[k] += LT.nx * w; e.z[k] += LT.nz * w;
          if (in0 && l + w < A * LT.sc + 2.6) yd = s; else in0 = false;         // até aqui o veículo da alça já ocupa a faixa da pista
        }
        touched.add(e);
      }
      if (en.arr) {                                                             // onde espera a vez: antes de pôr a roda na faixa
        // A alça costuma andar dezenas de metros já EM CIMA da faixa da pista antes do nó do mapa: a linha de espera
        // fica onde essa sobreposição começa — se preciso, num trecho anterior da alça (`fy`: dá a preferência
        // ali, para o nó `n` que está `k` trechos adiante). Dali em diante o veículo da alça já é mais um na faixa.
        const Y = yd + 2; let gi = 0;
        while (gi < 2 && gi * 2 + 2 < chain.length && Y - chain[gi * 2 + 1] > Math.max(chain[gi * 2].edge.len * 0.6, chain[gi * 2].edge.len - 25)) gi++;
        const c = chain[gi * 2], loc = Math.min(Math.max(0, Y - chain[gi * 2 + 1]), c.edge.len * 0.8);
        if (gi === 0) en.yd = loc; else { c.yd = loc; c.fy = { n, en, k: gi, d: chain[gi * 2 + 1] }; en.fz = true; }
      }
      en.so = so * latTo(ref, n.x, n.z, ux, uz).sc;                                                                // o eixo deste braço já chega ao nó deslocado disso
    }
    for (const e of touched) {
      retan(e); const L = e.n - 1;
      e.ena.dx = e.tx[0]; e.ena.dz = e.tz[0]; e.enb.dx = -e.tx[L]; e.enb.dz = -e.tz[L];
    }
    // faixa de pedestres e linha de retenção;
    // pontos de entrada e de saída de cada braço na área do cruzamento (conflito entre movimentos)
    for (const n of this.nodes) {
      for (const en of n.e) en.ang = Math.atan2(en.dz, en.dx);
      n.e.sort((a, b) => a.ang - b.ang);
      n.e.forEach((en) => {
        const e = en.edge;
        // pistas que chegam quase paralelas (junção em ângulo fechado): as duas se sobrepõem antes do nó, numa zona de entrelaçamento
        en.mg = null;
        if (en.arr && e.cls <= BUSWAY) for (const o of n.e) {
          if (o === en || !o.arr || o.edge.cls > BUSWAY) continue;
          const dt = en.dx * o.dx + en.dz * o.dz; if (dt < 0.8) continue;      // até ~37°: acima disso já é cruzamento (recuo da linha de retenção, lá em cima)
          const sn = Math.sqrt(Math.max(0, 1 - dt * dt));
          // a zona começa onde as duas PISTAS (não os eixos) passam a se sobrepor: (w1 + w2)/4 ÷ sen(θ/2) antes do nó
          const ov = (e.w + o.edge.w) / 4 / Math.max(0.035, Math.sqrt(Math.max(0, 1 - dt) / 2));
          (en.mg ||= []).push({ o, sn, z: Math.min(70, Math.max(5 / Math.max(0.07, sn), ov)) + en.sd });
        }
        en.zebra = n.ve >= 3 && e.cls <= BUSWAY && !e.kind && !e.ramp && e.rank < 5 && e.len > 2 * en.sd + 16 && (n.ctl ? en.ph >= 0 : en.stop > 0 || n.r0 <= 2);
        en.xd = Math.min(en.sd + 1.7, e.len / 2);            // eixo da faixa de pedestres
        en.sl = Math.max(en.zebra ? en.sd + 4.4 : en.sd, en.yd || 0);   // linha de retenção: onde para a frente do carro
        // braço pelo qual se chega a este trecho vindo "em frente" (para enxergar quem vem mais atrás na mesma via)
        en.up = null;
        if (en.arr) { const fe = en.end === 0 ? e.enb : e.ena, fn = en.end === 0 ? e.nb : e.na; let bd = 0.7;
          for (const u of fn.e) { if (u.edge === e || !u.arr || u.edge.cls > BUSWAY) continue; const c = -(u.dx * fe.dx + u.dz * fe.dz); if (c > bd) { bd = c; en.up = u; } } }
        const off = e.ow ? 0 : e.w / 4, rx = en.dz * side, rz = -en.dx * side; // direita de quem chega ao nó
        en.inX = n.x + en.dx * en.sd + rx * off; en.inZ = n.z + en.dz * en.sd + rz * off;
        en.outX = n.x + en.dx * en.sd - rx * off; en.outZ = n.z + en.dz * en.sd - rz * off;
      });
    }
    // CONSERVAÇÃO DE FLUXO: um trecho não leva mais trânsito do que cabe adiante. `eff` = faixas que contam para
    // o volume: onde as pistas que chegam a um nó somam mais faixas do que as que saem (junção 3+3 → 3, perda de
    // faixa), cada uma fica com a sua parte da saída — e o limite sobe a via, trecho a trecho. Junção ainda perde
    // um pouco no entrelaçamento (0,85).
    // CRUZAMENTO COMPOSTO: nós sem semáforo ligados por um trecho onde não cabe um veículo entre as duas linhas de
    // retenção (lados de uma ilha, canteiro estreito) são UM cruzamento só — dividem a mesma área reservada (box),
    // para que quem atravessa um nó enxergue quem está atravessando o nó colado nele.
    const top = (n) => { while (n.cj) n = n.cj; return n; };
    for (const e of this.edges) {
      if (e.cls > BUSWAY || e.na.ve < 3 || e.nb.ve < 3 || e.na.ctl || e.nb.ctl || e.len - e.ena.sl - e.enb.sl >= 2) continue;
      const a = top(e.na), b = top(e.nb); if (a !== b) b.cj = a;
    }
    for (const n of this.nodes) if (n.cj) n.box = top(n).box;
    for (const e of this.edges) e.eff = e.nd;
    for (let pass = 0; pass < 10; pass++) for (const n of this.nodes) {
      let out = 0, inn = 0, na = 0;
      for (const en of n.e) { const g = en.edge; if (g.cls > BUSWAY) continue; if (en.dep) out += g.eff; if (en.arr) { inn += g.nd; na++; } }
      if (!(out > 0) || !(inn > out)) continue;
      const k = (na > 1 ? 0.85 : 1) * out / inn;
      for (const en of n.e) { const g = en.edge; if (en.arr && g.ow && g.cls <= BUSWAY) g.eff = Math.min(g.eff, Math.max(0.25, g.nd * k)); }
    }
  }
}
// ------------------------------------------------------------------------------------------------ caminho
/** distância do eixo até o meio da faixa (positivo = à direita de quem anda); faixa 0 = a de dentro (junto ao eixo).
 *  `cor` = moto no corredor entre as duas faixas de dentro; `mo` = desvio próprio do veículo; `side` = mão do país. */
export function laneOffset(e, lane, cor, mo, side) {
  const nd = e.nd;
  let o = e.ow ? (lane - (nd - 1) / 2) * e.lw : (lane + 0.5) * e.lwd;
  if (cor) o = e.ow ? (0.5 - (nd - 1) / 2) * e.lw : e.lwd;
  else o += mo;
  return o * side;
}

/** Movimentos possíveis ao fim do trecho `e` andando no sentido `dir`: para cada braço de saída, `cs` (1 = em
 *  frente), `ts` (0 em frente, 1 vira à direita, -1 à esquerda) e `inner` (vira para o lado de dentro da mão). */
/** Faixa de (f) em que continua quem vem pela faixa `lane` de (e) num movimento em frente: a que está no
 *  prolongamento da sua (a mais próxima de lado). Faixa não tem número, tem lugar: 1 faixa que entra no
 *  eixo de uma pista de 3 continua na do meio (alça é outro caso: entra pela faixa da ponta — CONFLUÊNCIA), e quando a pista perde faixas só a que acaba muda de lugar. */
export function throughLane(e, lane, f, side) {
  const o = laneOffset(e, lane, false, 0, side);
  let best = 0, bd = Infinity;
  for (let l = 0; l < f.nd; l++) { const d = Math.abs(laneOffset(f, l, false, 0, side) - o); if (d < bd - 0.05) { bd = d; best = l; } }
  return best;
}

export function movements(e, dir, side, ms = V_REF) {
  const n = dir > 0 ? e.nb : e.na, me = dir > 0 ? e.enb : e.ena, out = [];
  for (const en of n.e) {
    const f = en.edge;
    if (f === e || !en.dep || f.cls > BUSWAY || f.dead) continue;
    const cs = -(me.dx * en.dx + me.dz * en.dz);
    if (cs < -0.8) continue;
    const ts = cs > 0.7 ? 0 : me.dz * en.dx - me.dx * en.dz > 0 ? 1 : -1;
    const inner = ts * side < 0;
    // need = faixa em que tem de estar antes (-1: qualquer); out = faixa em que sai (-1: a que está à sua frente)
    out.push({ en, cs, ts, inner, need: ts === 0 || e.nd === 1 ? -1 : inner ? 0 : e.nd - 1, out: ts === 0 ? -1 : inner ? 0 : f.nd - 1, ra: 0, rb: 0, vc: Infinity, mer: false, div: false });
  }
  // BIFURCAÇÃO (dois ou mais braços "em frente"): um é a continuação da pista; os outros são saídas. Saída se
  // toma pela faixa do lado para onde ela vai, e a mudança de lado é uma transição longa (6 m por metro de
  // lado), não uma guinada dentro do nó.
  let main = null, nt = 0;
  for (const m of out) if (m.ts === 0) { nt++; if (!main || rankOf(m.en.edge, m.cs) > rankOf(main.en.edge, main.cs)) main = m; }
  if (nt >= 2) {
    const l0 = latAt(n, main.en, -me.dx, -me.dz);
    for (const m of out) {
      if (m.ts !== 0 || m === main) continue;
      const f = m.en.edge, sg = latAt(n, m.en, -me.dx, -me.dz) - l0 >= 0 ? 1 : -1;
      const ln = sideLane(e, sg, side); m.out = sideLane(f, sg, side); m.div = true; m.ref = main.en;
      if (e.nd > 1) m.need = ln;
    }
  }
  // CONFLUÊNCIA (outro braço também chega "em frente" para a mesma saída): quem vem pela via menor entra pela
  // faixa do lado de onde vem, com a mesma transição longa.
  for (const m of out) {
    if (m.ts !== 0 || (m !== main && nt >= 2)) continue;
    const f = m.en.edge; if (f.nd < 2 || e.nd >= f.nd) continue;
    let o = null;
    for (const a of n.e) if (a !== me && a !== m.en && a.arr && a.edge.cls <= BUSWAY && -(a.dx * m.en.dx + a.dz * m.en.dz) > 0.7 && rankOf(a.edge, 0) > rankOf(e, 0)) o = a;
    if (!o) continue;
    const sg = latAt(n, me, m.en.dx, m.en.dz) - latAt(n, o, m.en.dx, m.en.dz) >= 0 ? 1 : -1;
    m.out = sideLane(f, sg, side); m.mer = true; m.ref = o;
  }
  for (const m of out) fit(m, me, e, side, ms);
  return out;
}
/** Velocidade (m/s) de referência por classe, para quem não informa a da região. */
export const V_REF = [25, 19.4, 13.9, 13.9, 11.1, 8.3, 13.9];
const A_LAT = 2, R_MIN = 6;
/** Velocidade com que se faz uma conversão de ângulo `turn` (rad); em frente não há limite próprio. */
export function turnSpeed(turn) { return turn > 0.5 ? 3.2 + 4.5 * (1 - Math.min(1, turn / 1.6)) : Infinity; }
const vOf = (g, ms) => Math.min(ms[g.cls] || 8, g.ramp ? 12.5 : Infinity);
// CONCORDÂNCIA do movimento: o caminho dentro do nó é uma curva de raio R = v²/a (nunca menos que o raio de giro),
// tangente à faixa de chegada e à de saída; ela começa T = R·tan(θ/2) antes do ponto em que as duas faixas se
// cruzam e acaba T depois. Faixas (quase) paralelas e deslocadas de lado: transição em S de comprimento
// v·√(π·d/a). Se o trecho é curto demais para isso, a curva encolhe e a VELOCIDADE cai junto (`vc`): quem não
// tem raio passa devagar, não dá guinada.
function fit(m, me, e, side, ms) {
  const f = m.en.edge, h1x = -me.dx, h1z = -me.dz, h2x = m.en.dx, h2z = m.en.dz;
  let oa = 0, ob = 0, d = 0;
  if (m.need >= 0 || m.out >= 0 || e.nd === 1) {
    const la = m.need >= 0 ? m.need : m.ts !== 0 ? (m.inner ? 0 : e.nd - 1) : 0;
    oa = laneOffset(e, la, false, 0, side); ob = laneOffset(f, exitLane(e, la, m, side), false, 0, side);
    oa += me.so || 0; ob += m.en.so || 0;                                      // alça cujo eixo já foi levado para a faixa da ponta
  } else for (let l = 0; l < e.nd; l++) d = Math.max(d, Math.abs(laneOffset(e, l, false, 0, side) - laneOffset(f, throughLane(e, l, f, side), false, 0, side)));
  const th = Math.acos(Math.min(1, Math.max(-1, m.cs))), cr = h1x * h2z - h1z * h2x;
  const Dx = -h2z * ob + h1z * oa, Dz = h2x * ob - h1x * oa;                   // da faixa de chegada à de saída, no nó
  const v = Math.min(turnSpeed(th), vOf(e, ms), vOf(f, ms)), capA = e.len * 0.45, capB = f.len * 0.45;
  let ra = me.sd, rb = m.en.sd, vc = Infinity;
  if (Math.abs(cr) > 0.08) {
    const t = (Dx * h2z - Dz * h2x) / cr, u = (Dx * h1z - Dz * h1x) / cr, tg = Math.tan(th / 2);
    let T = Math.max(R_MIN, v * v / A_LAT) * tg;
    T = Math.max(T, ra + t, rb - u);                                           // nunca mais curta que a zona do cruzamento
    T = Math.max(0.5, Math.min(T, capA + t, capB - u));
    ra = Math.max(0.3, T - t); rb = Math.max(0.3, T + u);
    vc = Math.sqrt(A_LAT * Math.max(1.5, T / tg));
  } else d = Math.max(d, Math.abs(Dx * -h1z + Dz * h1x));
  if (d > 0.15) {
    const k = Math.sqrt(Math.PI * d / A_LAT) / 2, h = Math.min(k * v, 60);
    ra = Math.max(ra, Math.min(capA, h)); rb = Math.max(rb, Math.min(capB, h));
    vc = Math.min(vc, Math.min(ra, rb) / k);
  }
  // a curva do nó emenda dois eixos: não se passa por ela mais depressa do que a curvatura de cada um permite na ponta
  const ve = e.vk[me.end === 0 ? 0 : e.n - 1], vf = f.vk[m.en.end === 0 ? 0 : f.n - 1];
  m.ra = Math.min(ra, capA); m.rb = Math.min(rb, capB); m.vc = Math.max(2, Math.min(vc, v, ve, vf));
}
const rankOf = (g, cs) => (g.ramp ? 0 : 1000) + (BUSWAY - g.cls) * 50 + g.nd * 10 + cs;
const SL = { k: 0 };
// posição lateral (mesmo sinal do deslocamento de faixa) do braço `en` a 25 m do nó, vista no rumo (hx, hz)
function latAt(n, en, hx, hz) {
  const g = en.edge, s = Math.min(25, g.len);
  SL.k = en.end === 0 ? 0 : g.n - 2;
  const p = sample(g, en.end === 0 ? s : g.len - s, SL);
  return (p.x - n.x) * -hz + (p.z - n.z) * hx;
}
// faixa da ponta do lado sg (+1/-1, no sinal do deslocamento de faixa)
function sideLane(g, sg, side) { return sg * (laneOffset(g, g.nd - 1, false, 0, side) - laneOffset(g, 0, false, 0, side)) >= 0 ? g.nd - 1 : 0; }
/** Faixa em que sai, no trecho seguinte, quem faz o movimento `m` vindo pela faixa `lane` de (e). */
export function exitLane(e, lane, m, side) { return m.out >= 0 ? m.out : throughLane(e, lane, m.en.edge, side); }

const SC = { k: 0 };
/** Curva dentro do cruzamento (Bézier cúbica): do deslocamento `off` no fim de (e, dir) até o deslocamento `o3`
 *  no começo de (f, fdir). `la`/`lb` = comprimento antes/depois do nó (`ra`/`rb` da concordância do
 *  movimento). `ol` = inclinação lateral com que o veículo já vinha (no meio de uma troca de faixa). */
export function junctionCurve(e, dir, en, f, fdir, fen, off, ol, o3, la = 0, lb = 0) {
  const ra = Math.min(la || en.sd, e.len * 0.45), rb = Math.min(lb || fen.sd, f.len * 0.45);
  SC.k = dir > 0 ? e.n - 2 : 0;
  let p = sample(e, dir > 0 ? e.len - ra : ra, SC);
  const t0x = p.tx * dir, t0z = p.tz * dir, x0 = p.x - t0z * off * p.sc, z0 = p.z + t0x * off * p.sc, y0 = p.y;
  SC.k = fdir > 0 ? 0 : f.n - 2;
  p = sample(f, fdir > 0 ? rb : f.len - rb, SC);
  const t3x = p.tx * fdir, t3z = p.tz * fdir, x3 = p.x - t3z * o3 * p.sc, z3 = p.z + t3x * o3 * p.sc;
  const k = 0.38 * Math.hypot(x3 - x0, z3 - z0);
  const hx = t0x - t0z * ol, hz = t0z + t0x * ol, hn = Math.hypot(hx, hz);
  return { x0, z0, x1: x0 + hx / hn * k, z1: z0 + hz / hn * k, x2: x3 - t3x * k, z2: z3 - t3z * k, x3, z3, y0, y3: p.y, ra, tot: ra + rb, from: e, to: f };
}
