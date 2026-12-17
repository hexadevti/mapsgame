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
  SMP.pv = e.pv[k] * u + e.pv[k + 1] * t;
  SMP.dp = e.dp[k] * u + e.dp[k + 1] * t; SMP.dm = e.dm[k] * u + e.dm[k + 1] * t; // cota das bordas do asfalto acima do eixo (+normal / −normal)                                // fração que o ASFALTO tem ali (sem a faixa de estacionamento onde ela some)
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

function curveSpeed(e) {
  const n = e.n;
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
}

const ST = 7; // valores por ponto no pacote da rede (roads.js → packNet): x, y, z, seção, leito, caimento +, caimento −

export class Net {
  constructor(tune = () => {}) { this.tune = tune; this.P = { zebraBack: 0, sigBack: 0 }; /* recuos dos cruzamentos (painel de trânsito); quem muda chama relink() */ this.chunks = new Map(); this.edges = []; this.nodes = []; this.ctls = []; this.rails = []; this.rsrc = []; this.ver = 0; this.eid = 0; this.welds = new Map(); }

  /** Acompanha os blocos visíveis com rede (z16, e os mais grossos até o zoom mínimo da rede); devolve true se o grafo mudou. */
  sync(world, side) {
    const want = new Map(), minZ = world.opts?.lifeZ ?? 16;
    for (const c of world.visible) if (c.z >= minZ && c.net && c.net.length) want.set(c.key, c);
    let changed = false;
    for (const [k, rec] of this.chunks) if (want.get(k)?.net !== rec.net) { for (const e of rec.edges) e.dead = true; for (const e of rec.rails) e.dead = true; this.chunks.delete(k); changed = true; }
    for (const [k, c] of want) if (!this.chunks.has(k)) { const rails = [], tans = []; this.chunks.set(k, { net: c.net, edges: this.parse(c, rails, [], tans), rails, tans }); changed = true; }
    if (changed) this.relink(side);
    return changed;
  }

