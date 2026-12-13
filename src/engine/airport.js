// Aeroportos (camada "Aeroportos"): pistas, taxiways, pátios e helipontos da camada `aeroway` do tile vetorial
// (esquema OpenMapTiles), com a sinalização horizontal de verdade.
//
// O dado: a pista vem como LINHA (o eixo), cortada na borda de cada tile e às vezes partida em vários trechos,
// com `ref` ("17R/35L") e sem largura. Taxiway é linha; pátio e heliponto são polígonos. As regras abaixo são
// do Anexo 14 da ICAO (vol. I, cap. 3 e 5), com as medidas da FAA AC 150/5340-1 onde o Anexo dá uma faixa:
//
//  1. Pista é reta: os trechos de mesmo `ref` que se tocam (nos tiles vizinhos também, seguindo a pista até o
//     fim) viram UM segmento A–B. Comprimento = |AB|.
//  2. Largura: vem do comprimento, pelo número de código da ICAO: < 800 m: 18 m; < 1200: 23; < 1800: 30; daí em
//     diante: 45. O polígono da pista, quando o mapa traz, inclui acostamento e área de parada: é pintado como
//     piso, por baixo, e não mede a pista.
//  3. Designação: o número pintado numa cabeceira é o rumo de quem pousa por ela, em dezenas de graus. Das duas
//     metades do `ref`, fica em cada ponta a que bate com o rumo do eixo; sem `ref`, sai do próprio rumo.
//  4. Cabeceira, a partir da ponta: 6 m livres; faixas de cabeceira de 30 m (4, 6, 8, 12 ou 16 conforme a
//     largura 18/23/30/45/60, com vão duplo no eixo); 12 m; a letra (L/C/R), se houver; o número; 12 m; e aí
//     começa o eixo.
//  5. Eixo: traços de 30 m com vãos de ~20 m, distribuídos entre as duas designações (o vão absorve a sobra).
//     Largura 0,9 m (pista de 45 m ou mais), 0,45 m (30 m) ou 0,3 m.
//  6. Ponto de visada: dois retângulos a 250/300/400 m da cabeceira (pista < 1200 / < 2400 / maior). Pista com
//     menos de 800 m não tem.
//  7. Zona de toque (pista de 1500 m ou mais, 30 m ou mais de largura): pares de barras de 22,5 m a cada 150 m,
//     em código 3-3-2-2-1-1 na pista larga; o par que cairia a menos de 50 m do ponto de visada não existe.
//  8. Faixas laterais contínuas de 0,9 m (pista de 30 m ou mais). Sinalização de pista é branca.
//  9. Taxiway: largura pela maior pista do aeroporto (45 m: 23 m; 30: 15; 23: 10,5; menor: 7,5), eixo amarelo
//     contínuo. Pátio: o polígono do mapa, em concreto. Heliponto: o polígono e um H branco voltado para o norte.
// 10. Terraplenagem: a pista é plana na largura e suave no comprimento, então o relevo sob ela é o perfil do
//     eixo: média do relevo numa janela de 300 m (só dentro da pista), com rampa máxima de 1% (2% na pista de
//     menos de 30 m). O perfil é o da pista INTEIRA, igual visto de qualquer tile. Vale a plataforma (pista +
//     acostamento) e funde com o relevo natural na faixa de pista, ao lado.
// 11. Faixa de pista: área livre de obstáculos em volta da pista, 75 m para cada lado do eixo (40 m na pista de
//     menos de 30 m) e 60 m além de cada ponta; na taxiway, 15 m além da borda. Ali não nasce árvore nem
//     arbusto: é a forma `clear`, que não é pintada.
//
// Saída em unidades do TILE central: formas (polígonos por tipo, na ordem de pintura) e grade() para o relevo.
// Quem desenha (textura do chão e malha recortada no relevo) é o worker; aqui não há cor nem malha.

const MAX_RING = 4;            // até onde a pista é seguida nos tiles vizinhos
const TOL = 3;                 // m: pontas de trechos da mesma pista
const WIDTH_BY_LEN = [[800, 18], [1200, 23], [1800, 30], [Infinity, 45]];
const STRIPES = [[60, 16], [45, 12], [30, 8], [23, 6], [0, 4]];
const TAXI_BY_RWY = [[45, 23], [30, 15], [23, 10.5], [0, 7.5]];
const STATION = 10, WINDOW = 15; // relevo do eixo: estacas de 10 m, média de ±150 m

