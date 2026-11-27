// Ruas realistas (camada "Ruas realistas"): asfalto low-poly com sinalização horizontal, pontes e viadutos
// com laje, guarda-corpo e pilares, rampas de acesso com muro de arrimo e túneis com trincheira, emboque e
// interior escuro. Roda dentro do worker.
//
// O perfil vertical é calculado UMA vez por tile vetorial (z14), em coordenadas do tile: os 16 blocos z16
// dentro dele usam o mesmo perfil, então pontes e rampas concordam nas emendas entre blocos.
//
// Regras (dados ambíguos → solução conservadora):
//  - ponte: altura livre pelo que ela cruza (via/trilho embaixo: 6,2 m × layer; rio/canal 4,5 m; córrego 2,2 m;
//    nada identificado: 3 m). Em vale fundo o tabuleiro vai reto de margem a margem (sem subir).
//  - as vias ligadas às pontas de uma ponte/túnel sobem/descem com rampa de 7% (trilhos 3,5%), pelo grafo.
//  - túnel: só vias de verdade (não serviço/trilha) com 30 m ou mais; o resto continua de fora, como antes.
//  - a trincheira do túnel abre um furo no chão (alfa da textura) que as paredes de contenção fecham.

const DENS = 8;          // m entre pontos ao longo das vias
const RAMP_ROAD = 0.07, RAMP_RAIL = 0.035;
const DECK_T = 1.1;      // espessura da laje
const PAR_H = 0.95, PAR_W = 0.3; // guarda-corpo
const TUN_D = 7.5;       // profundidade do greide dentro do túnel
const TUN_CL = 5.6;      // altura do teto do túnel
const PIER_STEP = 30;

export const STYLE = {
  motorway: { w: 11, rank: 6, col: '#6c6d70' },
  trunk: { w: 10.5, rank: 5, col: '#6e6f72' },
  primary: { w: 10, rank: 4, col: '#717275' },
  secondary: { w: 9, rank: 3, col: '#747578' },
  tertiary: { w: 8, rank: 2, col: '#77787a' },
  minor: { w: 6.5, rank: 1, col: '#7c7c7d' },
  busway: { w: 6.5, rank: 1, col: '#88888a' },
  service: { w: 4, rank: 0, col: '#828283' },
  track: { w: 3, rank: 0, col: '#a99b7f' },
  pedestrian: { w: 5, rank: 0, col: '#bdb6a8' },
  rail: { w: 3.4, rank: -1, col: '#8e8881', rail: true },
};
const TUNNEL_OK = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'busway', 'rail']);
const C = {
  white: '#eeebe2', yellow: '#e2b93b', steel: '#55524e',
  concrete: '#bdb9b0', concreteDark: '#8f8c86', pier: '#aaa69e', retain: '#b3aea4',
  tunRoad: '#3d3f42', tunWall: '#3b3c3e', tunCeil: '#2c2d2f', portal: '#a29e96',
};

export function classify(p) {
  let key = p.class;
  if (key === 'path') key = p.subclass === 'pedestrian' ? 'pedestrian' : null;
  if (key === 'transit') key = 'rail';
  return key && STYLE[key] ? key : null;
}

// ---------------------------------------------------------------- modelo por tile (coordenadas do tile)
const models = new Map();
/**
 * getTiles: async () => [{dx, dy, layers}] (central + 8 vizinhos);
 * makeG: async () => (u, v) => altura do relevo (m) em unidades do tile vetorial central (vale fora dele também).
 */
export function roadModel(key, getTiles, mRaw, makeG) {
  let p = models.get(key);
  if (!p) {
    p = Promise.all([getTiles(), makeG()]).then(([tiles, G]) => buildModel(tiles, G, mRaw));
    p.catch(() => models.delete(key));
    models.set(key, p);
    while (models.size > 4) models.delete(models.keys().next().value);
  }
  return p;
}