  parse(c, rails, stops = [], tans = []) {
    const A = c.net, ox = c.box.x0, oz = c.box.z0, S = c.box.S, pieces = [];
    for (let i = 0; i < A.length;) {
      const n = A[i];
      if (A[i + 1] === 20) { stops.push({ x: A[i + 8] + ox, z: A[i + 10] + oz }); i += 8 + n * ST; continue; }   // ponto de ônibus (ver linkStops)
      if (A[i + 1] === 21) { for (let k = 0; k < n; k++) tans.push(A[i + 8 + k * ST] + ox, A[i + 10 + k * ST] + oz); i += 8 + n * ST; continue; }   // fim do arco de meio-fio de uma esquina
      pieces.push({ n, cls: A[i + 1], lanes: A[i + 2], lw: A[i + 3], w: A[i + 4], ow: A[i + 5], kind: A[i + 6], ramp: A[i + 7], o: i + 8 });
      i += 8 + n * ST;
    }
    // nó = ponta de pedaço, ou vértice interno em comum com outro pedaço QUE SE SEPARA dele ali: a ponta de outra
    // via (entroncamento) ou uma via que cruza (rumos diferentes). Dois eixos que correm juntos não se cruzam: a
    // alça chega tangente ao eixo da via principal e os dois ficam colados por metros antes do nó de verdade —
    // cada vértice coincidente virava um cruzamento, com trechos de 20 cm entre eles, e os carros trocavam de via
    // (e de faixa) ali, aos trancos.
    const dirOf = (q, k) => { const a = q.o + Math.max(0, k - 1) * ST, b = q.o + Math.min(q.n - 1, k + 1) * ST, dx = A[b] - A[a], dz = A[b + 2] - A[a + 2], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
    const near = (o, x, z) => Math.abs(A[o] - x) < 0.35 && Math.abs(A[o + 2] - z) < 0.35;
    const grid = new Map(), cell = (x, z) => Math.floor(x * 2) * 73856 + Math.floor(z * 2);
    pieces.forEach((p, pi) => { for (let k = 0; k < p.n; k++) { const c2 = cell(A[p.o + k * ST], A[p.o + k * ST + 2]); let l = grid.get(c2); if (!l) grid.set(c2, (l = [])); l.push(pi, k); } });
    const edges = [];
    // via que dá a volta e encosta NELA MESMA (laço de uma ilha, retorno em gota): também é entroncamento — sem o
    // corte, a ponta do laço virava um toco sem saída colado na própria via, e quem entrava nele travava a ilha.
    // Só vale longe ao longo do eixo (vértices vizinhos de um canto arredondado não contam) e não no anel fechado.
    const path = (q, a, b) => { let d = 0; for (let k = Math.min(a, b); k < Math.max(a, b) && d < 3; k++) d += Math.hypot(A[q.o + k * ST + ST] - A[q.o + k * ST], A[q.o + k * ST + ST + 2] - A[q.o + k * ST + 2]); return d; };
    pieces.forEach((p, pi) => {
      const cuts = [0], pe = p.o + (p.n - 1) * ST, ring = near(p.o, A[pe], A[pe + 2]);
      for (let k = 1; k < p.n - 1; k++) {
        const x = A[p.o + k * ST], y = A[p.o + k * ST + 1], z = A[p.o + k * ST + 2]; let hit = false;
        for (let dx = -0.5; dx <= 0.5 && !hit; dx += 0.5) for (let dz = -0.5; dz <= 0.5 && !hit; dz += 0.5) {
          const l = grid.get(cell(x + dx, z + dz)); if (!l) continue;
          for (let j = 0; j < l.length; j += 2) {
            const self = l[j] === pi;
            if (self && (ring || path(p, k, l[j + 1]) < 3)) continue;
            const q = pieces[l[j]], o = q.o + l[j + 1] * ST;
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
          x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), sc: new Float32Array(n), pv: new Float32Array(n), dp: new Float32Array(n), dm: new Float32Array(n), vk: new Float32Array(n), tx: new Float32Array(n), tz: new Float32Array(n), cum: new Float32Array(n), len: 0,
          na: null, nb: null, ena: null, enb: null, q: [[], []], dead: false };
        for (let k = 0; k < n; k++) {
          const o = p.o + (k0 + k) * ST; e.x[k] = A[o] + ox; e.y[k] = A[o + 1]; e.z[k] = A[o + 2] + oz; e.sc[k] = A[o + 3] || 1; e.pv[k] = A[o + 4] || e.sc[k]; e.dp[k] = A[o + 5]; e.dm[k] = A[o + 6];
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
        curveSpeed(e);
        // ponta na divisa do bloco: a via continua no bloco vizinho (se ele não está carregado, é borda da área viva)
        const edgeOf = (k) => { const lx = e.x[k] - ox, lz = e.z[k] - oz; return lx < 0.4 || lz < 0.4 || lx > S - 0.4 || lz > S - 0.4; };
        e.openA = edgeOf(0); e.openB = edgeOf(n - 1);
        e.nd = e.ow ? e.lanes : Math.max(1, e.lanes >> 1);                // faixas por sentido
        e.lwd = e.ow ? e.lw : Math.min(e.lw, e.w / 2 / e.nd);
        // meia largura das PISTAS (onde o trânsito anda): `w` é o leito todo, com a faixa de estacionamento de cada lado
        e.th = Math.min(e.w / 2, (e.lanes * e.lw) / 2 + 0.3);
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

  // EMENDA DOS PEDAÇOS: a rede chega em pedaços por bloco, e uma via que atravessa a divisa vem cortada
  // ali. O corte não é da via: sem emendar, a divisa virava um nó de passagem, e quando caía a poucos metros de um
  // cruzamento o trecho que chega nele ficava com 4 m — a linha de retenção (que cabe em até 45% do trecho) ia
  // parar dentro da via cruzada, e sumiam a faixa de pedestres e o raio de conversão. Aqui os pedaços da mesma
  // via que se encontram sozinhos numa divisa viram UM trecho. O trecho emendado é guardado (mesmos pedaços =
  // mesmo objeto), e os veículos que estavam nos pedaços (ou numa emenda que mudou) passam para o trecho novo.
  weld() {
    const raw = [];
    for (const rec of this.chunks.values()) for (const e of rec.edges) {
      if (e.gx) { e.x.set(e.gx); e.z.set(e.gz); e.gx = e.gz = null; retan(e); }
      unround(e); e.host = null; e.hoff = 0; raw.push(e);
    }
    const grid = new Map(), cell = (x, z) => Math.floor(x) * 73856 + Math.floor(z);
    for (const e of raw) for (const end of [0, 1]) { const k = end ? e.n - 1 : 0, c = cell(e.x[k], e.z[k]); let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(e, end); }
    const next = new Map(), prev = new Map();
    for (const e of raw) {
      // (não só na divisa: o mapa também corta a mesma via no meio do quarteirão, e o efeito é o mesmo)
      const L = e.n - 1, x = e.x[L], y = e.y[L], z = e.z[L]; let cnt = 0, hit = null;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const l = grid.get(cell(x + dx, z + dz)); if (!l) continue;
        for (let i = 0; i < l.length; i += 2) {
          const g = l[i], k = l[i + 1] ? g.n - 1 : 0;
          if ((g === e && l[i + 1] === 1) || Math.abs(g.x[k] - x) > 0.4 || Math.abs(g.z[k] - z) > 0.4 || Math.abs(g.y[k] - y) > 1.5) continue;
          cnt++; if (l[i + 1] === 0 && g !== e) hit = g;
        }
      }
      if (cnt !== 1 || !hit || prev.has(hit)) continue;   // só os dois: qualquer outra ponta ali é entroncamento de verdade
      if (hit.cls !== e.cls || hit.lanes !== e.lanes || hit.ow !== e.ow || hit.kind !== e.kind || hit.ramp !== e.ramp || Math.abs(hit.w - e.w) > 0.1) continue;
      next.set(e, hit); prev.set(hit, e);
    }
    const out = [], live = new Set();
    for (const e of raw) {
      if (prev.has(e)) continue;
      if (!next.has(e)) { out.push(e); continue; }
      const ch = [e]; for (let c = e; next.has(c);) { c = next.get(c); ch.push(c); }
      const key = ch.map((c) => c.id).join('+'); let W = this.welds.get(key);
      if (!W) {
        const n = ch.reduce((a, c) => a + c.n - 1, 1);
        W = { id: this.eid++, cls: e.cls, rank: e.rank, lanes: e.lanes, lw: e.lw, w: e.w, ow: e.ow, kind: e.kind, ramp: e.ramp, n,
          x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), sc: new Float32Array(n), pv: new Float32Array(n), dp: new Float32Array(n), dm: new Float32Array(n), vk: new Float32Array(n), tx: new Float32Array(n), tz: new Float32Array(n), cum: new Float32Array(n), len: 0,
          na: null, nb: null, ena: null, enb: null, q: [[], []], dead: false, parts: [], openA: e.openA, openB: ch[ch.length - 1].openB, nd: e.nd, lwd: e.lwd, th: e.th, mx: 0, mz: 0 };
        let o = 0;
        for (const c of ch) { const k0 = o ? 1 : 0; for (let k = k0; k < c.n; k++, o++) { W.x[o] = c.x[k]; W.y[o] = c.y[k]; W.z[o] = c.z[k]; W.sc[o] = c.sc[k]; W.pv[o] = c.pv[k]; W.dp[o] = c.dp[k]; W.dm[o] = c.dm[k]; } }
        retan(W); curveSpeed(W);
        let off = 0; for (const c of ch) { W.parts.push({ e: c, off }); off += c.len; }
        this.welds.set(key, W);
      }
      unround(W); live.add(key);
      for (const p of W.parts) { p.e.host = W; p.e.hoff = p.off; }
      out.push(W);
    }
    for (const e of raw) if (prev.has(e) && !e.host) out.push(e);   // anel fechado só de pedaços: fica como veio
    // veículos: de um pedaço (posição u a partir da ponta A) para o trecho que agora o contém
    const place = (a, m, u) => {
      const T = m.host || m, uT = Math.min(T.len, Math.max(0, (m.host ? m.hoff : 0) + u));
      a.edge = T; a.s = a.dir > 0 ? uT : T.len - uT; a.k = 0; T.q[a.di].push(a);
    };
    const moved = [];
    for (const [key, W] of this.welds) {
      if (live.has(key)) continue;
      W.dead = true; this.welds.delete(key);
      for (const q of W.q) { for (const a of q) { const u = a.dir > 0 ? a.s : W.len - a.s; let p = W.parts[0]; for (const c of W.parts) if (u >= c.off) p = c; if (!p.e.dead) moved.push([a, p.e, u - p.off]); } }
      // quem estava num pedaço que saiu fica no trecho morto: a simulação tira (onRelink)
      for (const q of W.q) for (let i = q.length - 1; i >= 0; i--) if (moved.some((m) => m[0] === q[i])) q.splice(i, 1);
    }
    for (const e of raw) if (e.host) for (const q of e.q) { for (const a of q) moved.push([a, e, a.dir > 0 ? a.s : e.len - a.s]); q.length = 0; }
    for (const [a, m, u] of moved) place(a, m, u);
    return out;
  }

  // ALÇA OBRIGATÓRIA: onde uma alça sai da via antes do cruzamento e entrega na transversal depois dele, a
  // conversão direta no cruzamento fica proibida — é para isso que a alça existe (ilha de canalização: quem vai
  // virar sai antes). Para cada alça (cadeia de trechos `ramp` de S até T): segue a via de origem de S para a
  // frente e a via de destino de T para trás; se as duas se encontram num nó X, o movimento "chega pela via de
  // origem → sai pela via de destino rumo a T" em X é o que a alça substitui. Fica em `ban` do braço de chegada.
  /** PONTOS DE ÔNIBUS. O mapa dá só a posição do ponto (na calçada). Cada um é preso à via mais próxima (até 22 m;
   *  alça e túnel não têm ponto) e ao sentido de quem anda do lado da calçada em que ele está (na mão única, o
   *  sentido da via). Fica em `e.stops` = [{ u (m desde A), dir, x, z (o ponto), px, py, pz (no eixo) }]. */
  linkStops(side) {
    this.nStops = 0;
    for (const e of this.edges) e.stops = null;
    const all = []; for (const c of this.chunks.values()) if (c.stops) for (const s of c.stops) all.push(s);
    if (!all.length) return;
    const G = new Map(), C = 40, key = (i, j) => i * 73856 + j;
    for (const e of this.edges) {
      if (e.cls > BUSWAY || e.ramp || e.kind === 2) continue;
      for (let k = 0; k < e.n - 1; k++) {
        const n = Math.max(1, Math.ceil((e.cum[k + 1] - e.cum[k]) / 20));
        for (let i = 0; i <= n; i++) {
          const t = i / n, c = key(Math.floor((e.x[k] + (e.x[k + 1] - e.x[k]) * t) / C), Math.floor((e.z[k] + (e.z[k + 1] - e.z[k]) * t) / C));
          let L = G.get(c); if (!L) G.set(c, (L = []));
          if (L[L.length - 2] !== e || L[L.length - 1] !== k) L.push(e, k);
        }
      }
    }
    for (const s of all) {
      let be = null, bk = 0, bt = 0, bd = 22;
      const ci = Math.floor(s.x / C), cj = Math.floor(s.z / C);
      for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
        const L = G.get(key(i, j)); if (!L) continue;
        for (let q = 0; q < L.length; q += 2) {
          const e = L[q], k = L[q + 1], dx = e.x[k + 1] - e.x[k], dz = e.z[k + 1] - e.z[k], l2 = dx * dx + dz * dz || 1e-9;
          const t = Math.min(1, Math.max(0, ((s.x - e.x[k]) * dx + (s.z - e.z[k]) * dz) / l2)), d = Math.hypot(s.x - e.x[k] - dx * t, s.z - e.z[k] - dz * t);
          if (d < bd) { bd = d; be = e; bk = k; bt = t; }
        }
      }
      if (!be) continue;
      const e = be, dx = e.x[bk + 1] - e.x[bk], dz = e.z[bk + 1] - e.z[bk], l = Math.hypot(dx, dz) || 1;
      const px = e.x[bk] + dx * bt, pz = e.z[bk] + dz * bt, py = e.y[bk] + (e.y[bk + 1] - e.y[bk]) * bt, u = e.cum[bk] + (e.cum[bk + 1] - e.cum[bk]) * bt;
      const lat = (-(s.x - px) * dz + (s.z - pz) * dx) / l;                       // > 0: à direita de quem anda de A para B
      const dir = e.ow || (lat * side >= 0 ? 1 : -1);
      if (!e.stops) e.stops = [];
      if (e.stops.some((o) => o.dir === dir && Math.abs(o.u - u) < 20)) continue;   // o mesmo ponto mapeado duas vezes (poste e abrigo)
      e.stops.push({ u, dir, x: s.x, z: s.z, px, py, pz }); this.nStops++;
    }
  }

  rampBans() {
    const D = 400, road = (en) => en.edge.cls <= BUSWAY && !en.edge.ramp;
    const other = (en) => (en.end === 0 ? en.edge.enb : en.edge.ena), nodeOf = (en) => (en.end === 0 ? en.edge.na : en.edge.nb);
    const straight = (n, from, ok) => { // braço de (n) que continua em frente o braço `from`
      let best = null, bc = 0.7;
      for (const o of n.e) if (o !== from && road(o) && ok(o)) { const c = -(from.dx * o.dx + from.dz * o.dz); if (c > bc) { bc = c; best = o; } }
      return best;
    };
    this.nBan = 0;
    for (const S of this.nodes) {
      const outs = S.e.filter((en) => en.dep && en.edge.ramp && en.edge.cls <= BUSWAY); if (!outs.length) continue;
      const ins = S.e.filter((en) => en.arr && road(en)); if (!ins.length) continue;
      // onde a alça entrega: braços de saída (não alça) nos nós em que a cadeia de alças termina
      const ends = [], seen = new Set(), st = outs.map((en) => [en, 0]);
      while (st.length) {
        const [en, d] = st.pop(); if (seen.has(en.edge) || d + en.edge.len > 800) continue;
        seen.add(en.edge);
        const fa = other(en), T = nodeOf(fa);
        for (const o of T.e) { if (o === fa || !o.dep || o.edge.cls > BUSWAY) continue; if (o.edge.ramp) st.push([o, d + en.edge.len]); else ends.push(o); }
      }
      if (!ends.length) continue;
      for (const a of ins) {
        const X = new Map(); // nó adiante na via de origem → braço por onde se chega a ele
        for (let cur = a, n = S, d = 0; ;) {
          const o = straight(n, cur, (x) => x.dep); if (!o || (d += o.edge.len) > D) break;
          cur = other(o); n = nodeOf(cur); if (X.has(n) || n === S) break;
          X.set(n, cur);
        }
        if (!X.size) continue;
        for (const e0 of ends) {
          for (let o = e0, n = nodeOf(e0), d = 0; ;) {
            const u = straight(n, o, (x) => x.arr); if (!u || (d += u.edge.len) > D) break;
            o = other(u); n = nodeOf(o); if (n === nodeOf(e0)) break;
            const me = X.get(n);
            if (me) {
              if (me.edge !== o.edge && -(me.dx * o.dx + me.dz * o.dz) <= 0.7 && !(me.ban && me.ban.includes(o))) { (me.ban || (me.ban = [])).push(o); this.nBan++; }
              break;
            }
          }
        }
      }
    }
  }

  // ROTATÓRIA: anel pequeno e redondo de trechos (o mapa não diz que é rotatória, e muitas vezes nem que é mão
  // única: vinha como rua de mão dupla, com carro girando nos dois sentidos e cruzando por dentro). Acha-se pela
  // forma: a face da malha que fecha em até 14 trechos, com raio de 5 a 45 m, todos os pontos à mesma distância do
  // centro (±15%) e perímetro de UMA volta. Nela só se circula num sentido — anti-horário na mão direita, horário na
  // mão inglesa (ou o que o mapa já disser) — então quem entra só pode virar para um lado, e sai sempre pelo outro.
  roundabouts(edges, side) {
    const adj = new Map(), ok = (e) => e.cls < BUSWAY && e.na !== e.nb;
    for (const e of edges) if (ok(e)) for (const n of [e.na, e.nb]) { let l = adj.get(n); if (!l) adj.set(n, (l = [])); l.push(e, n === e.na ? 0 : 1); }
    for (const e0 of edges) {
      if (!ok(e0) || e0.len > 150) continue;
      for (let sense = -1; sense <= 1 && !e0.rnd; sense += 2) {
        // anda pela face: em cada nó, o braço mais para o lado de dentro
        const path = []; let e = e0, d = 1, len = 0, closed = false;
        for (let step = 0; step < 14; step++) {
          path.push(e, d); len += e.len; if (len > 290) break;
          const n = d > 0 ? e.nb : e.na, L = e.n - 1, hx = d > 0 ? e.tx[L] : -e.tx[0], hz = d > 0 ? e.tz[L] : -e.tz[0], l = adj.get(n);
          let be = null, bd = 0, ba = -Infinity;
          for (let i = 0; i < l.length; i += 2) {
            const f = l[i]; if (f === e) continue;
            const fd = l[i + 1] === 0 ? 1 : -1, K = f.n - 1, ox = fd > 0 ? f.tx[0] : -f.tx[K], oz = fd > 0 ? f.tz[0] : -f.tz[K];
            const ang = Math.atan2(hx * oz - hz * ox, hx * ox + hz * oz) * sense;
            if (ang > ba) { ba = ang; be = f; bd = fd; }
          }
          if (!be) break;
          if (be === e0) { closed = bd === 1; break; }
          if (be.rnd || path.includes(be)) break;
          e = be; d = bd;
        }
        if (!closed || len < 30) continue;
        // é um círculo?
        const px = [], pz = [];
        for (let i = 0; i < path.length; i += 2) {
          const g = path[i], gd = path[i + 1];
          for (let j = 0; j < g.n - 1; j++) {
            const a = gd > 0 ? j : g.n - 1 - j, b = gd > 0 ? j + 1 : g.n - 2 - j, m = Math.max(1, Math.ceil(Math.hypot(g.x[b] - g.x[a], g.z[b] - g.z[a]) / 4));
            for (let q = 0; q < m; q++) { px.push(g.x[a] + (g.x[b] - g.x[a]) * q / m); pz.push(g.z[a] + (g.z[b] - g.z[a]) * q / m); }
          }
        }
        const N = px.length; let cx = 0, cz = 0, A = 0, r = 0, r0 = Infinity, r1 = 0;
        for (let i = 0; i < N; i++) { cx += px[i] / N; cz += pz[i] / N; const j = (i + 1) % N; A += px[i] * pz[j] - px[j] * pz[i]; }
        for (let i = 0; i < N; i++) { const q = Math.hypot(px[i] - cx, pz[i] - cz); r += q / N; if (q < r0) r0 = q; if (q > r1) r1 = q; }
        const turns = len / (2 * Math.PI * r);
        if (r < 5 || r > 45 || (r1 - r0) / r > 0.3 || turns < 0.9 || turns > 1.2) continue;
        // sentido: o do mapa, se algum trecho já é de mão única (e nenhum outro o contradiz); senão, o da mão do país
        // (A > 0 = horário visto de cima: x para leste, z para sul)
        let k = 0, bad = false;
        for (let i = 0; i < path.length; i += 2) { const o = path[i].ow * path[i + 1]; if (o) { if (k && o !== k) bad = true; k = o; } }
        if (bad) continue;
        if (!k) k = A * side > 0 ? -1 : 1;
        for (let i = 0; i < path.length; i += 2) {
          const g = path[i], gd = path[i + 1];
          g.rnd = true; g.ow0 = g.ow; g.nd0 = g.nd; g.lwd0 = g.lwd;
          if (!g.ow) g.ow = gd * k;                                         // as faixas ficam as que tinha por sentido: rua de mão dupla comum vira anel de UMA faixa
          g.na.rnd = g.nb.rnd = true;
        }
      }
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
    // TRECHO MAIS CURTO QUE UMA FAIXA NÃO É VIA: suas duas pontas são o MESMO entroncamento. A alça que chega
    // tangente à pista numa curva encosta no eixo dela por um ou dois metros antes da ponta; cada vértice colado
    // virava um nó, com pedaços de 0,5–2 m entre eles — um deles um "resto de alça" que saía da pista principal e
    // voltava com dê a preferência: o fluxo da preferencial freava e dava a vez dentro da própria pista.
    const welded = this.weld(), root = (n) => { while (n.to) n = n.to; return n; };
    for (const e of welded) {
      if (e.gx) { e.x.set(e.gx); e.z.set(e.gz); e.gx = e.gz = null; retan(e); }   // eixo como veio do mapa (ver "alças" abaixo)
      const L = e.n - 1;
      e.na = nodeAt(e.x[0], e.y[0], e.z[0]); e.nb = nodeAt(e.x[L], e.y[L], e.z[L]);
      if (e.len < 3) { const a = root(e.na), b = root(e.nb); if (a !== b) b.to = a; }
    }
    this.nodes = this.nodes.filter((n) => !n.to); this.nodes.forEach((n, i) => { n.id = i; });
    for (const e of welded) { e.na = root(e.na); e.nb = root(e.nb); }
    this.roundabouts(welded, side);
    for (const e of welded) {
      e.ena = e.enb = null;
      const L = e.n - 1;
      e.na = root(e.na); e.nb = root(e.nb);
      // pedaço de centímetros cujas duas pontas caem no MESMO nó (vértices colados de um canto arredondado): não é
      // via, é ruído — como braço, entrava e saía do próprio nó e travava o cruzamento
      if (e.na === e.nb) continue;
      this.edges.push(e);
      // braço: direção para fora do nó; `arr` = dá para chegar ao nó por aqui; `dep` = dá para sair
      e.ena = { edge: e, end: 0, dx: e.tx[0], dz: e.tz[0], arr: e.ow !== 1, dep: e.ow !== -1, ph: -2, stop: 0, axis: 0, sd: 2 };
      e.enb = { edge: e, end: 1, dx: -e.tx[L], dz: -e.tz[L], arr: e.ow !== -1, dep: e.ow !== 1, ph: -2, stop: 0, axis: 0, sd: 2 };
      e.na.e.push(e.ena); e.nb.e.push(e.enb);
    }
    this.rampBans();
    this.linkStops(side);
    // VIA SEM SAÍDA: entrar num trecho num sentido é entrar em via sem saída (`cul`, no braço por onde se ENTRA)
    // quando, do outro lado, não há para onde seguir — não é a borda do mapa e toda continuação permitida (mão,
    // conversões; o retorno não conta) é ela mesma sem saída. Repete até não mudar: pega o fundo da rua, a rua
    // com travessas, a vila, e também a mão única que só desemboca numa delas. Sair de lá é sempre permitido.
    {
      const isOpen = (n) => n.e.length === 1 && (n.e[0].end === 0 ? n.e[0].edge.openA : n.e[0].edge.openB);
      for (let pass = 0, ch = true; ch && pass < 60; pass++) {
        ch = false;
        for (const f of this.edges) {
          if (f.cls > BUSWAY) continue;
          for (let d = 1; d >= -1; d -= 2) {
            const x = d > 0 ? f.ena : f.enb;
            if (x.cul || !x.dep || isOpen(d > 0 ? f.nb : f.na)) continue;
            let out = false; for (const m of movements(f, d, side)) if (!m.en.cul) { out = true; break; }
            if (!out) { x.cul = true; ch = true; }
          }
        }
      }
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
      if (!bad && !n.rnd && arr0 && arr1 && ((r0 >= 3 && r1 >= 2) || (r0 >= 4 && r1 >= 1 && hash2(Math.round(n.x), Math.round(n.z)) < 0.4))) sigNodes.push(n);
      else {
        // PARE / preferência só existe onde há com quem cruzar: alguém CHEGA pela via principal. Numa saída (a via
        // principal do nó é uma alça ou pista que só SAI dele) não há fluxo a esperar: ninguém para ali.
        if (arr0) for (const en of ve) if (en.axis && en.arr && en.edge.rank < r0) en.stop = en.edge.ramp ? 2 : 1; // 1 = PARE, 2 = dê a preferência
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
    // ROTATÓRIA: a preferência é de quem já circula nela (CTB art. 29, III, b) — todo braço que entra dá a preferência
    for (const n of this.nodes) if (n.rnd) for (const en of n.e) en.stop = en.arr && !en.edge.rnd && en.edge.cls <= BUSWAY ? 2 : 0;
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
    // FAIXA DE PEDESTRES (CTB / MBST vol. IV): atravessa a pista do braço onde ela já é só dela — depois da borda
    // de TODA outra pista que chega ao nó, pelo ângulo real entre as duas (em cruzamento oblíquo ou em "Y" a borda
    // da outra pista fica bem mais longe que meia largura) — e o trecho tem de comportar, de ponta a ponta, as
    // faixas, as linhas de retenção e um carro entre elas. Assim ela nunca cai dentro de outra pista, sobre a ilha
    // ou a calçada entre dois braços, nem sobre a faixa de outro braço ou da outra ponta do mesmo trecho.
    const zb = +this.P.zebraBack || 0, ZMAX = 22, ZB0 = 1.5;                   // ZB0: recuo fixo da faixa além do mínimo geométrico
    const chord = (en) => {                                                    // rumo do braço nos primeiros metros (o 1º segmento pode ser ruído)
      const e = en.edge, d = Math.min(12, e.len * 0.5), s = en.end === 0 ? d : e.len - d; let k = 0;
      while (k < e.n - 2 && e.cum[k + 1] < s) k++;
      const t = Math.min(1, Math.max(0, (s - e.cum[k]) / (e.cum[k + 1] - e.cum[k] || 1))), L = en.end === 0 ? 0 : e.n - 1;
      const x = e.x[k] + (e.x[k + 1] - e.x[k]) * t - e.x[L], z = e.z[k] + (e.z[k + 1] - e.z[k]) * t - e.z[L], l = Math.hypot(x, z) || 1;
      return [x / l, z / l];
    };
    // FIM DO ARCO DE MEIO-FIO (roads.js, cantos dos cruzamentos): distância, pelo eixo do braço, do nó até o último
    // ponto de tangência dos arcos das esquinas na borda deste braço. Antes dele a borda é curva (o canto do
    // cruzamento): ali não vai faixa de pedestres, nem retenção, nem o poste do semáforo ou da placa.
    const TG = 16, tg = new Map();
    for (const rec of this.chunks.values()) if (rec.tans) for (let i = 0; i < rec.tans.length; i += 2) {
      const x = rec.tans[i], z = rec.tans[i + 1], k = Math.floor(x / TG) * 65536 + Math.floor(z / TG); let l = tg.get(k); if (!l) tg.set(k, (l = [])); l.push(x, z);
    }
    const curbEnd = (n, en) => {
      const e = en.edge, h = e.w / 2, lim = Math.min(40, e.len * 0.5); let best = 0;
      const gx = Math.floor(n.x / TG), gz = Math.floor(n.z / TG), R = Math.ceil(lim / TG) + 1;
      for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) { const l = tg.get((gx + i) * 65536 + gz + j); if (l) for (let q = 0; q < l.length; q += 2) {
        const x = l[q], z = l[q + 1]; if (Math.hypot(x - n.x, z - n.z) > lim + h + 2) continue;
        // ponto mais perto no eixo do braço (até `lim` m do nó): a tangência é da borda DELE se fica a ~meia largura do eixo
        let bd = Infinity, bu = 0, acc = 0;
        for (let k = 0; k < e.n - 1 && acc < lim; k++) {
          const a = en.end === 0 ? k : e.n - 1 - k, b = en.end === 0 ? k + 1 : e.n - 2 - k, dx = e.x[b] - e.x[a], dz = e.z[b] - e.z[a], L = Math.hypot(dx, dz) || 1e-6;
          const t = Math.min(1, Math.max(0, ((x - e.x[a]) * dx + (z - e.z[a]) * dz) / (L * L))), d = Math.hypot(x - e.x[a] - dx * t, z - e.z[a] - dz * t);
          if (d < bd) { bd = d; bu = acc + L * t; } acc += L;
        }
        const hp = h * (e.pv[en.end === 0 ? 0 : e.n - 1] || 1);
        if (bu > 0.5 && bu < lim && bd > hp * 0.5 - 0.5 && bd < h + 1.5) best = Math.max(best, bu);
      } }
      return best;
    };
    for (const n of this.nodes) {
      for (const en of n.e) en.ang = Math.atan2(en.dz, en.dx);
      n.e.sort((a, b) => a.ang - b.ang);
      const ve = n.e.filter((en) => en.edge.cls <= BUSWAY), dir = new Map(ve.map((en) => [en, chord(en)]));
      for (const en of n.e) {
        const e = en.edge;
        en.zebra = n.ve >= 3 && e.cls <= BUSWAY && !e.kind && !e.ramp && e.rank < 5 && (n.ctl ? en.ph >= 0 : en.stop > 0 || n.r0 <= 2);
        en.xd = en.sd; en.cd = n.ve >= 3 && e.cls <= BUSWAY ? curbEnd(n, en) : 0;
        if (!en.zebra) continue;
        // distância ao nó a partir da qual a pista deste braço (meia largura h) não toca a de outro braço: a borda do
        // lado do outro braço, a h do eixo, sai da pista dele (meia largura ho, +1,2 m de folga) em (ho + 1,2 + h·cosθ) / senθ
        // …e nunca sobre o arco de meio-fio da esquina: a faixa começa onde a borda já é reta (en.cd)
        // …e atrás do poste do semáforo / da placa, que fica logo depois do arco (cd + 0,6): a borda da faixa a ≥ 1,5 m dele
        const [ax, az] = dir.get(en), h = e.w / 2; let zc = Math.max(en.sd, en.cd + 2.1);
        for (const o of ve) {
          if (o === en) continue;
          const [bx, bz] = dir.get(o), c = ax * bx + az * bz; if (c < -0.87) continue;   // a mesma via seguindo em frente
          zc = Math.max(zc, (o.edge.w / 2 + 1.2 + h * c) / Math.max(0.05, Math.sqrt(Math.max(0, 1 - c * c))));
        }
        if (zc > ZMAX) { en.zebra = false; continue; }                         // braços quase paralelos / pista duplicada: não há onde pôr
        const zd = zb > 0 ? Math.min(zb, Math.max(0, e.len * 0.45 - zc - 4.4)) : Math.max(-1.5, zb);   // o que cabe do recuo pedido
        en.xd = zc + 1.7 + ZB0 + zd;                                           // eixo da faixa (ela ocupa xd ± 1,5 m), recuada da esquina
      }
    }
    // o trecho reparte o comprimento entre as duas pontas: faixa + retenção (xd + 3,2) ou só a retenção (sd), e um
    // carro (6 m) entre elas. Não cabe: sai a faixa da ponta menos importante (sem semáforo, via menor), e se ainda
    // não couber, a outra também
    const occ = (en) => (en.zebra ? en.xd + 3.2 : en.edge.na === en.edge.nb ? 0 : (en.end === 0 ? en.edge.na : en.edge.nb).ve >= 3 ? en.sd : 0);
    for (const e of this.edges) {
      const a = e.ena, b = e.enb;
      while ((a.zebra || b.zebra) && occ(a) + occ(b) + 6 > e.len) {
        if (!(a.zebra && b.zebra)) { (a.zebra ? a : b).zebra = false; break; }
        const pa = (e.na.ctl ? 100 : 0) + e.na.r0, pb = (e.nb.ctl ? 100 : 0) + e.nb.r0;
        (pa > pb || (pa === pb && a.xd <= b.xd) ? b : a).zebra = false;
      }
    }
    // nós próximos (cruzamentos a poucos metros, em ângulo): uma faixa nunca sobre outra — fica a do nó mais
    // importante (com semáforo, via maior), e entre iguais a mais perto do seu nó
    {
      const Z = [], ag = { k: 0 }, prio = (en) => ((en.end === 0 ? en.edge.na : en.edge.nb).ctl ? 100 : 0) + (en.end === 0 ? en.edge.na : en.edge.nb).r0;
      for (const e of this.edges) for (const en of [e.ena, e.enb]) {
        if (!en.zebra) continue;
        const p = sample(e, en.end === 0 ? en.xd : e.len - en.xd, ag), h = (e.w / 2) * (p.pv || 1), C = [];
        for (const [c, s] of [[-h, -1.5], [h, -1.5], [h, 1.5], [-h, 1.5]]) C.push([p.x - p.tz * c + p.tx * s, p.z + p.tx * c + p.tz * s]);
        Z.push({ en, C, x: p.x, z: p.z, r: Math.hypot(h, 1.5), p: prio(en) });
      }
      const sep = (A, B) => { for (const P of [A, B]) for (let i = 0; i < 4; i++) {
        const a = P[i], b = P[(i + 1) % 4], ax = a[1] - b[1], az = b[0] - a[0]; let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (const q of A) { const d = q[0] * ax + q[1] * az; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
        for (const q of B) { const d = q[0] * ax + q[1] * az; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
        if (a1 <= b0 || b1 <= a0) return true;
      } return false; };
      Z.sort((a, b) => b.p - a.p || a.en.xd - b.en.xd);
      const grid = new Map(), G = 32;
      for (const z of Z) {
        const gx = Math.floor(z.x / G), gz = Math.floor(z.z / G); let hit = false;
        for (let i = -1; i <= 1 && !hit; i++) for (let j = -1; j <= 1 && !hit; j++) for (const o of grid.get((gx + i) * 65536 + gz + j) || [])
          if (Math.hypot(o.x - z.x, o.z - z.z) < o.r + z.r && !sep(o.C, z.C)) { hit = true; break; }
        if (hit) { z.en.zebra = false; continue; }
        const k = gx * 65536 + gz; let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(z);
      }
    }
    // linha de retenção; pontos de entrada e de saída de cada braço na área do cruzamento (conflito entre movimentos)
    for (const n of this.nodes) {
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
        // recuos configuráveis: zb afasta a faixa de pedestres da via cruzada; sb afasta a retenção (e o semáforo)
        // da faixa, só nos braços com semáforo. O trecho curto limita os dois, e a retenção nunca fica sobre a faixa.
        const sb = n.ctl && en.ph >= 0 ? +this.P.sigBack || 0 : 0;
        if (!en.zebra) en.xd = en.sd;                         // eixo da faixa de pedestres (calculado acima)
        // sem faixa de pedestres, a retenção do semáforo também fica atrás do poste (que está logo depois do arco)
        const base = en.zebra ? en.xd + 2.7 : n.ctl && en.ph >= 0 ? Math.max(en.sd + 1.5, (en.cd || 0) + 2.5) : Math.max(en.sd, en.cd || 0), lim = Math.max(base, e.len * 0.45);
        en.sl = Math.max(Math.min(base + sb, lim), en.zebra ? en.xd + 1.9 : Math.min(en.sd, 2), en.yd || 0);   // linha de retenção: onde para a frente do carro
        // braço pelo qual se chega a este trecho vindo "em frente" (para enxergar quem vem mais atrás na mesma via)
        en.up = null;
        if (en.arr) { const fe = en.end === 0 ? e.enb : e.ena, fn = en.end === 0 ? e.nb : e.na; let bd = 0.7;
          for (const u of fn.e) { if (u.edge === e || !u.arr || u.edge.cls > BUSWAY) continue; const c = -(u.dx * fe.dx + u.dz * fe.dz); if (c > bd) { bd = c; en.up = u; } } }
        const off = e.ow ? 0 : e.th / 2, rx = en.dz * side, rz = -en.dx * side; // direita de quem chega ao nó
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

// desfaz a rotatória achada na ligação anterior (o trecho volta a ser como veio do mapa; relink acha de novo)
const unround = (e) => { if (e.rnd) { e.ow = e.ow0; e.nd = e.nd0; e.lwd = e.lwd0; e.rnd = false; } };

export function movements(e, dir, side, ms = V_REF) {
  const n = dir > 0 ? e.nb : e.na, me = dir > 0 ? e.enb : e.ena, out = [];
  for (const en of n.e) {
    const f = en.edge;
    if (f === e || !en.dep || f.cls > BUSWAY || f.dead) continue;
    if (me.ban && me.ban.includes(en)) continue;   // há uma alça para essa conversão: é por ela (ver rampBans)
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
/** cota da SUPERFÍCIE do asfalto a `o` m do eixo (o > 0 para o lado +normal, (−tz, tx) do trecho), no ponto `p`
 *  de sample(e, …): a seção é a reta do eixo até cada borda (dp/dm, ver packNet em roads.js), a mesma que a pista
 *  desenhada usa. Com a seção inclinada (até 8 %) a faixa de baixo fica até ~0,25 m abaixo do eixo: quem andasse na
 *  cota do eixo enterrava a roda de um lado e flutuava do outro. */
export function surfY(e, p, o) {
  const hb = (e.w / 2) * (p.pv || 1) || 1, d = o >= 0 ? p.dp : p.dm;
  return p.y + (d || 0) * Math.min(1, Math.abs(o) / hb);
}
/** inclinação lateral da superfície ali (m de subida por m para o lado +normal), no mesmo `o` de surfY */
export function surfK(e, p, o) {
  const hb = (e.w / 2) * (p.pv || 1) || 1;
  return Math.abs(o) > hb ? 0 : o >= 0 ? (p.dp || 0) / hb : -(p.dm || 0) / hb;
}
export function junctionCurve(e, dir, en, f, fdir, fen, off, ol, o3, la = 0, lb = 0) {
  const ra = Math.min(la || en.sd, e.len * 0.45), rb = Math.min(lb || fen.sd, f.len * 0.45);
  SC.k = dir > 0 ? e.n - 2 : 0;
  let p = sample(e, dir > 0 ? e.len - ra : ra, SC);
  const t0x = p.tx * dir, t0z = p.tz * dir, x0 = p.x - t0z * off * p.sc, z0 = p.z + t0x * off * p.sc, y0 = surfY(e, p, dir * off * p.sc), c0 = -dir * surfK(e, p, dir * off * p.sc);
  SC.k = fdir > 0 ? 0 : f.n - 2;
  p = sample(f, fdir > 0 ? rb : f.len - rb, SC);
  const t3x = p.tx * fdir, t3z = p.tz * fdir, x3 = p.x - t3z * o3 * p.sc, z3 = p.z + t3x * o3 * p.sc, y3 = surfY(f, p, fdir * o3 * p.sc), c3 = -fdir * surfK(f, p, fdir * o3 * p.sc);
  const hx = t0x - t0z * ol, hz = t0z + t0x * ol, hn = Math.hypot(hx, hz);
  const k = bezK(hx / hn, hz / hn, t3x, t3z, Math.hypot(x3 - x0, z3 - z0));
  return bezPrep({ x0, z0, x1: x0 + hx / hn * k, z1: z0 + hz / hn * k, x2: x3 - t3x * k, z2: z3 - t3z * k, x3, z3, y0, y3, c0, c3, ra, tot: ra + rb, from: e, to: f });
}

// ---- andar sobre a curva (cv: pontas x0/z0, x3/z3 e alças x1/z1, x2/z2 — ver CURVA DE TRANSIÇÃO abaixo; tot = metros de rua que o veículo anda enquanto está nela)
// O veículo anda `tot` metros pela conta da simulação (fila, distância, freio), mas a Bézier tem outro comprimento (lb)
// e o parâmetro dela NÃO é proporcional ao arco: avançar o parâmetro junto com a distância andada faz a velocidade
// aparente saltar ao entrar e ao sair da curva e oscilar dentro dela — o tranco que se vê em toda conversão. Aqui a
// posição é achada pelo ARCO: a fração andada σ vira comprimento de arco
//     arco(σ) = lb·σ + (tot − lb)·(σ − h(σ)),   h(σ) = 3σ² − 2σ³
// que começa e termina com a velocidade de verdade (d arco / d andado = 1 nas pontas: emenda sem salto com a faixa
// antes e depois) e soma exatamente lb — a diferença de comprimento vira uma variação suave no meio da curva.
// Curva bem mais curta que o andado (conversão pela faixa de dentro): o meio iria a ~0 (parada aparente); aí a
// compensação é só parcial (β < 1) — o meio não passa de 60 % da velocidade proporcional, e as pontas aceitam um
// pequeno salto no lugar disso:  arco(σ) = lb·σ + β·(tot − lb)·(σ − h(σ)).
//
// CURVA DE TRANSIÇÃO. Rua de verdade não emenda reta com arco direto: no meio há a espiral (clotoide), em que a
// curvatura cresce aos poucos de 0 — o motorista gira o volante devagar, sem tranco. A Bézier cúbica emendava a
// faixa (curvatura 0) com curvatura já cheia na ponta: o rumo do carro mudava de ritmo de uma vez ao entrar e ao
// sair de toda conversão. Aqui a curva é uma Bézier QUÍNTICA cujos três primeiros pontos (e os três últimos) ficam
// sobre a tangente da faixa: curvatura 0 nas duas pontas, contínua no meio (G2 com a faixa, como a clotoide).
//   Q0 = P0, Q1 = P0 + 0,2·(A1 − P0), Q2 = A1, Q3 = A2, Q4 = P3 + 0,2·(A2 − P3), Q5 = P3
// (A1, A2 = as alças x1/z1, x2/z2 da curva). Com a alça de bezK, o pico de curvatura fica em ~1,04/R do arco de
// raio R que a concordância do nó supõe (fit, vc) para qualquer ângulo — a cúbica ia de 1,07/R a 2/R.
const BZN = 32, BZ = { x: 0, z: 0 };
function bezPt(c, u) {
  const w = 1 - u, u2 = u * u, w2 = w * w, b0 = w2 * w2 * w, b1 = 5 * w2 * w2 * u, b2 = 10 * w2 * w * u2, b3 = 10 * w2 * u2 * u, b4 = 5 * w * u2 * u2, b5 = u2 * u2 * u;
  const q1x = c.x0 + 0.2 * (c.x1 - c.x0), q1z = c.z0 + 0.2 * (c.z1 - c.z0), q4x = c.x3 + 0.2 * (c.x2 - c.x3), q4z = c.z3 + 0.2 * (c.z2 - c.z3);
  BZ.x = b0 * c.x0 + b1 * q1x + b2 * c.x1 + b3 * c.x2 + b4 * q4x + b5 * c.x3; BZ.z = b0 * c.z0 + b1 * q1z + b2 * c.z1 + b3 * c.z2 + b4 * q4z + b5 * c.z3;
  return BZ;
}
/** comprimento da alça (x1/z1 a partir de P0, x2/z2 a partir de P3) para rumos unitários t0 (saída) e t3 (chegada)
 *  e corda `ch`: a que dá o menor pico de curvatura da quíntica para aquele ângulo de conversão */
export function bezK(t0x, t0z, t3x, t3z, ch) {
  const th = Math.acos(Math.max(-1, Math.min(1, t0x * t3x + t0z * t3z)));
  return Math.min(0.42, 0.38 + 0.012 * th * th * th) * ch;   // conversão fechada: alça mais longa abriria a curva para fora da pista estreita
}
/** tabela de comprimento de arco da curva (cv.lut, cv.lb); devolve a própria curva */
export function bezPrep(c) {
  const L = c.lut = new Float32Array(BZN + 1); let px = c.x0, pz = c.z0, s = 0;
  for (let i = 1; i <= BZN; i++) { const q = bezPt(c, i / BZN); s += Math.hypot(q.x - px, q.z - pz); px = q.x; pz = q.z; L[i] = s; }
  c.lb = s; return c;
}
/** ponto da curva depois de andada a fração `sg` (0..1) dos `tot` metros dela: { x, z } (objeto reaproveitado) */
export function bezAt(c, sg) {
  if (!c.lut) bezPrep(c);
  const L = c.lut, lb = c.lb, tot = c.tot;
  sg = sg < 0 ? 0 : sg > 1 ? 1 : sg;
  const h = sg * sg * (3 - 2 * sg), be = lb < tot ? Math.min(1, 0.8 * lb / (tot - lb)) : 1, s = lb * sg + be * (tot - lb) * (sg - h);
  let i = Math.min(BZN - 1, Math.floor(sg * BZN));
  while (i > 0 && L[i] > s) i--;
  while (i < BZN - 1 && L[i + 1] < s) i++;
  const d = L[i + 1] - L[i];
  return bezPt(c, (i + (d > 1e-9 ? Math.min(1, Math.max(0, (s - L[i]) / d)) : 0)) / BZN);
}