// fonte de traços numa grade 2 x 4 (x para a direita, y para cima)
const GLYPH = {
  0: [[[0, 0], [2, 0], [2, 4], [0, 4], [0, 0]]],
  1: [[[1, 0], [1, 4]], [[0.3, 3.1], [1, 4]]],
  2: [[[0, 4], [2, 4], [2, 2], [0, 2], [0, 0], [2, 0]]],
  3: [[[0, 4], [2, 4], [2, 0], [0, 0]], [[0.5, 2], [2, 2]]],
  4: [[[0, 4], [0, 2], [2, 2]], [[2, 4], [2, 0]]],
  5: [[[2, 4], [0, 4], [0, 2], [2, 2], [2, 0], [0, 0]]],
  6: [[[2, 4], [0, 4], [0, 0], [2, 0], [2, 2], [0, 2]]],
  7: [[[0, 4], [2, 4], [0.7, 0]]],
  8: [[[0, 0], [2, 0], [2, 4], [0, 4], [0, 0]], [[0, 2], [2, 2]]],
  9: [[[2, 2], [0, 2], [0, 4], [2, 4], [2, 0], [0, 0]]],
  L: [[[0, 4], [0, 0], [2, 0]]],
  C: [[[2, 4], [0, 4], [0, 0], [2, 0]]],
  R: [[[0, 0], [0, 4], [2, 4], [2, 2], [0, 2]], [[0.8, 2], [2, 0]]],
  H: [[[0, 0], [0, 4]], [[2, 0], [2, 4]], [[0, 2], [2, 2]]],
};

const pick = (table, v) => table.find(([min]) => v >= min)[1];
const area2 = (r) => { let a = 0; for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return a; };
/** anel fechado e no sentido dos polígonos externos do tile (área positiva): as formas somam na pintura */
function ring(pts) {
  const r = pts.slice();
  r.push([r[0][0], r[0][1]]);
  if (area2(r) < 0) r.reverse();
  return r;
}

function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
}
const lineDist = (p, line) => { let d = Infinity; for (let i = 1; i < line.length; i++) d = Math.min(d, segDist(p, line[i - 1], line[i])); return d; };

const hasAero = (ly) => !!ly?.features.some((ft) => ft.type !== 1);

// tiles em volta do central + os que as pistas alcançam (regra 1)
async function collect(center, getAero) {
  const tiles = new Map([['0,0', center]]);
  const load = (list) => Promise.all(list.map(async ([dx, dy]) => { tiles.set(`${dx},${dy}`, (await getAero(dx, dy)) || null); }));
  const first = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) first.push([dx, dy]);
  await load(first);
  for (let it = 0; it < 2 * MAX_RING; it++) {
    const need = new Map();
    for (const [k, ly] of tiles) {
      if (!ly) continue;
      const [dx, dy] = k.split(',').map(Number), e = ly.extent;
      for (const ft of ly.features) {
        if (ft.type !== 2 || ft.props.class !== 'runway') continue;
        for (const r of ft.geom) for (const q of [r[0], r[r.length - 1]]) {
          const sx = q[0] < 0 ? -1 : q[0] > e ? 1 : 0, sy = q[1] < 0 ? -1 : q[1] > e ? 1 : 0;
          for (const [ax, ay] of [[sx, 0], [0, sy], [sx, sy]]) {
            if (!ax && !ay) continue;
            const nx = dx + ax, ny = dy + ay, nk = `${nx},${ny}`;
            if (!tiles.has(nk) && Math.max(Math.abs(nx), Math.abs(ny)) <= MAX_RING) need.set(nk, [nx, ny]);
          }
        }
      }
    }
    if (!need.size) break;
    await load([...need.values()]);
  }
  return tiles;
}