// tiles: [{ dx, dy, layers }] — o tile central (0,0) e os 8 vizinhos. Cada tile entra recortado na própria
// área (sem a margem do MVT, que duplicaria vias) e deslocado para as coordenadas do central: as vias que
// cruzam a divisa viram pedaços que se encontram no mesmo ponto, e o grafo/rampas/pontes atravessam a divisa.
function buildModel(tiles, G, mRaw) {
  const T0 = tiles.find((t) => t.dx === 0 && t.dy === 0)?.layers.transportation;
  if (!T0) return { ext: 4096, lines: [] };
  const ext = T0.extent;
  const lines = [];
  let seq = 0;
  for (const { dx, dy, layers } of tiles) {
    const T = layers.transportation;
    if (!T) continue;
    const sc = ext / T.extent, ox = dx * ext, oy = dy * ext;
    for (const ft of T.features) {
      if (ft.type !== 2) continue;
      const p = ft.props, key = classify(p);
      if (!key) continue;
      const st = STYLE[key];
      const bridge = p.brunnel === 'bridge';
      let tun = p.brunnel === 'tunnel';
      for (const r0 of ft.geom) {
        if (r0.length < 2) continue;
        const rs = r0.map((q) => [q[0] * sc + ox, q[1] * sc + oy]);
        let Lfull = 0;
        for (let k = 1; k < rs.length; k++) Lfull += Math.hypot(rs[k][0] - rs[k - 1][0], rs[k][1] - rs[k - 1][1]) * mRaw;
        // passagem curta (ou de serviço) marcada como túnel: segue no nível do chão, sem buraco na via
        const tunHere = tun && TUNNEL_OK.has(key) && Lfull >= 30;
        for (const r of clipBox(rs, ox, oy, ox + ext, oy + ext)) {
          let L = 0;
          for (let k = 1; k < r.length; k++) L += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
          if (L < 0.5) continue;
          // tom estável: depende da posição, não da ordem (igual nos modelos dos tiles vizinhos)
          const h = Math.sin(Math.round(r[0][0] + r[r.length - 1][0]) * 12.9898 + Math.round(r[0][1] + r[r.length - 1][1]) * 78.233) * 43758.5453;
          lines.push({
            key, st, p, raw: r, L, kind: bridge ? 'bridge' : tunHere ? 'tunnel' : null, fam: st.rail ? 1 : 0,
            layer: Number(p.layer) || 0, w: st.w * (p.ramp ? 0.65 : 1), tone: 0.93 + 0.12 * ((h % 1 + 1) % 1), seq: seq++, org: [ox, oy],
          });
        }
      }
    }
  }

  // solda nas divisas: a mesma via recortada em dois tiles vizinhos cruza a divisa em pontos levemente
  // diferentes (cada tile tem a sua geometria quantizada). Junta cada ponta de um lado com a mais próxima do
  // outro lado (mesma família, até ~1 m) no ponto médio — senão a ponte/rampa vira dois pedaços sem ligação.
  {
    const ends = new Map();
    for (const ln of lines) for (const q of [ln.raw[0], ln.raw[ln.raw.length - 1]]) for (const ax of [0, 1]) {
      const v = q[ax] / ext;
      if (v !== Math.round(v)) continue;
      const k = `${ax}:${v}:${ln.fam}`;
      let l = ends.get(k);
      if (!l) ends.set(k, (l = []));
      l.push({ q, ax, a: q[1 - ax], side: q[ax] === ln.org[ax] ? 1 : 0 });
    }
    for (const l of ends.values()) {
      const s0 = l.filter((e) => e.side === 0), s1 = l.filter((e) => e.side === 1), used = new Set();
      for (const e of s0) {
        let best = null, bd = 2;
        for (const f of s1) if (!used.has(f) && Math.abs(f.a - e.a) < bd) { bd = Math.abs(f.a - e.a); best = f; }
        if (!best) continue;
        used.add(best);
        const m = (e.a + best.a) / 2;
        e.q[1 - e.ax] = m; best.q[1 - best.ax] = m;
      }
    }
  }

  const ck = (q) => Math.round((q[0] + 8192) * 16) * 524288 + Math.round((q[1] + 8192) * 16);
  // saídas/entradas de alça e viaduto: o ramo sai tangente à via principal (curva de saída), em vez de um bico
  {
    const arms = new Map(), deg1 = new Map();
    const dirAt = (r, k, s) => {
      const want = 10 / mRaw, A = r[k];
      let i = k, B = A;
      while (i + s >= 0 && i + s < r.length) { i += s; B = r[i]; if (Math.hypot(B[0] - A[0], B[1] - A[1]) >= want) break; }
      const dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    };
    const add = (k, o) => { let l = arms.get(k); if (!l) arms.set(k, (l = [])); l.push(o); };
    for (const ln of lines) {
      const r = ln.raw;
      add(ck(r[0]), { ln, end: 0, d: dirAt(r, 0, 1) }); add(ck(r[r.length - 1]), { ln, end: 1, d: dirAt(r, r.length - 1, -1) });
      for (let k = 1; k < r.length - 1; k++) deg1.set(ck(r[k]), (deg1.get(ck(r[k])) || 0) + 1);
    }
    for (const ln of lines) {
      const r = ln.raw;
      for (let k = 1; k < r.length - 1; k++) {
        const key = ck(r[k]);
        if (arms.has(key)) { add(key, { ln, end: null, d: dirAt(r, k, 1) }); add(key, { ln, end: null, d: dirAt(r, k, -1) }); }
      }
    }
    const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    const reshape = [];
    for (const [key, A] of arms) {
      if (A.length !== 3 || A.some((a) => a.ln.st.rail)) continue;
      let best = null;
      for (let i = 0; i < 3; i++) {
        const t1 = A[(i + 1) % 3], t2 = A[(i + 2) % 3], th = ang(t1.d, t2.d);
        if (th > 2.6 && (!best || th > best.th)) best = { th, b: A[i], t1, t2 };
      }
      if (!best || best.b.end === null) continue;
      const { b, t1, t2 } = best;
      const elevated = b.ln.kind === 'bridge' || t1.ln.kind === 'bridge' || t2.ln.kind === 'bridge';
      if (!b.ln.p.ramp && !elevated) continue; // ruas comuns da cidade se encontram em ângulo de verdade
      const t = ang(b.d, t1.d) < ang(b.d, t2.d) ? t1 : t2, a = ang(b.d, t.d);
      if (a < 0.08 || a > 1.05) continue;
      reshape.push({ ln: b.ln, end: b.end, dt: t.d });
    }
    for (const { ln, end, dt } of reshape) {
      let r = end === 0 ? ln.raw.slice() : ln.raw.slice().reverse();
      // até onde dá para reformar: 60 m, 60% do pedaço, sem passar de um cruzamento
      let tot = 0;
      for (let k = 1; k < r.length; k++) tot += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
      let D = Math.min(60 / mRaw, tot * 0.6), acc = 0, kf = -1, Pf = null, tf = null;
      for (let k = 1; k < r.length; k++) {
        const l = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
        if (acc + l >= D || (k < r.length - 1 && (deg1.get(ck(r[k])) || 0) + (arms.get(ck(r[k]))?.length || 0) > 1)) {
          const u = Math.min(1, (D - acc) / (l || 1));
          Pf = [r[k - 1][0] + (r[k][0] - r[k - 1][0]) * u, r[k - 1][1] + (r[k][1] - r[k - 1][1]) * u];
          tf = [(r[k][0] - r[k - 1][0]) / (l || 1), (r[k][1] - r[k - 1][1]) / (l || 1)];
          D = acc + l * u; kf = k;
          break;
        }
        acc += l;
      }
      if (kf < 0 || D < 8 / mRaw) continue;
      const N = r[0], h = D * 0.4, P1 = [N[0] + dt[0] * h, N[1] + dt[1] * h], P2 = [Pf[0] - tf[0] * h, Pf[1] - tf[1] * h];
      const curve = [N];
      for (let i = 1; i <= 12; i++) {
        const s = i / 12, u = 1 - s;
        curve.push([u * u * u * N[0] + 3 * u * u * s * P1[0] + 3 * u * s * s * P2[0] + s * s * s * Pf[0], u * u * u * N[1] + 3 * u * u * s * P1[1] + 3 * u * s * s * P2[1] + s * s * s * Pf[1]]);
      }
      r = curve.concat(r.slice(kf));
      if (Math.hypot(r[13][0] - r[12][0], r[13][1] - r[12][1]) < 1e-3) r.splice(13, 1);
      ln.raw = end === 0 ? r : r.reverse();
    }
  }
  for (const ln of lines) ln.orig = ln.raw;
  // curvas suaves: cada vértice que não é cruzamento/encontro vira um arco (raio pelo tipo de via)
  {
    const d0 = new Map(), b0 = (q) => d0.set(ck(q), (d0.get(ck(q)) || 0) + 1);
    for (const ln of lines) { const r = ln.raw; for (let k = 0; k < r.length; k++) { b0(r[k]); if (k > 0 && k < r.length - 1) b0(r[k]); } }
    for (const ln of lines) {
      const R = (ln.p.ramp ? Math.min(RADIUS[ln.key], 25) : RADIUS[ln.key]) / mRaw;
      const fx = (q) => d0.get(ck(q)) > 2;
      ln.raw = chaikin(chaikin(smoothLine(ln.raw, fx, R), fx), fx);
      // alça, ponte e via rápida: média móvel ao longo da via (o arco por vértice fica minúsculo quando o
      // desenho tem trechos curtos em volta de uma dobra)
      if (ln.p.ramp || ln.kind === 'bridge' || ln.key === 'motorway' || ln.key === 'trunk' || ln.key === 'primary') ln.raw = filterLine(ln.raw, fx, R);
    }
  }

  // grafo das vias no nível do chão (cada vértice é um nó; pontas iguais = mesmo ponto, arredondado a 1/16)
  const nid = new Map(), adj = [];
  const nodeId = (q) => { const k = ck(q); let id = nid.get(k); if (id === undefined) { id = adj.length; nid.set(k, id); adj.push([]); } return id; };
  const deg = new Map(); // grau por coordenada (todas as vias): cruzamentos
  const bump = (q) => deg.set(ck(q), (deg.get(ck(q)) || 0) + 1);
  for (const ln of lines) {
    const r = ln.raw;
    for (let k = 0; k < r.length; k++) { bump(r[k]); if (k > 0 && k < r.length - 1) bump(r[k]); }
    if (ln.kind) continue;
    ln.ids = r.map(nodeId);
    for (let k = 1; k < r.length; k++) {
      const a = ln.ids[k - 1], b = ln.ids[k], len = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
      adj[a].push(b, len, ln.fam); adj[b].push(a, len, ln.fam);
    }
  }

  for (const ln of lines) { ln.dg0 = deg.get(ck(ln.raw[0])); ln.dg1 = deg.get(ck(ln.raw[ln.raw.length - 1])); }
  const bridges = lines.filter((l) => l.kind === 'bridge'), tunnels = lines.filter((l) => l.kind === 'tunnel');

  // ---- altura livre de cada ponte pelo que ela cruza
  if (bridges.length) {
    const CELL = ext / 32, grid = new Map();
    const cells = (ax, ay, bx, by, fn) => {
      const i0 = Math.floor(Math.min(ax, bx) / CELL), i1 = Math.floor(Math.max(ax, bx) / CELL);
      const j0 = Math.floor(Math.min(ay, by) / CELL), j1 = Math.floor(Math.max(ay, by) / CELL);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(i * 4099 + j);
    };
    const segs = [];
    const addSeg = (a, b, info) => { const s = segs.length; segs.push([a[0], a[1], b[0], b[1], info]); cells(a[0], a[1], b[0], b[1], (c) => { let l = grid.get(c); if (!l) grid.set(c, l = []); l.push(s); }); };
    for (const ln of lines) {
      if (ln.kind === 'tunnel') continue;
      const info = { line: ln };
      const R0 = ln.orig || ln.raw; for (let k = 1; k < R0.length; k++) addSeg(R0[k - 1], R0[k], info); // traçado original: cruzamento raso não some com a suavização
    }
    const WC = { river: 4.5, canal: 4.5, stream: 2.2, drain: 2.2, ditch: 1.8 };
    const waterPolys = [];
    for (const { dx, dy, layers } of tiles) {
      const ox = dx * ext, oy = dy * ext, WW = layers.waterway;
      if (WW) {
        const s = ext / WW.extent;
        for (const ft of WW.features) {
          const c = WC[ft.props.class];
          if (ft.type !== 2 || !c || ft.props.brunnel === 'tunnel') continue;
          const info = { water: c };
          for (const r of ft.geom) for (let k = 1; k < r.length; k++) addSeg([r[k - 1][0] * s + ox, r[k - 1][1] * s + oy], [r[k][0] * s + ox, r[k][1] * s + oy], info);
        }
      }
      if (!layers.water) continue;
      const s = ext / layers.water.extent;
      for (const ft of layers.water.features) {
        if (ft.type !== 3 || ft.props.brunnel === 'tunnel') continue;
        const rings = ft.geom.map((r) => r.map((q) => [q[0] * s + ox, q[1] * s + oy]));
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const q of rings[0] || []) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
        waterPolys.push({ rings, x0, y0, x1, y1 });
      }
    }
    const inWater = (x, y) => {
      for (const w of waterPolys) {
        if (x < w.x0 || x > w.x1 || y < w.y0 || y > w.y1) continue;
        let inside = false;
        for (const r of w.rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
          if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
        }
        if (inside) return true;
      }
      return false;
    };
    const stamp = new Int32Array(segs.length);
    let st = 0;
    for (const b of bridges) {
      st++;
      let clr = 0, wet = false;
      const hits = (b.hits = []);
      const myL = Math.max(1, b.layer);
      const RB = b.orig || b.raw;
      for (let k = 1; k < RB.length; k++) {
        const A = RB[k - 1], B = RB[k];
        st++; // marca por trecho da ponte: um segmento já testado contra o trecho anterior ainda vale para este
        cells(A[0], A[1], B[0], B[1], (c) => {
          for (const si of grid.get(c) || []) {
            if (stamp[si] === st) continue;
            stamp[si] = st;
            const s = segs[si], info = s[4];
            if (info.line === b) continue;
            if (!segCross(A[0], A[1], B[0], B[1], s[0], s[1], s[2], s[3])) continue;
            let cv = 0;
            if (info.water) wet = true;
            else if (!info.line.kind) cv = 6.2 * myL;
            else if (info.line.kind === 'bridge' && info.line.layer < b.layer) cv = 6.2 * Math.max(2, myL);
            if (cv) {
              clr = Math.max(clr, cv);
              // onde cruza: a folga só é exigida ali (e nas vizinhanças, pela rampa), não na ponte inteira
              const d1 = (s[2] - s[0]) * (A[1] - s[1]) - (s[3] - s[1]) * (A[0] - s[0]), d2 = (s[2] - s[0]) * (B[1] - s[1]) - (s[3] - s[1]) * (B[0] - s[0]);
              const t = d1 / (d1 - d2 || 1);
              hits.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, cv]);
            }
          }
        });
      }
      if (!wet) for (const t of [0.25, 0.5, 0.75]) { const q = pointAt(b.raw, t); if (inWater(q[0], q[1])) { wet = true; break; } }
      // só água embaixo: tabuleiro reto no nível das margens (o leito do rio é que fica mais baixo), sem rampa
      b.flat = wet && !clr;
      b.clr = b.flat ? 0 : clr || 3;
    }
  }

  // ---- perfis de pontes e túneis (pontos a cada DENS m)
  const brEnd = new Map(), tnEnd = new Map(), brCnt = new Map();
  for (const b of bridges) for (const q of [b.raw[0], b.raw[b.raw.length - 1]]) brCnt.set(ck(q), (brCnt.get(ck(q)) || 0) + 1);
  for (const b of bridges) {
    b.pts = densify(b.raw, mRaw);
    const P = b.pts, n = P.length, L = P[n - 1][3];
    for (const q of P) q[4] = G(q[0], q[1]);
    const G0 = P[0][4], G1 = P[n - 1][4], lim = Math.min(L / 2, 15) - 1e-6;
    let e = 0;
    if (!b.flat) for (const q of P) {
      if (Math.min(q[3], L - q[3]) < lim) continue;
      e = Math.max(e, q[4] + b.clr - (G0 + (G1 - G0) * (q[3] / L)));
    }
    let e0 = e, e1 = e;
    b.cones = null;
    if (!b.flat && b.hits && b.hits.length) {
      // cada cruzamento vira um "cone" de altura (folga no ponto, caindo na rampa das vias); as pontas só sobem
      // o que os cones exigem: alça em ponte que desce até a rua chega à rua no chão, sem aterro com muretas depois
      const g = (b.fam ? RAMP_RAIL : RAMP_ROAD) / 1.5;
      b.cones = b.hits.map(([x, y, cv]) => {
        let bi = 0, bd = Infinity;
        for (let i = 0; i < n; i++) { const d = (P[i][0] - x) ** 2 + (P[i][1] - y) ** 2; if (d < bd) { bd = d; bi = i; } }
        return [P[bi][3], P[bi][4] + cv, cv];
      });
      const need = (s) => { let h = -Infinity; for (const [sh, H, cv] of b.cones) h = Math.max(h, H - cv + S2(cv - g * Math.max(0, Math.abs(s - sh) - 8), cv)); return h; };
      b.need = need;
      e0 = Math.max(0, need(0) - G0); e1 = Math.max(0, need(L) - G1);
    } else if (!b.flat) {
      // nada detectado embaixo: sobe a partir das pontas (que ficam no chão) até a folga, sem levantar a rua depois
      const g = (b.fam ? RAMP_RAIL : RAMP_ROAD) / 1.5;
      // ponta emendada em outra ponte (viaduto partido em vários trechos no OSM) mantém a altura de antes
      const j0 = brCnt.get(ck(b.raw[0])) > 1, j1 = brCnt.get(ck(b.raw[b.raw.length - 1])) > 1;
      if (!j0 || !j1) {
        b.need = (s, gq) => gq + S2(g * Math.min(j0 ? Infinity : s, j1 ? Infinity : L - s), b.clr);
        if (!j0) e0 = 0;
        if (!j1) e1 = 0;
      }
    }
    b.e = Math.max(e0, e1);
    brEnd.set(ck(b.raw[0]), Math.max(brEnd.get(ck(b.raw[0])) || 0, e0));
    brEnd.set(ck(b.raw[b.raw.length - 1]), Math.max(brEnd.get(ck(b.raw[b.raw.length - 1])) || 0, e1));
  }
  // altura das pontas se espalha pelos trechos de ponte emendados (viaduto partido no OSM), caindo no máximo a
  // inclinação de rampa: um trecho curto que encosta num viaduto alto não vira parede, a subida começa antes
  {
    const H = new Map();
    for (const b of bridges) { b.k0 = ck(b.raw[0]); b.k1 = ck(b.raw[b.raw.length - 1]); b.L = b.pts[b.pts.length - 1][3]; }
    for (const [k, e] of brEnd) H.set(k, e); // acima do chão (como as rampas das vias): relevo em declive não conta
    for (let it = 0, ch = true; ch && it < 60; it++) {
      ch = false;
      for (const b of bridges) {
        if (b.flat) continue;
        const g = (b.fam ? RAMP_RAIL : RAMP_ROAD) / 1.5, h0 = H.get(b.k0), h1 = H.get(b.k1);
        if (h1 < h0 - g * b.L - 1e-3) { H.set(b.k1, h0 - g * b.L); ch = true; }
        else if (h0 < h1 - g * b.L - 1e-3) { H.set(b.k0, h1 - g * b.L); ch = true; }
      }
    }
    for (const [k, h] of H) brEnd.set(k, Math.max(0, h));
  }
  const profile = (b, n0, n1) => {
    const P = b.pts, n = P.length, L = P[n - 1][3];
    const G0 = P[0][4], G1 = P[n - 1][4], R = Math.max(1, Math.min(25, L / 2));
    for (const q of P) {
      // de uma ponta à outra com transição parabólica nas pontas (sem dobra seca no início/fim da subida)
      const a = Math.min(30, L / 4), s = q[3], vm = 1 / (L - a);
      const f = s < a ? (s * s * vm) / (2 * a) : s > L - a ? 1 - ((L - s) * (L - s) * vm) / (2 * a) : (s - a / 2) * vm;
      const lin = G0 + n0 + (G1 + n1 - G0 - n0) * f;
      const tp = smooth(Math.min(q[3], L - q[3]) / R);
      q[2] = (b.flat ? lin : b.need ? Math.max(lin, b.need(s, q[4]), q[4] + 0.3 * tp) : Math.max(lin, q[4] + b.clr * tp)) - q[4]; // sobre água: reta de margem a margem
    }
  };
  for (const b of bridges) profile(b, brEnd.get(ck(b.raw[0])), brEnd.get(ck(b.raw[b.raw.length - 1])));
  // alça em ponte que encosta no MEIO de outro viaduto: a ponta dela assume a altura do viaduto naquele ponto
  const mid = new Map();
  for (const b of bridges) {
    const P = b.pts;
    for (let i = 1; i < P.length - 1; i++) if (P[i][5]) { const k = ck(P[i]), v = P[i][4] + P[i][2]; if (!(mid.get(k) >= v)) mid.set(k, v); }
  }
  for (const b of bridges) {
    const P = b.pts, a = mid.get(ck(P[0])), z = mid.get(ck(P[P.length - 1]));
    if (a === undefined && z === undefined) continue;
    const n0 = a !== undefined ? a - P[0][4] : P[0][2], n1 = z !== undefined ? z - P[P.length - 1][4] : P[P.length - 1][2];
    profile(b, n0, n1);
  }
  for (const t of tunnels) {
    t.pts = densify(t.raw, mRaw);
    for (const q of t.pts) q[4] = G(q[0], q[1]);
    for (const q of [t.raw[0], t.raw[t.raw.length - 1]]) tnEnd.set(ck(q), TUN_D);
  }
  for (const t of tunnels) {
    const P = t.pts, n = P.length, L = P[n - 1][3];
    const G0 = P[0][4], G1 = P[n - 1][4];
    for (const q of P) q[2] = Math.min(G0 + (G1 - G0) * (q[3] / L) - TUN_D, q[4] - TUN_D) - q[4];
    const open = (q) => { const id = nid.get(ck(q)); return id !== undefined && adj[id].length > 0; };
    t.open0 = open(t.raw[0]); t.open1 = open(t.raw[t.raw.length - 1]);
  }

  // ---- rampas: a altura das pontas se espalha pelo grafo, caindo RAMP por metro
  // curva vertical em S: espalha com rampa 1,5x mais longa e aplica smoothstep -> rampa máx. = RAMP,
  // inclinação zero no topo (emenda com a ponte) e no pé (emenda com o chão)
  const up = new Float64Array(adj.length), down = new Float64Array(adj.length); // 64 bits: o heap compara com o valor guardado
  const upH = new Float64Array(adj.length), downH = new Float64Array(adj.length);
  for (const [list, val, sign, top] of [[bridges, up, 1, upH], [tunnels, down, -1, downH]]) {
    for (const fam of [0, 1]) {
      const g = (fam ? RAMP_RAIL : RAMP_ROAD) / 1.5, heap = [];
      for (const b of list) {
        if (b.fam !== fam) continue;
        for (const q of b.pts) {
          if (!q[5]) continue; // só vértices originais podem ser nós compartilhados
          const id = nid.get(ck(q));
          const v = q[2] * sign;
          if (id === undefined || v <= val[id]) continue;
          val[id] = v; top[id] = v; heapPush(heap, v, id);
        }
      }
      while (heap.length) {
        const [v, id] = heapPop(heap);
        if (v < val[id]) continue;
        const a = adj[id];
        for (let k = 0; k < a.length; k += 3) {
          if (a[k + 2] !== fam) continue;
          const nv = v - g * a[k + 1], nb = a[k];
          if (nv > val[nb] + 1e-4) { val[nb] = nv; top[nb] = top[id]; heapPush(heap, nv, nb); }
        }
      }
    }
  }
  for (const ln of lines) {
    if (ln.kind) continue;
    const g = (ln.fam ? RAMP_RAIL : RAMP_ROAD) / 1.5, r = ln.raw, ids = ln.ids, P = [];
    const S = (v, H) => (v > 0 && H > 0 ? H * smooth(v / H) : 0);
    let s = 0;
    for (let k = 0; k < r.length; k++) {
      if (k > 0) {
        const a = ids[k - 1], b = ids[k], len = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
        if (up[a] || up[b] || down[a] || down[b]) {
          const ns = Math.ceil(len / DENS);
          for (let i = 1; i < ns; i++) {
            const t = i / ns;
            const ua = Math.max(S(up[a] - g * t * len, upH[a]), S(up[b] - g * (1 - t) * len, upH[b]));
            const da = Math.max(S(down[a] - g * t * len, downH[a]), S(down[b] - g * (1 - t) * len, downH[b]));
            P.push([r[k - 1][0] + (r[k][0] - r[k - 1][0]) * t, r[k - 1][1] + (r[k][1] - r[k - 1][1]) * t, ua - da, s + t * len]);
          }
        }
        s += len;
      }
      P.push([r[k][0], r[k][1], S(up[ids[k]], upH[ids[k]]) - S(down[ids[k]], downH[ids[k]]), s, 0, 1]);
    }
    ln.pts = P;
  }
  // cruzamentos ao longo de cada via (a sinalização para antes deles); só ficam as vias que tocam o tile central
  const M = 96, out = [];
  for (const ln of lines) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of ln.raw) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    if (x1 < -M || x0 > ext + M || y1 < -M || y0 > ext + M) continue;
    for (const q of ln.pts) if (!ln.kind || q[4] === undefined) q[4] = G(q[0], q[1]); // relevo em todo ponto: altura absoluta
    ln.jS = [];
    for (const q of ln.pts) if (q[5] && (deg.get(ck(q)) || 0) >= 3) ln.jS.push(q[3]);
    delete ln.raw; delete ln.ids;
    out.push(ln);
  }
  out.sort((a, b) => a.st.rank - b.st.rank || a.seq - b.seq);
  // bifurcação/junção tangente (saída ou entrada de alça): enquanto as duas pistas ainda se sobrepõem, o ramo
  // fica na altura da via principal (mesmo asfalto, sem degrau nem mureta no meio); depois segue o próprio perfil
  {
    const E = new Map(), dist = 10 / mRaw;
    const armDir = (P, i, sg) => {
      const A = P[i];
      let j = i;
      while (j + sg >= 0 && j + sg < P.length) { j += sg; if (Math.hypot(P[j][0] - A[0], P[j][1] - A[1]) >= dist) break; }
      const dx = P[j][0] - A[0], dy = P[j][1] - A[1], l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    };
    for (const ln of lines) {
      if (!ln.pts || ln.pts.length < 2 || ln.st.rail || ln.kind === 'tunnel') continue;
      const P = ln.pts, n = P.length;
      for (const [i, sg] of [[0, 1], [n - 1, -1]]) { const k = ck(P[i]); let a = E.get(k); if (!a) E.set(k, (a = [])); a.push({ ln, i, sg, end: true, d: armDir(P, i, sg) }); }
    }
    for (const ln of lines) {
      if (!ln.pts || ln.st.rail || ln.kind === 'tunnel') continue;
      const P = ln.pts;
      for (let i = 1; i < P.length - 1; i++) {
        if (!P[i][5]) continue;
        const a = E.get(ck(P[i]));
        if (a) for (const sg of [1, -1]) a.push({ ln, i, sg, end: false, d: armDir(P, i, sg) });
      }
    }
    const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    const nearOn = (P, x, y) => {
      let bd = Infinity, bh = 0;
      for (let k = 1; k < P.length; k++) {
        const A = P[k - 1], B = P[k], dx = B[0] - A[0], dy = B[1] - A[1];
        const t = Math.min(1, Math.max(0, ((x - A[0]) * dx + (y - A[1]) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(x - A[0] - dx * t, y - A[1] - dy * t);
        if (d < bd) { bd = d; bh = A[4] + A[2] + (B[4] + B[2] - A[4] - A[2]) * t; }
      }
      return [bd, bh];
    };
    for (const A of E.values()) {
      if (A.length !== 3) continue;
      let pi = -1, pj = -1, best = 0.6;
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const t = ang(A[i].d, A[j].d); if (t < best) { best = t; pi = i; pj = j; } }
      if (pi < 0) continue;
      const third = A[3 - pi - pj];
      if (ang(third.d, A[pi].d) < 2.4) continue; // não é uma via que se divide em duas
      let br = A[pi], th = A[pj];
      if (!br.end || (th.end && (th.ln.w < br.ln.w || (th.ln.w === br.ln.w && th.ln.key !== third.ln.key)))) [br, th] = [th, br];
      if (!br.end || br.ln === th.ln) continue;
      const P = br.ln.pts, T = th.ln.pts, lim = (br.ln.w + th.ln.w) / 2;
      const s0 = P[br.i][3];
      for (let i = br.i; i >= 0 && i < P.length; i += br.sg) {
        const q = P[i];
        if (Math.abs(q[3] - s0) > 200) break;
        const [d, h] = nearOn(T, q[0], q[1]), dm = d * mRaw;
        // altura inteira enquanto as superfícies ainda se sobrepõem (senão fica um degrau no asfalto), depois solta
        const w = 1 - smooth((dm - lim) / 10);
        if (w <= 0) break;
        q[2] += w * (h - q[4] - q[2]);
      }
    }
  }
  // emenda simples (2 vias no nó): as duas pontas usam a mesma direção (média das duas), senão cada uma é cortada
  // no esquadro da própria via e, em curva, sobra um vão em cunha na borda e as muretas não se encontram
  {
    const outv = (ln, first) => {
      const P = ln.pts, n = P.length, q = first ? P[0] : P[n - 1], s0 = q[3];
      let i = first ? 1 : n - 2;
      while (i > 0 && i < n - 1 && Math.abs(P[i][3] - s0) < 6) i += first ? 1 : -1;
      const o = P[i], dx = q[0] - o[0], dy = q[1] - o[1], l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    };
    const ends = new Map();
    for (const ln of lines) {
      if (!ln.pts || ln.pts.length < 2 || ln.st.rail) continue;
      for (const first of [true, false]) {
        const P = ln.pts, q = first ? P[0] : P[P.length - 1], k = ck(q);
        if (deg.get(k) !== 2) continue;
        let a = ends.get(k); if (!a) ends.set(k, (a = []));
        a.push({ ln, first, o: outv(ln, first) });
      }
    }
    for (const a of ends.values()) {
      if (a.length !== 2 || a[0].ln.kind !== a[1].ln.kind) continue;
      const [A, B] = a;
      // sentido de percurso no nó: chega por A (o de A) e sai por B (-o de B); média das duas
      let tx = A.o[0] - B.o[0], ty = A.o[1] - B.o[1]; const l = Math.hypot(tx, ty);
      if (l < 1) continue; // dobra de mais de 120°: não é emenda
      tx /= l; ty /= l;
      // guardado como direção de percurso saindo da ponta para dentro da via
      for (const E of a) { const t = [-tx, -ty], sgn = E === A ? 1 : -1; E.ln[E.first ? 'jt0' : 'jt1'] = [t[0] * sgn * (E.first ? 1 : -1), t[1] * sgn * (E.first ? 1 : -1)]; }
    }
  }
  const jn = new Map();
  for (const ln of out) {
    if (ln.kind || ln.st.rail) continue;
    const P = ln.pts;
    for (let k = 0; k < P.length; k++) {
      const q = P[k];
      if (!q[5] || (deg.get(ck(q)) || 0) < 3 || Math.abs(q[2]) > 0.3) continue;
      let j = jn.get(ck(q)); if (!j) jn.set(ck(q), j = { q: [q[0], q[1]], arms: [] });
      for (const o of [P[k - 1], P[k + 1]]) if (o) j.arms.push({ d: [o[0] - q[0], o[1] - q[1]], w: ln.w, rank: ln.st.rank, col: ln.st.col, tone: ln.tone });
    }
  }
  const junctions = [...jn.values()].filter((j) => j.arms.length >= 3);
  return { ext, lines: out, junctions };
}

// raio das curvas (m) por tipo de via
const RADIUS = { motorway: 80, trunk: 60, primary: 35, secondary: 25, tertiary: 15, minor: 10, busway: 10, service: 6, track: 6, pedestrian: 5, rail: 200 };
// troca cada vértice interno (que não seja fixo) por um arco tangente aos dois trechos; raio R em unidades
function smoothLine(r, fixed, R) {
  if (r.length < 3) return r;
  const out = [r[0]];
  for (let k = 1; k < r.length - 1; k++) {
    const A = r[k - 1], B = r[k], Cq = r[k + 1];
    if (fixed(B)) { out.push(B); continue; }
    let d1x = B[0] - A[0], d1y = B[1] - A[1], d2x = Cq[0] - B[0], d2y = Cq[1] - B[1];
    const l1 = Math.hypot(d1x, d1y), l2 = Math.hypot(d2x, d2y);
    if (l1 < 1e-6 || l2 < 1e-6) { out.push(B); continue; }
    d1x /= l1; d1y /= l1; d2x /= l2; d2y /= l2;
    const cr = d1x * d2y - d1y * d2x, phi = Math.acos(Math.max(-1, Math.min(1, d1x * d2x + d1y * d2y)));
    if (phi < 0.03 || phi > 2.6) { out.push(B); continue; } // quase reto, ou retorno brusco (dado estranho)
    const tn = Math.tan(phi / 2);
    // metade do trecho para cada vértice (os dois lados de um trecho podem ter arco); inteiro se o vizinho é ponta/fixo
    const m1 = k - 1 === 0 || fixed(A) ? 0.9 : 0.45, m2 = k + 1 === r.length - 1 || fixed(Cq) ? 0.9 : 0.45;
    const t = Math.min(R * tn, m1 * l1, m2 * l2), rr = t / tn, sg = cr > 0 ? 1 : -1;
    const Sx = B[0] - d1x * t, Sy = B[1] - d1y * t;
    const Ox = Sx - sg * d1y * rr, Oy = Sy + sg * d1x * rr;
    const vx = Sx - Ox, vy = Sy - Oy, steps = Math.max(2, Math.ceil(phi / 0.17));
    for (let i = 0; i <= steps; i++) {
      const a = (sg * phi * i) / steps, c = Math.cos(a), s = Math.sin(a);
      out.push([Ox + vx * c - vy * s, Oy + vx * s + vy * c]);
    }
  }
  out.push(r[r.length - 1]);
  return out;
}

// corte de cantos (Chaikin) mantendo pontas e vértices fixos: arredonda curvas já digitalizadas em trechos curtos
// reamostra a cada ~R/5 e passa 3 médias móveis (meia janela ~0,6 R); pontas e cruzamentos ficam presos e a
// suavização cresce aos poucos a partir deles
function filterLine(r, fixed, R) {
  if (r.length < 3) return r;
  const step = Math.max(R / 5, 1.5), P = [[r[0][0], r[0][1]]], pin = [true];
  for (let k = 1; k < r.length; k++) {
    const a = r[k - 1], b = r[k], l = Math.hypot(b[0] - a[0], b[1] - a[1]), ns = Math.max(1, Math.ceil(l / step));
    for (let i = 1; i <= ns; i++) { P.push([a[0] + ((b[0] - a[0]) * i) / ns, a[1] + ((b[1] - a[1]) * i) / ns]); pin.push(i === ns && (k === r.length - 1 || fixed(b))); }
  }
  const n = P.length, dp = new Float32Array(n).fill(1e9);
  for (let i = 0, d = 1e9; i < n; i++) { d = pin[i] ? 0 : d + step; dp[i] = d; }
  for (let i = n - 1, d = 1e9; i >= 0; i--) { d = pin[i] ? 0 : d + step; dp[i] = Math.min(dp[i], d); }
  const hw = Math.max(1, Math.round((0.6 * R) / step));
  let cur = P;
  for (let pass = 0; pass < 3; pass++) {
    const nx = cur.map((q) => q.slice());
    for (let i = 1; i < n - 1; i++) {
      if (pin[i]) continue;
      let sx = 0, sy = 0, c = 0;
      for (let j = Math.max(0, i - hw); j <= Math.min(n - 1, i + hw); j++) { sx += cur[j][0]; sy += cur[j][1]; c++; }
      const w = smooth(dp[i] / R);
      nx[i][0] = cur[i][0] + (sx / c - cur[i][0]) * w; nx[i][1] = cur[i][1] + (sy / c - cur[i][1]) * w;
    }
    cur = nx;
  }
  return cur;
}
function chaikin(r, fixed) {
  if (r.length < 3) return r;
  const out = [r[0]], last = r.length - 1;
  for (let i = 0; i < last; i++) {
    const a = r[i], b = r[i + 1];
    const keepA = i === 0 || fixed(a), keepB = i + 1 === last || fixed(b);
    if (!keepA) out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
    if (!keepB) out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    else out.push(b);
  }
  return out;
}

function densify(r, mRaw) {
  const P = [];
  let s = 0;
  for (let k = 0; k < r.length; k++) {
    if (k > 0) {
      const len = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw, ns = Math.ceil(len / DENS);
      for (let i = 1; i < ns; i++) P.push([r[k - 1][0] + (r[k][0] - r[k - 1][0]) * i / ns, r[k - 1][1] + (r[k][1] - r[k - 1][1]) * i / ns, 0, s + len * i / ns, 0, 0]);
      s += len;
    }
    P.push([r[k][0], r[k][1], 0, s, 0, 1]);
  }
  return P;
}
// recorte de uma polilinha [x,y] na caixa; pontos de corte caem exatamente na borda (pedaços vizinhos se encontram)
function clipBox(r, x0, y0, x1, y1) {
  const out = [];
  let cur = null;
  const inside = (q) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
  for (let i = 1; i < r.length; i++) {
    const a = r[i - 1], b = r[i], dx = b[0] - a[0], dy = b[1] - a[1];
    let t0 = 0, t1 = 1, ok = true, e0 = -1, e1 = -1;
    const lim = [[-dx, a[0] - x0, 0], [dx, x1 - a[0], 1], [-dy, a[1] - y0, 2], [dy, y1 - a[1], 3]];
    for (const [p, q, e] of lim) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) { t0 = t; e0 = e; } } else { if (t < t0) { ok = false; break; } if (t < t1) { t1 = t; e1 = e; } }
    }
    if (!ok || t1 - t0 < 1e-9) { cur = null; continue; }
    const at = (t, e) => {
      const q = [a[0] + dx * t, a[1] + dy * t];
      if (e === 0) q[0] = x0; else if (e === 1) q[0] = x1; else if (e === 2) q[1] = y0; else if (e === 3) q[1] = y1;
      return q;
    };
    if (!cur || t0 > 0) { cur = [t0 === 0 ? a : at(t0, e0)]; out.push(cur); }
    cur.push(t1 === 1 ? b : at(t1, e1));
    if (t1 < 1) cur = null;
  }
  return out.filter((c) => c.length > 1 && (c.length > 2 || inside(c[0]) || inside(c[1])));
}
function pointAt(r, t) {
  let L = 0;
  for (let k = 1; k < r.length; k++) L += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
  let want = L * t;
  for (let k = 1; k < r.length; k++) {
    const l = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
    if (want <= l && l > 0) return [r[k - 1][0] + (r[k][0] - r[k - 1][0]) * want / l, r[k - 1][1] + (r[k][1] - r[k - 1][1]) * want / l];
    want -= l;
  }
  return r[r.length - 1];
}
function segCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
const S2 = (v, H) => (v > 0 && H > 0 ? H * smooth(v / H) : 0);
const smooth = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
function heapPush(h, v, id) {
  h.push([v, id]);
  let i = h.length - 1;
  while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] >= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; }
}
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < h.length && h[l][0] > h[m][0]) m = l;
      if (r < h.length && h[r][0] > h[m][0]) m = r;
      if (m === i) break;
      [h[m], h[i]] = [h[i], h[m]]; i = m;
    }
  }
  return top;
}

// recorte [0,E]² de uma polilinha [x, y, lift, s]; marca se as pontas do pedaço são pontas reais da via
function clip4(pts, E) {
  const out = [];
  let cur = null;
  const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1], p1 = pts[i];
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[-dx, p0[0]], [dx, E - p0[0]], [-dy, p0[1]], [dy, E - p0[1]]]) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { ok = false; break; } if (t < t1) t1 = t; }
    }
    if (!ok || t1 - t0 < 1e-9) { cur = null; continue; }
    if (!cur || t0 > 0) { cur = { p: [t0 === 0 ? p0 : lerp(p0, p1, t0)], start: t0 === 0 && i === 1, end: false }; out.push(cur); }
    cur.p.push(t1 === 1 ? p1 : lerp(p0, p1, t1));
    if (t1 === 1 && i === pts.length - 1) cur.end = true;
    if (t1 < 1) cur = null;
  }
  return out.filter((c) => c.p.length > 1);
}

// sinalização horizontal: {off, wd, col, dash:[pintado, período]|null, dy}
function markings(ln) {
  const st = ln.st, half = ln.w / 2, out = [];
  if (st.rail) {
    out.push({ off: 0.72, wd: 0.09, col: C.steel, dash: null, dy: 0.13, all: true }, { off: -0.72, wd: 0.09, col: C.steel, dash: null, dy: 0.13, all: true });
    return out;
  }
  const r = st.rank, p = ln.p;
  const oneway = p.oneway === 1 || p.oneway === -1;
  if (r >= 3 || (p.ramp && r >= 2)) for (const sg of [1, -1]) out.push({ off: sg * (half - 0.35), wd: 0.13, col: C.white, dash: null, dy: 0.035 });
  if (oneway) {
    if (r >= 2 && ln.w >= 6) {
      const lanes = Math.max(2, Math.round(ln.w / 3.5));
      for (let i = 1; i < lanes; i++) out.push({ off: -half + (i * ln.w) / lanes, wd: 0.12, col: C.white, dash: [3, 9], dy: 0.035 });
    }
  } else if (r >= 3) {
    out.push({ off: 0.12, wd: 0.1, col: C.yellow, dash: null, dy: 0.035 }, { off: -0.12, wd: 0.1, col: C.yellow, dash: null, dy: 0.035 });
  } else if (r === 2 && ln.w >= 6) {
    out.push({ off: 0, wd: 0.12, col: C.yellow, dash: [3, 6], dy: 0.035 });
  }
  return out;
}