// regras 1 e 2: trechos -> pistas { A, B, L, W, dir, right, kA, kB, ref }
function runways(tiles, ext, m) {
  const pieces = [];
  for (const [k, ly] of tiles) {
    if (!ly) continue;
    const [dx, dy] = k.split(',').map(Number), sc = ext / ly.extent, e = ly.extent;
    const T = (q) => [q[0] * sc + dx * ext, q[1] * sc + dy * ext];
    const inR = (q) => q[0] >= 0 && q[0] <= e && q[1] >= 0 && q[1] <= e;
    for (const ft of ly.features) {
      if (ft.props.class !== 'runway' || ft.type !== 2) continue;
      for (const r of ft.geom) {
        if (r.length > 1) pieces.push({ ref: ft.props.ref || '', pts: r.map(T), in0: inR(r[0]), in1: inR(r[r.length - 1]) });
      }
    }
  }
  const tol = TOL / m, par = pieces.map((_, i) => i);
  const find = (i) => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  const touch = (a, b) => lineDist(a.pts[0], b.pts) < tol || lineDist(a.pts[a.pts.length - 1], b.pts) < tol;
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    if (pieces[i].ref === pieces[j].ref && find(i) !== find(j) && (touch(pieces[i], pieces[j]) || touch(pieces[j], pieces[i]))) par[find(i)] = find(j);
  }
  const groups = new Map();
  pieces.forEach((p, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); });

  const out = [];
  for (const g of groups.values()) {
    const pts = g.flatMap((p) => p.pts);
    let A = null, B = null, best = -1;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const d = (pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2;
      if (d > best) { best = d; A = pts[i]; B = pts[j]; }
    }
    const L = Math.sqrt(best) * m;
    if (!(L >= 60)) continue;
    if (A[1] > B[1] || (A[1] === B[1] && A[0] > B[0])) [A, B] = [B, A];   // mesma ordem vista de qualquer tile
    // ponta conhecida: algum trecho termina ali DENTRO do próprio tile (na margem, a pista segue no vizinho)
    const known = (P) => g.some((p) => (p.in0 && Math.hypot(p.pts[0][0] - P[0], p.pts[0][1] - P[1]) < tol)
      || (p.in1 && Math.hypot(p.pts[p.pts.length - 1][0] - P[0], p.pts[p.pts.length - 1][1] - P[1]) < tol));
    const dir = [(B[0] - A[0]) / (L / m), (B[1] - A[1]) / (L / m)];
    const rw = { A, B, L, dir, right: [-dir[1], dir[0]], kA: known(A), kB: known(B), ref: g[0].ref };
    const long = L + (rw.kA && rw.kB ? 0 : 1e4);   // ponta fora do alcance: a pista é mais longa do que se vê
    rw.W = WIDTH_BY_LEN.find(([max]) => long < max)[1];
    rw.long = long;
    out.push(rw);
  }
  return out;
}

// regra 3
function designators(ref, brg) {
  const diff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
  const parts = String(ref).split('/').map((s) => /^(\d{1,2})([LRC])?$/.exec(s.trim().toUpperCase()));
  if (parts.length === 2 && parts[0] && parts[1]) {
    const n0 = Number(parts[0][1]) * 10, fwd = diff(n0, brg) <= diff(n0, brg + 180);
    const [a, b] = fwd ? parts : [parts[1], parts[0]];
    return [{ num: a[1], letter: a[2] || '' }, { num: b[1], letter: b[2] || '' }];
  }
  const n = (x) => String(Math.round((((x % 360) + 360) % 360) / 10) || 36).padStart(2, '0');
  return [{ num: n(brg), letter: '' }, { num: n(brg + 180), letter: '' }];
}

/**
 * Modelo dos aeroportos de um tile vetorial, ou null se o tile não tem nada de aeroporto.
 *   center: camada `aeroway` do tile; getAero(dx, dy): a do vizinho (Promise; null se não há);
 *   m: metros por unidade do tile; getDem(u0, v0, u1, v1): Promise de (u, v) => altitude válida nessa caixa
 *   (unidades do tile).
 * Devolve { shapes: { apron, taxi, tline, rwy, mark, clear }, grade(u, v, h, cell) | null }; cada forma é
 * { g: anéis, x0, y0, x1, y1 }.
 */
const cache = new Map();
export function airportModel(key, center, getAero, m, getDem) {
  if (!hasAero(center)) return Promise.resolve(null);
  let p = cache.get(key);
  if (p) { cache.delete(key); cache.set(key, p); return p; }
  p = build(center, getAero, m, getDem);
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  while (cache.size > 32) cache.delete(cache.keys().next().value);
  return p;
}

async function build(center, getAero, m, getDem) {
  const ext = center.extent, tiles = await collect(center, getAero);
  const rws = runways(tiles, ext, m);
  const shapes = { apron: [], taxi: [], tline: [], rwy: [], mark: [], clear: [] };
  const lim0 = -0.05 * ext, lim1 = 1.05 * ext;
  const add = (kind, g) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of g[0]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    if (x1 < lim0 || y1 < lim0 || x0 > lim1 || y0 > lim1) return;
    shapes[kind].push({ g, x0, y0, x1, y1 });
  };

  // ---- pistas (regras 3 a 8)
  for (const rw of rws) {
    const { L, W } = rw, half = W / 2;
    // referencial de uma ponta: s ao longo da pista (m, a partir da ponta), l para a direita de quem pousa
    const frame = (O, dir) => { const rt = [-dir[1], dir[0]]; return (s, l) => [O[0] + (dir[0] * s + rt[0] * l) / m, O[1] + (dir[1] * s + rt[1] * l) / m]; };
    const rect = (at, kind, s0, s1, l0, l1) => add(kind, [ring([at(s0, l0), at(s1, l0), at(s1, l1), at(s0, l1)])]);
    const glyph = (at, ch, s0, lc, h, gw, t) => {
      const sx = (gw - t) / 2, sy = (h - t) / 4;
      for (const line of GLYPH[ch] || []) for (let i = 1; i < line.length; i++) {
        const a = [lc + (line[i - 1][0] - 1) * sx, s0 + t / 2 + line[i - 1][1] * sy], b = [lc + (line[i][0] - 1) * sx, s0 + t / 2 + line[i][1] * sy];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
        const e = Math.abs(ux) < 1e-6 || Math.abs(uy) < 1e-6 ? t / 2 : 0, nx = -uy * t / 2, ny = ux * t / 2;   // canto reto fechado
        const p0 = [a[0] - ux * e, a[1] - uy * e], p1 = [b[0] + ux * e, b[1] + uy * e];
        add('mark', [ring([at(p0[1] + ny, p0[0] + nx), at(p1[1] + ny, p1[0] + nx), at(p1[1] - ny, p1[0] - nx), at(p0[1] - ny, p0[0] - nx)])]);
      }
    };
    const fromA = frame(rw.A, rw.dir), fromB = frame(rw.B, [-rw.dir[0], -rw.dir[1]]);
    rect(fromA, 'rwy', 0, L, -half, half);
    { const c = W >= 30 ? 75 : 40; rect(fromA, 'clear', rw.kA ? -60 : 0, L + (rw.kB ? 60 : 0), -c, c); }   // regra 11
    if (W >= 30) { rect(fromA, 'mark', 0, L, half - 0.9, half); rect(fromA, 'mark', 0, L, -half, -half + 0.9); }   // regra 8

    const brg = Math.atan2(rw.dir[0], -rw.dir[1]) * 180 / Math.PI;
    const des = designators(rw.ref, brg);
    const long = rw.long, cl = [0, 0];
    for (const [e, at, known] of [[0, fromA, rw.kA], [1, fromB, rw.kB]]) {
      if (!known) continue;
      // regra 4: faixas de cabeceira
      const n = pick(STRIPES, W), a = (W - 1.8) / (2 * n);
      if (L > 160) for (let k = 0; k < n / 2; k++) for (const sd of [1, -1]) rect(at, 'mark', 6, 36, sd * (a + 2 * a * k), sd * (2 * a + 2 * a * k));
      let s = L > 160 ? 48 : 6;
      const d = des[e], h0 = W >= 30 ? 18 : W >= 23 ? 12 : 9;
      const h = Math.min(h0, (W - 4) / (d.num.length * 0.36 + (d.num.length - 1) * 0.2), L / 8), gw = h * 0.36, gap = h * 0.2, t = h / 10;
      if (d.letter) { glyph(at, d.letter, s, 0, h, gw, t); s += h + 6; }
      const tot = d.num.length * gw + (d.num.length - 1) * gap;
      for (let i = 0; i < d.num.length; i++) glyph(at, d.num[i], s, -tot / 2 + gw / 2 + i * (gw + gap), h, gw, t);
      s += h;
      cl[e] = s + 12;
      if (long < 800) continue;
      // regra 6: ponto de visada
      const sa = long < 1200 ? 250 : long < 2400 ? 300 : 400;
      const [al, aw, inner] = long < 1200 ? [30, 6, 9] : W >= 45 && long >= 2400 ? [60, 10, 18] : [45, 9, 18];
      const bw = Math.min(aw, half - inner / 2 - 1.5), fits = (x) => x < L / 2 - 20;
      const aim = bw >= 1.5 && fits(sa + al);
      if (aim) for (const sd of [1, -1]) rect(at, 'mark', sa, sa + al, sd * inner / 2, sd * (inner / 2 + bw));
      // regra 7: zona de toque
      if (long >= 1500 && W >= 30) {
        const bars = [3, 3, 2, 2, 1, 1], last = long < 2400 ? 5 : 6;
        for (let k = 1; k <= last; k++) {
          const st = 150 * k;
          if (!fits(st + 22.5) || (aim && st + 22.5 > sa - 50 && st < sa + al + 50)) continue;
          const nb = W >= 45 ? bars[k - 1] : 1, w1 = W >= 45 ? 1.8 : 3;
          for (let b = 0; b < nb; b++) for (const sd of [1, -1]) {
            const l0 = inner / 2 + b * (w1 + 1.5);
            if (l0 + w1 <= half - 1.5) rect(at, 'mark', st, st + 22.5, sd * l0, sd * (l0 + w1));
          }
        }
      }
    }
    // regra 5: eixo, medido a partir de A
    const cw = (W >= 45 ? 0.9 : W >= 30 ? 0.45 : 0.3) / 2, c0 = cl[0], c1 = L - cl[1], span = c1 - c0;
    if (span >= 30) {
      if (rw.kA && rw.kB) {
        let n = Math.max(1, Math.round((span + 20) / 50));
        while (n > 1 && (span - 30 * n) / (n - 1) < 12) n--;
        const gap = n > 1 ? (span - 30 * n) / (n - 1) : 0, off = n > 1 ? 0 : (span - 30) / 2;
        for (let i = 0; i < n; i++) rect(fromA, 'mark', c0 + off + i * (30 + gap), c0 + off + i * (30 + gap) + 30, -cw, cw);
      } else if (rw.kA) for (let s = c0; s + 30 <= c1; s += 50) rect(fromA, 'mark', s, s + 30, -cw, cw);
      else if (rw.kB) for (let s = cl[1]; s + 30 <= L; s += 50) rect(fromB, 'mark', s, s + 30, -cw, cw);
    }
  }

  // ---- taxiways, pátios e helipontos do tile central (regra 9)
  const wMax = rws.reduce((a, r) => Math.max(a, r.W), 0);
  const tw = (wMax ? pick(TAXI_BY_RWY, wMax) : 15) / 2 / m, tl = 0.15 / m;
  const ribbon = (kind, pts, hw, round) => {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, nx = -uy * hw, ny = ux * hw, e = round ? 0 : hw;
      add(kind, [ring([[a[0] - ux * e + nx, a[1] - uy * e + ny], [b[0] + ux * e + nx, b[1] + uy * e + ny], [b[0] + ux * e - nx, b[1] + uy * e - ny], [a[0] - ux * e - nx, a[1] - uy * e - ny]])]);
    }
    if (round) for (const q of pts) {   // juntas e pontas redondas: cobrem as curvas e os encontros
      const c = [];
      for (let k = 0; k < 10; k++) c.push([q[0] + Math.cos(k * Math.PI / 5) * hw, q[1] + Math.sin(k * Math.PI / 5) * hw]);
      add(kind, [ring(c)]);
    }
  };
  for (const ft of center.features) {
    const c = ft.props.class;
    if (ft.type === 2 && c === 'taxiway') for (const r of ft.geom) { ribbon('taxi', r, tw, true); ribbon('tline', r, tl, false); ribbon('clear', r, tw + 15 / m, false); }
    else if (ft.type === 3 && c === 'apron') add('apron', ft.geom);
    else if (ft.type === 3 && (c === 'taxiway' || c === 'runway')) add('taxi', ft.geom);
    else if (ft.type === 3 && c === 'helipad') {
      add('taxi', ft.geom);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of ft.geom[0]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
      const h = Math.min(x1 - x0, y1 - y0) * m * 0.45;
      if (h < 2) continue;
      const O = [(x0 + x1) / 2, (y0 + y1) / 2 + h / 2 / m];
      const at = (s, l) => [O[0] + l / m, O[1] - s / m];
      const gw = h * 0.7, t = h / 7, sx = (gw - t) / 2, sy = (h - t) / 4;
      for (const line of GLYPH.H) {
        const a = [(line[0][0] - 1) * sx, t / 2 + line[0][1] * sy], b = [(line[1][0] - 1) * sx, t / 2 + line[1][1] * sy];
        const vert = a[0] === b[0], ex = vert ? 0 : 0, ey = vert ? t / 2 : 0, nx = vert ? t / 2 : 0, ny = vert ? 0 : t / 2;
        add('mark', [ring([at(a[1] - ey - ny, a[0] - ex - nx), at(b[1] + ey - ny, b[0] + ex - nx), at(b[1] + ey + ny, b[0] + ex + nx), at(a[1] - ey + ny, a[0] - ex + nx)])]);
      }
    }
  }

  // ---- relevo (regra 10): só as pistas que chegam perto do tile central
  const near = rws.filter((rw) => {
    const pad = 200 / m;
    return Math.max(rw.A[0], rw.B[0]) > -pad && Math.min(rw.A[0], rw.B[0]) < ext + pad && Math.max(rw.A[1], rw.B[1]) > -pad && Math.min(rw.A[1], rw.B[1]) < ext + pad;
  });
  let grade = null;
  if (near.length && getDem) {
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
    for (const rw of near) for (const q of [rw.A, rw.B]) { u0 = Math.min(u0, q[0]); u1 = Math.max(u1, q[0]); v0 = Math.min(v0, q[1]); v1 = Math.max(v1, q[1]); }
    const dem = await getDem(u0, v0, u1, v1);
    for (const rw of near) {
      const n = Math.max(1, Math.floor(rw.L / STATION)), raw = new Float64Array(n + 1), hs = new Float64Array(n + 1);
      for (let i = 0; i <= n; i++) { const s = i * STATION / m; raw[i] = dem(rw.A[0] + rw.dir[0] * s, rw.A[1] + rw.dir[1] * s); }
      for (let i = 0; i <= n; i++) { let sum = 0, c = 0; for (let j = Math.max(0, i - WINDOW); j <= Math.min(n, i + WINDOW); j++) { sum += raw[j]; c++; } hs[i] = sum / c; }
      // rampa máxima: limitada nos dois sentidos, e a média dos dois (não depende de por onde se começa)
      const g = (rw.W >= 30 ? 0.01 : 0.02) * STATION, fw = hs.slice(), bw = hs.slice();
      for (let i = 1; i <= n; i++) fw[i] = Math.max(fw[i - 1] - g, Math.min(fw[i - 1] + g, fw[i]));
      for (let i = n - 1; i >= 0; i--) bw[i] = Math.max(bw[i + 1] - g, Math.min(bw[i + 1] + g, bw[i]));
      for (let i = 0; i <= n; i++) hs[i] = (fw[i] + bw[i]) / 2;
      rw.prof = (s) => { const f = Math.max(0, Math.min(n, s / STATION)), i = Math.min(n - 1, Math.floor(f)); return hs[i] + (hs[i + 1] - hs[i]) * (f - i); };
    }
    grade = (u, v, h, cell) => {
      for (const rw of near) {
        const px = (u - rw.A[0]) * m, py = (v - rw.A[1]) * m;
        const s = px * rw.dir[0] + py * rw.dir[1], l = Math.abs(px * rw.right[0] + py * rw.right[1]);
        const ds = s < 0 ? -s : s > rw.L ? s - rw.L : 0, dist = ds ? Math.hypot(ds, l) : l;
        // plataforma (pista + acostamento de 7,5 m + folga da malha do chão) e a faixa onde funde com o relevo
        const r0 = rw.W / 2 + 7.5 + 1.5 * cell, r1 = r0 + 45;
        if (dist >= r1) continue;
        const k = dist <= r0 ? 1 : 1 - ((dist - r0) / (r1 - r0)) ** 2 * (3 - 2 * (dist - r0) / (r1 - r0));
        h += (rw.prof(s) - h) * k;
      }
      return h;
    };
  }
  return { shapes, grade, runways: rws };
}