/**
 * Monta as vias deste bloco. env: { toChunk, E, m, gh, gh0 (relevo antes do leito dos rios), gn, L (cor linear) }.
 * rm = malha das superfícies (recebe sombra), sm = estruturas (projetam sombra).
 * Devolve { streets, walls, holes, paint } (holes/paint em unidades do bloco, para a textura do chão).
 */
export function buildRoads(model, env, rm, sm) {
  const { E, m, gh, gn, L } = env, gh0 = env.gh0 || gh, toChunk = env.toChunk(model.ext);
  const streets = [], walls = [], holes = [], paint = [];
  const col = (h, k = 1) => { const c = L(h); return k === 1 ? c : [c[0] * k, c[1] * k, c[2] * k]; };
  const UP = [0, 1, 0];
  // quadrilátero a,b,c,d ([x,y,z]) com a frente para n
  const quad = (M, a, b, c, d, n, cl) => {
    const i = M.v(a[0], a[1], a[2], n[0], n[1], n[2], cl);
    M.v(b[0], b[1], b[2], n[0], n[1], n[2], cl); M.v(c[0], c[1], c[2], n[0], n[1], n[2], cl); M.v(d[0], d[1], d[2], n[0], n[1], n[2], cl);
    M.tri(i, i + 1, i + 2, n[0], n[1], n[2]); M.tri(i, i + 2, i + 3, n[0], n[1], n[2]);
  };
  const cConc = col(C.concrete), cConcD = col(C.concreteDark), cPier = col(C.pier), cRet = col(C.retain);
  const cTunR = col(C.tunRoad), cTunW = col(C.tunWall), cTunC = col(C.tunCeil), cPortal = col(C.portal);

  // 1ª passada: eixo de cada pedaço em metros do bloco, com a altura final da pista
  const preps = [];
  for (const ln of model.lines) {
    const st = ln.st, yOff = 0.22 + st.rank * 0.035;
    const chunkPts = ln.pts.map((q) => { const c = toChunk(q); return [c[0], c[1], q[2], q[3], q[4]]; });
    for (const piece of clip4(chunkPts, E)) {
      // metros + pontos a cada <= DENS m
      const X = [], Z = [], LF = [], SS = [], GG = [];
      for (let k = 0; k < piece.p.length; k++) {
        const q = piece.p[k], x = q[0] * m, z = q[1] * m;
        if (k > 0) {
          const px = X[X.length - 1], pz = Z[Z.length - 1], len = Math.hypot(x - px, z - pz);
          if (len < 0.05) continue;
          const ns = Math.ceil(len / DENS), pl = LF[LF.length - 1], ps = SS[SS.length - 1], pg = GG[GG.length - 1];
          for (let i = 1; i < ns; i++) { const t = i / ns; X.push(px + (x - px) * t); Z.push(pz + (z - pz) * t); LF.push(pl + (q[2] - pl) * t); SS.push(ps + (q[3] - ps) * t); GG.push(pg + (q[4] - pg) * t); }
        }
        X.push(x); Z.push(z); LF.push(q[2]); SS.push(q[3]); GG.push(q[4]);
      }
      if (X.length < 2) continue;
      const n = X.length;
      const GR = new Float32Array(n), HS = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        GR[k] = gh(X[k], Z[k]);
        // no chão a pista acompanha a malha do relevo; elevada/enterrada segue o perfil absoluto do modelo
        // (reto entre os pontos, sem as ondulações da malha, e igual dos dois lados de cada emenda)
        const wA = ln.kind ? 1 : smooth((Math.abs(LF[k]) - 0.3) / 1.2);
        // leito do rio rebaixado (relevo da malha bem abaixo do original): a via não afunda junto, fica no nível original
        // (rebaixamento medido no próprio ponto: relevo original - relevo da malha; a reta entre vértices distantes
        // ficaria acima do chão em vales e transformaria a rua em falso viaduto)
        const cut = ln.kind === 'tunnel' ? 0 : gh0(X[k], Z[k]) - GR[k], base = GR[k] + smooth((cut - 0.5) / 1.0) * cut;
        HS[k] = base + yOff + LF[k] + wA * (GG[k] - base);
        if (ln.flat) HS[k] = Math.max(GR[k], GG[k] + LF[k]) + yOff; // nas margens encosta na rua; no vão segue reto
        if (cut > 0.5) LF[k] = HS[k] - yOff - GR[k]; // altura real sobre o chão (estruturas, pintura, pedestre)
      }
      preps.push({ ln, piece, X, Z, LF, SS, GR, HS, n, id: preps.length, jA: piece.start ? ln.jt0 : null, jB: piece.end ? ln.jt1 : null });
    }
  }
  // índice dos eixos (para abrir o guarda-corpo onde outra pista no mesmo nível encosta: alças, emendas)
  const CELL = 24, grid = new Map(), segs = [];
  for (const pr of preps) {
    if (pr.ln.kind === 'tunnel') continue;
    const h = pr.ln.w / 2;
    for (let k = 0; k < pr.n - 1; k++) {
      const s = segs.length;
      segs.push(pr, k);
      const i0 = Math.floor((Math.min(pr.X[k], pr.X[k + 1]) - h) / CELL), i1 = Math.floor((Math.max(pr.X[k], pr.X[k + 1]) + h) / CELL);
      const j0 = Math.floor((Math.min(pr.Z[k], pr.Z[k + 1]) - h) / CELL), j1 = Math.floor((Math.max(pr.Z[k], pr.Z[k + 1]) + h) / CELL);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const c = i * 8191 + j; let l = grid.get(c); if (!l) grid.set(c, l = []); l.push(s); }
    }
  }
  const covered = (self, x, z, y) => {
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      if (pr === self) continue;
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (d < pr.ln.w / 2 - 0.15 && Math.abs(pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t - y) < (pr.ln.kind === self.ln.kind ? 1.5 : 0.5)) return true;
    }
    return false;
  };
  // ponto de pintura que cai dentro de outra pista no mesmo nível, mais perto do eixo dela que do próprio:
  // pertence à outra (nas junções em Y as faixas de um ramo não atravessam o outro)
  const foreign = (self, x, z, y, dSelf) => {
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      if (pr === self || pr.ln === self.ln) continue;
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (d < pr.ln.w / 2 - 0.1 && d < dSelf - 0.05 && Math.abs(pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t - y) < 1) return true;
    }
    return false;
  };

  // diferença de altura (outra - y) da pista vizinha que cobre (x,z) mais próxima em altura; null se nenhuma
  const nearDy = (self, x, z, y, pad) => {
    let best = null;
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      if (pr.ln === self.ln || pr.ln.kind === 'tunnel' || pr.ln.st.rail) continue;
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) >= pr.ln.w / 2 + pad) continue;
      const dy = pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t - y;
      if (best === null || Math.abs(dy) < Math.abs(best)) best = dy;
    }
    return best;
  };

  // borda gêmea: outra pista paralela, no mesmo nível, com a borda praticamente sobre esta (ramos que acabaram de
  // se separar). Só uma desenha a mureta: a de maior prioridade (mais larga; empate decidido pela geometria)
  const prio = (ln) => ln.w * 1e6 + ln.pts.length + ln.pts[0][0] * 1e-4 + ln.pts[0][1] * 1e-8;
  const twinEdge = (self, x, z, y, tx, tz) => {
    const me = prio(self.ln);
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      if (pr.ln === self.ln || pr.ln.kind === 'tunnel' || pr.ln.st.rail || prio(pr.ln) <= me) continue;
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
      if (Math.abs((dx * tx + dz * tz) / l) < 0.9) continue;
      const t = ((x - ax) * dx + (z - az) * dz) / (l * l);
      if (t < 0 || t > 1) continue; // só onde a outra realmente corre ao lado (sem disco de tolerância nas pontas)
      if (Math.abs(Math.hypot(x - ax - dx * t, z - az - dz * t) - pr.ln.w / 2) > 0.09) continue;
      if (Math.abs(pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t - y) < 0.6) return true;
    }
    return false;
  };

  // (x,z) cai sobre outra pista bem mais baixa que y (pista de baixo de um viaduto: lugar ruim para pilar)
  const onLower = (self, x, z, y) => {
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      if (pr.ln === self.ln) continue;
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < pr.ln.w / 2 + 0.8 && pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t < y - 2) return true;
    }
    return false;
  };

  // 2ª passada: malhas
  for (const pr of preps) {
    const { ln, piece, X, Z, LF, SS, GR, HS, n } = pr;
    const st = ln.st, half = ln.w / 2, tunnel = ln.kind === 'tunnel', bridge = ln.kind === 'bridge';
    const surf = tunnel ? cTunR : col(st.col, ln.tone);
    const marks = markings(ln).map((k) => ({ ...k, c: col(k.col) }));
    {
      // referencial: normal no plano e fator de esquadro (miter) por ponto
      const NX = new Float32Array(n), NZ = new Float32Array(n), MK = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const a = Math.max(0, k - 1), c = Math.min(n - 1, k + 1);
        let d1x = X[k] - X[a], d1z = Z[k] - Z[a], d2x = X[c] - X[k], d2z = Z[c] - Z[k];
        const l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
        d1x /= l1; d1z /= l1; d2x /= l2; d2z /= l2;
        if (k === 0) { d1x = d2x; d1z = d2z; } if (k === n - 1) { d2x = d1x; d2z = d1z; }
        // emenda com outra via: corte na direção comum às duas (sem vão em cunha)
        if (k === 0 && pr.jA) { d1x = d2x = pr.jA[0]; d1z = d2z = pr.jA[1]; }
        if (k === n - 1 && pr.jB) { d1x = d2x = pr.jB[0]; d1z = d2z = pr.jB[1]; }
        let tx = d1x + d2x, tz = d1z + d2z; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        NX[k] = -tz; NZ[k] = tx;
        MK[k] = Math.min(2.5, 1 / Math.max(0.35, NX[k] * -d1z + NZ[k] * d1x));
      }
      const ex = (k, o) => X[k] + NX[k] * MK[k] * o, ez = (k, o) => Z[k] + NZ[k] * MK[k] * o;
      const P3 = (k, o, y) => [ex(k, o), y, ez(k, o)];
      const side = (k, sg) => [NX[k] * sg, 0, NZ[k] * sg];

      // superfície
      const first = rm.p.length / 3;
      for (let k = 0; k < n; k++) {
        const nr = Math.abs(LF[k]) < 0.3 ? gn(X[k], Z[k]) : UP;
        rm.v(ex(k, half), HS[k], ez(k, half), nr[0], nr[1], nr[2], surf);
        rm.v(ex(k, -half), HS[k], ez(k, -half), nr[0], nr[1], nr[2], surf);
      }
      for (let k = 0; k < n - 1; k++) { const a = first + k * 2; rm.tri(a, a + 1, a + 2, 0, 1, 0); rm.tri(a + 2, a + 1, a + 3, 0, 1, 0); }
      // pontas arredondadas nas pontas reais (cobrem os encontros)
      if (!st.rail) {
        for (const [k, real, dg] of [[0, piece.start, ln.dg0], [n - 1, piece.end, ln.dg1]]) {
          if (!real || tunnel) continue;
          // elevada: só em nó de 3+ vias (o disco fica dentro das outras pistas e fecha a cunha entre as pontas);
          // em emenda simples as pontas já se encontram e na ponta solta o disco sobraria no ar
          if ((bridge || Math.abs(LF[k]) > 0.3) && !(dg >= 3)) continue;
          // mesma normal e mesma altura da pista (no chão acompanha o relevo): sem disco mais escuro no encontro
          // elevada: plano com a rampa da própria pista e um pouco abaixo dela (as outras pistas ficam por cima)
          const ground = Math.abs(LF[k]) < 0.3, kk = k === 0 ? 1 : n - 2;
          const dl = Math.hypot(X[kk] - X[k], Z[kk] - Z[k]) || 1, gx = (X[kk] - X[k]) / dl, gz = (Z[kk] - Z[k]) / dl, gr = (HS[kk] - HS[k]) / dl;
          const y = HS[k] - (ground ? 0.004 : 0.03), nr = ground ? gn(X[k], Z[k]) : UP, c0 = rm.v(X[k], y, Z[k], nr[0], nr[1], nr[2], surf);
          for (let s = 0; s <= 16; s++) {
            const ang = (s / 16) * Math.PI * 2, x = X[k] + Math.cos(ang) * half, z = Z[k] + Math.sin(ang) * half;
            const yy = ground ? y + gh(x, z) - GR[k] : y + ((x - X[k]) * gx + (z - Z[k]) * gz) * gr;
            rm.v(x, yy, z, nr[0], nr[1], nr[2], surf);
            if (s > 0) rm.tri(c0, c0 + s, c0 + s + 1, 0, 1, 0);
          }
        }
      }
      // sinalização (para antes dos cruzamentos)
      for (const mk of marks) {
        const gap = mk.all ? 0 : half + 4;
        for (let k = 0; k < n - 1; k++) {
          const s0 = SS[k], s1 = SS[k + 1];
          if (s1 - s0 < 1e-3) continue;
          const at = (t, o) => [ex(k, o) + (ex(k + 1, o) - ex(k, o)) * t, HS[k] + (HS[k + 1] - HS[k]) * t + mk.dy, ez(k, o) + (ez(k + 1, o) - ez(k, o)) * t];
          for (const [a, b] of intervals(s0, s1, mk.dash, ln.jS, gap)) {
            const ns = Math.max(1, Math.ceil((b - a) / 2));
            for (let i = 0; i < ns; i++) {
              const ta = (a + ((b - a) * i) / ns - s0) / (s1 - s0), tb = (a + ((b - a) * (i + 1)) / ns - s0) / (s1 - s0);
              const c = at((ta + tb) / 2, mk.off);
              if (foreign(pr, c[0], c[2], c[1] - mk.dy, Math.abs(mk.off))) continue;
              quad(rm, at(ta, mk.off + mk.wd / 2), at(tb, mk.off + mk.wd / 2), at(tb, mk.off - mk.wd / 2), at(ta, mk.off - mk.wd / 2), UP, mk.c);
            }
          }
        }
      }

      // estruturas por trecho
      for (let k = 0; k < n - 1; k++) {
        const k1 = k + 1, hi = Math.max(LF[k], LF[k1]), lo = Math.min(LF[k], LF[k1]);
        if (tunnel) {
          const o = half + 0.2;
          for (const sg of [1, -1]) quad(rm, P3(k, sg * o, HS[k] - 0.2), P3(k1, sg * o, HS[k1] - 0.2), P3(k1, sg * o, HS[k1] + TUN_CL), P3(k, sg * o, HS[k] + TUN_CL), side(k, -sg), cTunW);
          quad(rm, P3(k, o, HS[k] + TUN_CL), P3(k1, o, HS[k1] + TUN_CL), P3(k1, -o, HS[k1] + TUN_CL), P3(k, -o, HS[k] + TUN_CL), [0, -1, 0], cTunC);
        } else if (bridge || hi > 0.4) {
          // decisão da mureta a cada ~1 m (trechos longos de uma via contra curtos da outra não deixam sobra nem vão)
          const segL = Math.hypot(X[k1] - X[k], Z[k1] - Z[k]), nsub = Math.max(1, Math.min(24, Math.ceil(segL / 1.0)));
          let tx = X[k1] - X[k], tz = Z[k1] - Z[k]; { const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl; }
          const sx = (t, o) => ex(k, o) + (ex(k1, o) - ex(k, o)) * t, sz = (t, o) => ez(k, o) + (ez(k1, o) - ez(k, o)) * t, sh = (t) => HS[k] + (HS[k1] - HS[k]) * t;
          const S3 = (t, o, y) => [sx(t, o), y, sz(t, o)];
          for (const sg of [1, -1]) {
            const o = sg * half, oi = sg * (half - PAR_W), po = sg * (half + 0.6);
            for (let u = 0; u < nsub; u++) {
              const ta = u / nsub, tb = (u + 1) / nsub, tm = (ta + tb) / 2;
              const ha = sh(ta), hb = sh(tb), mid = sh(tm), mx = sx(tm, o), mz = sz(tm, o);
              // borda dentro de outra pista um pouco mais alta (alça colada no viaduto): a outra cobre, sem mureta nem parede
              // a borda corre rente à outra pista e a decisão oscila: toco solto (≲2 m entre trechos cobertos) some,
              // vão solto (~1 m entre trechos descobertos) fecha
              const inAt = (d) => { const v = nearDy(pr, mx + tx * d, mz + tz * d, mid, -0.1); return v !== null && v > -0.2 && v < 4.5; };
              const dIn = nearDy(pr, mx, mz, mid, -0.1);
              if (dIn !== null && dIn > -0.2 && dIn < 4.5) { if (inAt(-1.1) || inAt(1.1)) continue; }
              else if ((inAt(-1.1) || inAt(-2.2)) && (inAt(1.1) || inAt(2.2))) continue;
              if (twinEdge(pr, mx, mz, mid, tx, tz)) continue;
              // do lado de fora há outra pista quase no mesmo nível: sem guarda-corpo; a face só fecha o degrau entre as duas
              const ox = sx(tm, po), oz = sz(tm, po);
              const dOut = nearDy(pr, ox, oz, mid, -0.15);
              const open = covered(pr, ox, oz, mid) || (dOut !== null && Math.abs(dOut) < 1.5);
              if (open && dOut !== null && dOut > -0.05) continue; // vizinha no mesmo nível ou acima: nada à vista
              const ba = bridge ? ha - DECK_T : gh(sx(ta, o), sz(ta, o)) - 0.3, bb = bridge ? hb - DECK_T : gh(sx(tb, o), sz(tb, o)) - 0.3;
              const topa = open ? ha - 0.02 : ha + PAR_H, topb = open ? hb - 0.02 : hb + PAR_H;
              quad(sm, S3(ta, o, ba), S3(tb, o, bb), S3(tb, o, topb), S3(ta, o, topa), side(k, sg), bridge ? cConc : cRet);
              if (!open) {
                quad(sm, S3(ta, o, ha + PAR_H), S3(tb, o, hb + PAR_H), S3(tb, oi, hb + PAR_H), S3(ta, oi, ha + PAR_H), UP, cConc);
                quad(sm, S3(ta, oi, ha - 0.05), S3(tb, oi, hb - 0.05), S3(tb, oi, hb + PAR_H), S3(ta, oi, ha + PAR_H), side(k, -sg), cConc);
              }
              if (!bridge) walls.push(sx(ta, o), sz(ta, o), sx(tb, o), sz(tb, o), Math.min(ba, bb), open ? Math.max(ha, hb) - 0.3 : Math.max(ha, hb) + PAR_H);
            }
          }
          if (bridge) quad(sm, P3(k, half, HS[k] - DECK_T), P3(k1, half, HS[k1] - DECK_T), P3(k1, -half, HS[k1] - DECK_T), P3(k, -half, HS[k] - DECK_T), [0, -1, 0], cConcD);
        } else if (lo < -0.4) {
          // trincheira: muro de contenção dos dois lados, topo um pouco acima do chão
          for (const sg of [1, -1]) {
            const oi = sg * half, oo = sg * (half + 0.3);
            const t0 = Math.max(gh(ex(k, oi), ez(k, oi)), gh(ex(k, oo), ez(k, oo))) + 0.45, t1 = Math.max(gh(ex(k1, oi), ez(k1, oi)), gh(ex(k1, oo), ez(k1, oo))) + 0.45;
            quad(sm, P3(k, oi, HS[k] - 0.2), P3(k1, oi, HS[k1] - 0.2), P3(k1, oi, t1), P3(k, oi, t0), side(k, -sg), cRet);
            quad(sm, P3(k, oi, t0), P3(k1, oi, t1), P3(k1, oo, t1), P3(k, oo, t0), UP, cConc);
            quad(sm, P3(k, oo, t0 - 1), P3(k1, oo, t1 - 1), P3(k1, oo, t1), P3(k, oo, t0), side(k, sg), cRet);
            walls.push(ex(k, oo), ez(k, oo), ex(k1, oo), ez(k1, oo), Math.min(HS[k], HS[k1]) - 0.2, Math.max(t0, t1));
          }
        }
      }
      // pilares da ponte (posições fixas no comprimento da via: iguais em todos os blocos)
      if (bridge) {
        const sA = SS[0], sB = SS[n - 1], Lt = ln.pts[ln.pts.length - 1][3];
        const at = (s) => {
          let k = 0;
          while (k < n - 2 && SS[k + 1] < s) k++;
          const t = (s - SS[k]) / Math.max(1e-6, SS[k + 1] - SS[k]);
          const cx = X[k] + (X[k + 1] - X[k]) * t, cz = Z[k] + (Z[k + 1] - Z[k]) * t;
          let tx = X[k + 1] - X[k], tz = Z[k + 1] - Z[k]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
          const top = HS[k] + (HS[k + 1] - HS[k]) * t - DECK_T, b = Math.min(half * 0.5, 3.2);
          const c4 = [[0.7, b], [-0.7, b], [-0.7, -b], [0.7, -b]].map(([u, v]) => [cx + tx * u - tz * v, cz + tz * u + tx * v]);
          return { cx, cz, top, c4 };
        };
        for (let s0 = Math.ceil((sA - PIER_STEP / 2) / PIER_STEP) * PIER_STEP + PIER_STEP / 2; s0 < sB; s0 += PIER_STEP) {
          // pilar não fica em cima de outra pista mais baixa: escorrega até 12 m ao longo do viaduto, senão fica sem
          let pos = null;
          for (const dsh of [0, 3, -3, 6, -6, 9, -9, 12, -12]) {
            const s = s0 + dsh;
            if (s < 8 || s > Lt - 8 || s < sA || s > sB) continue;
            const c = at(s);
            if ([[c.cx, c.cz], ...c.c4].some(([x, z]) => onLower(pr, x, z, c.top))) continue;
            pos = c; break;
          }
          if (!pos) continue;
          const { cx, cz, top, c4 } = pos, g = gh(cx, cz), bot = g - 0.6;
          if (top - g < 2.5) continue;
          for (let i = 0; i < 4; i++) {
            const p = c4[i], q = c4[(i + 1) % 4], mx = (p[0] + q[0]) / 2 - cx, mz = (p[1] + q[1]) / 2 - cz, ml = Math.hypot(mx, mz);
            quad(sm, [p[0], bot, p[1]], [q[0], bot, q[1]], [q[0], top, q[1]], [p[0], top, p[1]], [mx / ml, 0, mz / ml], cPier);
            walls.push(p[0], p[1], q[0], q[1], bot, top);
          }
        }
      }
      // emboque: parede de cabeça sobre a boca do túnel, nas pontas que dão para fora
      if (tunnel) {
        for (const [k, real, open, dir] of [[0, piece.start, ln.open0, -1], [n - 1, piece.end, ln.open1, 1]]) {
          if (!real || !open) continue;
          const kk = dir < 0 ? 1 : n - 2;
          let tx = (X[k] - X[kk]), tz = (Z[k] - Z[kk]); const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl; // para fora
          const o = half + 0.6, nx = -tz, nz = tx, bot = HS[k] + TUN_CL - 0.3;
          const gl = gh(X[k] + nx * o, Z[k] + nz * o), gr = gh(X[k] - nx * o, Z[k] - nz * o);
          const top = Math.max(gl, gr, GR[k]) + 0.6;
          if (top <= bot) continue;
          const A = (u, back) => [X[k] + nx * u - tx * back, 0, Z[k] + nz * u - tz * back];
          const face = (back, nrm) => {
            const a = A(o, back), b = A(-o, back);
            quad(sm, [a[0], bot, a[2]], [b[0], bot, b[2]], [b[0], top, b[2]], [a[0], top, a[2]], nrm, cPortal);
          };
          face(0, [tx, 0, tz]); face(0.7, [-tx, 0, -tz]);
          const a0 = A(o, 0), b0 = A(-o, 0), a1 = A(o, 0.7), b1 = A(-o, 0.7);
          quad(sm, [a0[0], top, a0[2]], [b0[0], top, b0[2]], [b1[0], top, b1[2]], [a1[0], top, a1[2]], UP, cConc);
          quad(sm, [a0[0], bot, a0[2]], [b0[0], bot, b0[2]], [b1[0], bot, b1[2]], [a1[0], bot, a1[2]], [0, -1, 0], cConcD);
        }
      }

      // furo no chão (trincheira), calçada pintada e eixos para o pedestre: só onde a via está no nível do chão
      if (!tunnel && !bridge) {
        let run = null;
        for (let k = 0; k < n; k++) {
          if (LF[k] < -0.25) { (run ??= []).push([X[k] / m, Z[k] / m]); } else if (run) { holes.push({ pts: run, hw: (half + 0.15) / m }); run = null; }
        }
        if (run) holes.push({ pts: run, hw: (half + 0.15) / m });
      }
      if (!st.rail && !bridge && !tunnel && ln.key !== 'track' && ln.key !== 'pedestrian' && ln.key !== 'service') {
        let run = null;
        for (let k = 0; k < n; k++) {
          if (Math.abs(LF[k]) < 0.5) (run ??= []).push([X[k] / m, Z[k] / m]); else if (run) { if (run.length > 1) paint.push({ pts: run, w: ln.w }); run = null; }
        }
        if (run && run.length > 1) paint.push({ pts: run, w: ln.w });
      }
      if (!st.rail && !ln.kind && ln.w < 10.5) {
        for (let k = 0; k < n - 1; k++) if (Math.abs(LF[k]) < 0.3 && Math.abs(LF[k + 1]) < 0.3) streets.push(X[k], Z[k], X[k + 1], Z[k + 1], half);
      }
    }
  }
  // cantos arredondados nos cruzamentos do nível do chão: preenche entre a borda de um braço e a do vizinho
  for (const j of model.junctions || []) {
    const c = toChunk(j.q);
    if (c[0] < 0 || c[0] >= E || c[1] < 0 || c[1] >= E) continue; // cada cruzamento é feito por um bloco só
    const cx = c[0] * m, cz = c[1] * m;
    const arms = j.arms.map((A) => {
      const e = toChunk([j.q[0] + A.d[0], j.q[1] + A.d[1]]), dx = e[0] - c[0], dz = e[1] - c[1], l = Math.hypot(dx, dz) || 1;
      return { ...A, x: dx / l, z: dz / l, a: Math.atan2(dz, dx), len: l * m };
    }).sort((p, q) => p.a - q.a);
    for (let i = 0; i < arms.length; i++) {
      const A = arms[i], B = arms[(i + 1) % arms.length];
      let th = B.a - A.a; if (th <= 0) th += Math.PI * 2;
      if (th < 0.45 || th > 2.9) continue; // ramos quase paralelos (bifurcação) ou em linha reta: nada a arredondar
      const hA = A.w / 2, hB = B.w / 2;
      // bordas voltadas uma para a outra: A deslocada para o lado de B, B para o lado de A
      const nAx = -A.z, nAz = A.x, nBx = B.z, nBz = -B.x;
      const ax = cx + nAx * hA, az = cz + nAz * hA, bx = cx + nBx * hB, bz = cz + nBz * hB;
      const den = A.x * B.z - A.z * B.x;
      if (Math.abs(den) < 1e-4) continue;
      const tA = ((bx - ax) * B.z - (bz - az) * B.x) / den, Px = ax + A.x * tA, Pz = az + A.z * tA;
      const minor = Math.min(A.rank, B.rank), r = minor >= 3 ? 9 : minor >= 1 ? 6 : 4;
      const tn = Math.tan(th / 2), tl = Math.min(r / tn, A.len * 0.8, B.len * 0.8, 30), rr = tl * tn;
      const TAx = Px + A.x * tl, TAz = Pz + A.z * tl, TBx = Px + B.x * tl, TBz = Pz + B.z * tl;
      const bl = Math.hypot(A.x + B.x, A.z + B.z) || 1, dO = rr / Math.sin(th / 2);
      const Ox = Px + ((A.x + B.x) / bl) * dO, Oz = Pz + ((A.z + B.z) / bl) * dO;
      const a0 = Math.atan2(TAz - Oz, TAx - Ox); let a1 = Math.atan2(TBz - Oz, TBx - Ox), da = a1 - a0;
      if (da > Math.PI) da -= Math.PI * 2; if (da < -Math.PI) da += Math.PI * 2;
      const lo = A.rank <= B.rank ? A : B, cl = col(lo.col, lo.tone), steps = Math.max(2, Math.ceil(Math.abs(da) / 0.2));
      const yv = (x, z) => gh(x, z) + 0.2;
      const nr = gn(Px, Pz), i0 = rm.v(Px, yv(Px, Pz), Pz, nr[0], nr[1], nr[2], cl);
      for (let k = 0; k <= steps; k++) {
        const t = a0 + (da * k) / steps, x = Ox + Math.cos(t) * rr, z = Oz + Math.sin(t) * rr, n2 = gn(x, z);
        rm.v(x, yv(x, z), z, n2[0], n2[1], n2[2], cl);
        if (k > 0) rm.tri(i0, i0 + k, i0 + k + 1, 0, 1, 0);
      }
    }
  }
  return { streets, walls, holes, paint };
}

// trechos pintados de [s0,s1]: tracejado por comprimento global e cortado perto dos cruzamentos
function intervals(s0, s1, dash, jS, gap) {
  let out = [];
  if (!dash) out.push([s0, s1]);
  else {
    const [on, per] = dash;
    let t = s0;
    while (t < s1) {
      const ph = ((t % per) + per) % per;
      if (ph < on) { const b = Math.min(s1, t + (on - ph)); if (b - t > 0.05) out.push([t, b]); t = b + 1e-6; } else t += per - ph;
    }
  }
  if (gap > 0) {
    for (const j of jS) {
      if (j + gap < s0 || j - gap > s1) continue;
      const nx = [];
      for (const [a, b] of out) {
        if (b <= j - gap || a >= j + gap) { nx.push([a, b]); continue; }
        if (a < j - gap) nx.push([a, j - gap]);
        if (b > j + gap) nx.push([j + gap, b]);
      }
      out = nx;
    }
  }
  return out;
}
