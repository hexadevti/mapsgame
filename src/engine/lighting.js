// Iluminação pública e rede elétrica (camada "Iluminação pública"): onde há poste, de que tipo, e por onde passa fio.
//
// DADO (conferido em tiles reais do Overture, tema `base`, camada `infrastructure`, que repete o OpenStreetMap):
//  - class = street_lamp (ponto): a luminária mapeada uma a uma. Cobertura muito desigual: Paris ~9500 num tile
//    z13, Berlim ~3800, Amsterdã ~1300, Barcelona ~1050, Manhattan ~870; São Paulo 43, Curitiba 11, Tóquio 17.
//  - class = power_pole / utility_pole (ponto) e minor_line (linha): a rede de DISTRIBUIÇÃO aérea, a que corre
//    nos postes da rua. Quase nunca é mapeada, nem onde ela existe em toda rua (São Paulo: 0; Tóquio: 25 postes);
//    aparece em parte dos EUA (Queens 93, São Francisco 66; Manhattan, que é subterrânea, 0).
//  - class = power_line (linha) e power_tower (ponto): a TRANSMISSÃO (alta tensão). É bem mapeada no mundo todo
//    (periferia de São Paulo: 134 torres num tile), com a tensão em source_tags.voltage. Cada vértice da linha
//    é um apoio (torre). class = cable é linha enterrada: não se desenha.
// Ou seja: a alta tensão sai do mapa; a luminária sai do mapa onde foi mapeada; "tem fio no poste?" o mapa não
// diz, e sai de uma regra por região corrigida pelo que houver de indício no tile.
//
// REGRAS
//  1. Fiação aérea ou enterrada (overhead): na América Latina, Japão, Índia, sudeste da Ásia e África a
//     distribuição urbana é aérea: o poste da rua carrega a rede e a luminária. Na Europa ocidental, Hong Kong e
//     Singapura é enterrada: a rua só tem a coluna de iluminação. No resto (EUA, Canadá, Austrália, leste europeu,
//     China…) varia de bairro para bairro, e vale o indício: postes de rede mapeados no tile (8 ou mais) = aérea.
//     O mesmo indício, mais forte (25), vira aérea um tile de região enterrada.
//  2. Altura e vão (projeto de iluminação viária, EN 13201 / NBR 5101: o vão é 3,5 a 4 x a altura de montagem):
//     via expressa 12 m a cada 40 m; arterial 10 m a cada 35 m; coletora 9 m a cada 35 m; rua local 8 m a cada
//     32 m; calçadão: lanterna de topo de 4,5 m a cada 20 m. Via de serviço e trilha não têm iluminação pública.
//  3. Arranjo: pista de mão única (uma das pistas de uma via dupla, alça) tem uma fileira, do lado de fora (o da
//     calçada: direita na mão direita). Pista de mão dupla com 12 m ou mais tem fileira dos dois lados, em
//     ziguezague. As outras, um lado só — sempre o mesmo lado para a mesma direção de rua, para os pedaços em que
//     o mapa divide a rua concordarem. O poste fica na calçada, a 1 m do meio-fio.
//  4. Rede aérea: o poste é o de concreto da distribuidora (9 m), com a luminária num braço; um em cada ~6 tem
//     transformador. Os fios seguem a fileira de poste em poste (média tensão na cruzeta, baixa tensão e
//     telecomunicação abaixo) e, na ponta de cada fileira, emendam no poste mais próximo de outra rua: a rede é
//     uma malha, atravessa a esquina. Via expressa e calçadão não levam rede: têm coluna própria.
//  5. O poste só existe onde cabe e onde há cidade: fora de prédio, fora do leito de qualquer via, com prédio a
//     menos de ~70 m (iluminação pública acompanha a ocupação; estrada no campo é escura), e não em ponte nem
//     túnel (a iluminação da obra é outra peça).
//  6. Luminária mapeada vale antes da deduzida: fica onde o mapa diz e tira as deduzidas em volta. Perto de uma
//     via ela é coluna da altura da via, voltada para o eixo; longe (praça, parque), lanterna de topo. Em região
//     de rede aérea, a mapeada junto de rua com rede sai: quem ilumina ali é o poste da fileira.
//  7. Transmissão: uma torre em cada vértice da linha, com a cruzeta na bissetriz; altura pela tensão (38 m de
//     200 kV para cima, 28 m de 60 kV para cima, 24 m sem tensão informada); minor_line é poste simples.
//
// As fileiras são calculadas uma vez por tile do mapa (z14), em metros do tile: os 16 blocos dentro dele pegam
// os mesmos postes e cada um fica com os que caem nele. O fio é do bloco do poste em que ele começa.

import { polygons, clipLine } from './tiles.js';
import { occupancy } from './mesh.js';
import { overtureInfra } from './overture.js';
import { section, STYLE } from './roads.js';
import { regionOf } from '../life/common.js';

export const POST = { POLE: 0, POLE_TR: 1, COLUMN: 2, TOP: 3, TOWER: 4, BARE: 5 };
export const WIRE = { STREET: 0, HV: 1, HV_CUT: 2, MINOR: 3 }; // HV_CUT: vão cortado na borda do tile (sem flecha)
export const POLE_H = 9;

const SPEC = { // regra 2
  motorway: { H: 12, gap: 40 }, trunk: { H: 12, gap: 40 }, primary: { H: 10, gap: 35 }, secondary: { H: 10, gap: 35 },
  tertiary: { H: 9, gap: 35 }, minor: { H: 8, gap: 32 }, busway: { H: 8, gap: 32 }, pedestrian: { H: 4.5, gap: 20, top: true },
};
const WIRED = new Set(['primary', 'secondary', 'tertiary', 'minor', 'busway']); // regra 4
const CORNER_R = 7, SET = 1.0, BOTH_W = 12, URBAN = 48, MIN_LEN = 25;
const AERIAL = new Set(['br', 'mx', 'la', 'jp', 'in', 'sea', 'af']);

/** Regra 1: a distribuição é aérea neste ponto? `evidence` = postes de rede mapeados no tile do Overture. */
export function overhead(lat, lng, evidence) {
  const id = regionOf(lat, lng).id;
  if (lat > 1.15 && lat < 1.48 && lng > 103.6 && lng < 104.1) return evidence >= 25; // Singapura
  if (AERIAL.has(id)) return true;
  const buried = id === 'uk' || id === 'hk' || (id === 'eu' && lat >= 35 && lat <= 71.5 && lng >= -11 && lng <= 24.5);
  return evidence >= (buried ? 25 : 8);
}

const powerCache = new WeakMap();
/** Tile do Overture -> { extent, lamps, poles, lines: [{ pts, minor, volt }] } (unidades do tile lido). */
export function adaptPower(t) {
  const lamps = [], lines = [];
  let poles = 0;
  for (const ft of t.features) {
    const p = ft.props, c = p.class;
    if (Number(p.level) < 0) continue;
    if (ft.type === 1) {
      if (c === 'street_lamp') { for (const r of ft.geom) for (const q of r) lamps.push(q); }
      else if (c === 'power_pole' || c === 'utility_pole') poles++;
    } else if (ft.type === 2 && (c === 'power_line' || c === 'minor_line')) {
      let tags = {};
      try { tags = JSON.parse(p.source_tags || '{}'); } catch { /* etiqueta ilegível: vale a linha */ }
      if (tags.location === 'underground' || tags.location === 'underwater') continue;
      const volt = Math.max(0, ...String(tags.voltage || '').split(';').map((v) => parseFloat(v) || 0));
      if (c === 'minor_line') poles += 5;
      for (const g of ft.geom) if (g.length > 1) lines.push({ pts: g, minor: c === 'minor_line', volt });
    }
  }
  return { extent: t.extent, lamps, poles, lines };
}
/** Luminárias, indício de rede aérea e linhas do tile do Overture que cobre z/x/y (z, x, y do tile lido). */
export async function powerData(z, x, y) {
  const t = await overtureInfra(z, x, y);
  let r = powerCache.get(t);
  if (!r) powerCache.set(t, (r = { z: t.z, x: t.x, y: t.y, ...adaptPower(t) }));
  return r;
}

const models = new Map();
/** modelo das fileiras de um tile do mapa (um por chave; os blocos do tile dividem) */
export function lightModel(key, build) {
  let m = models.get(key);
  if (m) { models.delete(key); models.set(key, m); return m; }
  models.set(key, (m = build()));
  while (models.size > 4) models.delete(models.keys().next().value);
  return m;
}

/**
 * Postes e fios de rua de um tile do mapa. Tudo em metros do tile (x = leste, z = sul):
 *   transportation, building   camadas do tile (cruas), k / kb = metros por unidade de cada uma
 *   lamps: [[x, z], ...]       luminárias mapeadas;  over: rede aérea?  left: mão inglesa?
 * Devolve { posts: [x, z, ax, az, tipo, H] por poste ((ax, az) = para onde aponta o braço), spans: [i, j] por vão }.
 */
export function streetLights({ transportation, building, k, kb, lamps, over, left }) {
  // ---- vias: eixo, meia largura do leito, regra de iluminação
  const roads = [];
  for (const ft of transportation?.features || []) {
    if (ft.type !== 2) continue;
    const p = ft.props;
    if (p.brunnel === 'tunnel') continue;
    let key = p.class;
    if (key === 'path') key = p.subclass === 'pedestrian' ? 'pedestrian' : null;
    const rail = key === 'rail' || key === 'transit';
    if (!rail && !(key && STYLE[key])) continue;
    const sec = rail ? null : section(key, p);
    const spec = rail || p.brunnel ? null : SPEC[key], toM = (q) => [q[0] * k, q[1] * k];
    // `rows`: o eixo recortado ao tile — a fileira de cada tile acaba na borda dele (o vizinho continua dali)
    for (const g of ft.geom) if (g.length > 1) roads.push({ key, p, w: rail ? 4 : sec.w, pts: g.map(toM), spec, rows: spec ? clipLine(g, transportation.extent).map((c) => c.map(toM)) : [] });
  }
  const CELL = 32, PAD = 16, segs = new Map();
  for (const r of roads) for (let i = 1; i < r.pts.length; i++) {
    const a = r.pts[i - 1], b = r.pts[i], s = [a[0], a[1], b[0] - a[0], b[1] - a[1], r.w / 2, r];
    for (let ci = Math.floor((Math.min(a[0], b[0]) - PAD) / CELL), c1 = Math.floor((Math.max(a[0], b[0]) + PAD) / CELL); ci <= c1; ci++) {
      for (let cj = Math.floor((Math.min(a[1], b[1]) - PAD) / CELL), d1 = Math.floor((Math.max(a[1], b[1]) + PAD) / CELL); cj <= d1; cj++) {
        const key = ci * 8191 + cj; let l = segs.get(key); if (!l) segs.set(key, (l = [])); l.push(s);
      }
    }
  }
  // via mais próxima do ponto (até PAD): { d, r, ex, ez } com (ex, ez) = do eixo até o ponto; `lit` = só via iluminada
  const nearRoad = (x, z, lit) => {
    const l = segs.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL));
    let best = null;
    if (l) for (const s of l) {
      if (lit && !s[5].spec) continue;
      const px = x - s[0], pz = z - s[1], d2 = s[2] * s[2] + s[3] * s[3], t = d2 > 0 ? Math.min(1, Math.max(0, (px * s[2] + pz * s[3]) / d2)) : 0;
      const ex = px - s[2] * t, ez = pz - s[3] * t, d = Math.hypot(ex, ez);
      if (d <= PAD && (!best || d - s[4] < best.d - best.r.w / 2)) best = { d, r: s[5], ex, ez };
    }
    return best;
  };
  const onRoad = (x, z) => {
    const l = segs.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL));
    if (l) for (const s of l) {
      const px = x - s[0], pz = z - s[1], d2 = s[2] * s[2] + s[3] * s[3], t = d2 > 0 ? Math.min(1, Math.max(0, (px * s[2] + pz * s[3]) / d2)) : 0;
      if (Math.hypot(px - s[2] * t, pz - s[3] * t) < s[4] + 0.3) return true;
    }
    return false;
  };

  // Esquina: o meio-fio não faz quina, faz um arco (o chanfro que roads.js desenha, raio até 9 m), e a pista ocupa
  // o canto entre as duas ruas. Poste não fica no arco: vai para depois do ponto de tangência. O ponto está no canto
  // quando fica rente ao leito de duas vias que se cruzam (não paralelas) — a folga cresce com o ângulo fechado,
  // como o comprimento da tangente do arco: R (1 + |cos|).
  const inCorner = (x, z) => {
    const l = segs.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL));
    if (!l) return false;
    const near = [];
    for (const s of l) {
      if (!s[5].spec && !STYLE[s[5].key]) continue; // trilho não tem esquina
      const px = x - s[0], pz = z - s[1], d2 = s[2] * s[2] + s[3] * s[3], t = d2 > 0 ? Math.min(1, Math.max(0, (px * s[2] + pz * s[3]) / d2)) : 0;
      const g = Math.hypot(px - s[2] * t, pz - s[3] * t) - s[4], sl = Math.sqrt(d2);
      if (g < CORNER_R * 2 && sl > 0) near.push([g, s[2] / sl, s[3] / sl, s[5]]);
    }
    for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
      const A = near[i], B = near[j];
      if (A[3] === B[3]) continue;
      const cross = Math.abs(A[1] * B[2] - A[2] * B[1]);
      if (cross < 0.24) continue; // em linha (a mesma rua em dois trechos) ou bifurcação: sem arco
      const c = CORNER_R * (1 + Math.abs(A[1] * B[1] + A[2] * B[2])) + SET;
      if (A[0] < c && B[0] < c) return true;
    }
    return false;
  };

  // ---- prédios: onde não cabe poste (regra 5) e onde há cidade
  const polys = [], city = new Set();
  for (const ft of building?.features || []) {
    if (ft.type !== 3) continue;
    for (const g of polygons(ft.geom)) {
      polys.push({ type: 3, geom: [g.outer, ...g.holes] });
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const q of g.outer) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1]; }
      for (let i = Math.floor(x0 * kb / URBAN), i1 = Math.floor(x1 * kb / URBAN); i <= i1; i++) for (let j = Math.floor(z0 * kb / URBAN), j1 = Math.floor(z1 * kb / URBAN); j <= j1; j++) city.add(i * 8191 + j);
    }
  }
  const occ = occupancy(polys, 64 / kb), blocked = (x, z) => occ(x / kb, z / kb);
  const urban = (x, z) => {
    const i = Math.floor(x / URBAN), j = Math.floor(z / URBAN);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (city.has((i + a) * 8191 + j + b)) return true;
    return false;
  };

  // ---- postes aceitos, em grade
  const posts = [], spans = [], rowOf = [], mapped = [], GC = 24, grid = new Map();
  const add = (x, z, ax, az, type, H, row, map) => {
    const id = posts.length / 6, key = Math.floor(x / GC) * 8191 + Math.floor(z / GC);
    posts.push(x, z, ax, az, type, H); rowOf.push(row); mapped.push(map);
    let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(id);
    return id;
  };
  // há poste a menos de rp (qualquer um) ou luminária mapeada a menos de rm?
  const taken = (x, z, rp, rm) => {
    const ci = Math.floor(x / GC), cj = Math.floor(z / GC);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const l = grid.get(i * 8191 + j);
      if (l) for (const id of l) { const d = Math.hypot(posts[id * 6] - x, posts[id * 6 + 1] - z); if (d < rp || (mapped[id] && d < rm)) return true; }
    }
    return false;
  };

  // ---- regra 6: luminárias mapeadas
  for (const q of lamps) {
    const x = q[0], z = q[1];
    if (blocked(x, z) || taken(x, z, 4, 4)) continue;
    const n = nearRoad(x, z, true);
    if (n && over && WIRED.has(n.r.key)) continue;
    if (n && !n.r.spec.top && n.d > 0.5) add(x, z, -n.ex / n.d, -n.ez / n.d, POST.COLUMN, n.r.spec.H, -1, true);
    else add(x, z, 1, 0, POST.TOP, SPEC.pedestrian.H, -1, true);
  }

  // ---- regras 2 a 5: fileiras ao longo das vias, das maiores para as menores
  const ends = [];
  let row = 0;
  const lit = roads.filter((r) => r.spec).sort((a, b) => STYLE[b.key].rank - STYLE[a.key].rank);
  for (const r of lit) for (const P of r.rows) {
    const cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    const len = cum[P.length - 1];
    if (len < MIN_LEN) continue;
    const { H, gap, top } = r.spec, wired = over && WIRED.has(r.key), hw = r.w / 2;
    const ow = r.p.oneway === 1 || r.p.oneway === -1;
    let sides;
    if (ow || r.p.ramp) sides = [(r.p.oneway === -1 ? -1 : 1) * (left ? -1 : 1)];
    else if (r.w >= BOTH_W) sides = [1, -1];
    else { const cx = P[P.length - 1][0] - P[0][0], cz = P[P.length - 1][1] - P[0][1]; sides = [-cz * 0.8 + cx * 0.6 >= 0 ? 1 : -1]; }
    const n = Math.max(1, Math.round(len / gap)), step = len / n;
    sides.forEach((side, si) => {
      row++;
      let prev = -1, seg = 1;
      for (let kq = si ? 1 : 0; kq < n; kq++) {
        const s0 = si ? kq * step : (kq + 0.5) * step; // a segunda fileira fica no meio dos vãos da primeira
        // na esquina o poste recua ao longo da rua até sair do arco do meio-fio
        let x = 0, z = 0, nx = 0, nz = 0, ok = false;
        for (const off of [0, 4, -4, 8, -8, 12, -12, 16, -16]) {
          const s = s0 + off;
          if (s < 0 || s > len) continue;
          seg = 1;
          while (seg < P.length - 1 && cum[seg] < s) seg++;
          const a = P[seg - 1], b = P[seg], sl = cum[seg] - cum[seg - 1];
          if (!(sl > 0)) continue;
          const tx = (b[0] - a[0]) / sl, tz = (b[1] - a[1]) / sl, u = s - cum[seg - 1];
          nx = -tz * side; nz = tx * side; // para fora da pista, do lado da fileira
          x = a[0] + tx * u + nx * (hw + SET); z = a[1] + tz * u + nz * (hw + SET);
          if (!inCorner(x, z)) { ok = true; break; }
        }
        if (!ok) continue;
        if (!urban(x, z) || blocked(x, z) || onRoad(x, z) || taken(x, z, 12, gap * 0.6)) continue;
        let type = top ? POST.TOP : POST.COLUMN;
        if (wired) type = (Math.abs(Math.round(x * 7.3) + Math.round(z * 3.1)) % 6) === 0 ? POST.POLE_TR : POST.POLE;
        const id = add(x, z, -nx, -nz, type, wired ? POLE_H : H, row, false);
        if (wired) {
          if (prev >= 0 && Math.hypot(posts[prev * 6] - x, posts[prev * 6 + 1] - z) <= gap * 2.3) spans.push(prev, id);
          else { if (prev >= 0) ends.push(prev); ends.push(id); }
          prev = id;
        }
      }
      if (prev >= 0) ends.push(prev);
    });
  }

  // ---- regra 4: a ponta de cada fileira emenda no poste de rede mais próximo de outra fileira
  const joined = new Set(), REACH = 50, R = Math.ceil(REACH / GC);
  for (const e of new Set(ends)) {
    const x = posts[e * 6], z = posts[e * 6 + 1], ci = Math.floor(x / GC), cj = Math.floor(z / GC);
    let best = -1, bd = REACH;
    for (let i = ci - R; i <= ci + R; i++) for (let j = cj - R; j <= cj + R; j++) {
      const l = grid.get(i * 8191 + j);
      if (l) for (const id of l) {
        if (rowOf[id] === rowOf[e] || posts[id * 6 + 4] > POST.POLE_TR) continue;
        const d = Math.hypot(posts[id * 6] - x, posts[id * 6 + 1] - z);
        if (d < bd) { bd = d; best = id; }
      }
    }
    if (best < 0) continue;
    const key = Math.min(e, best) * 65536 + Math.max(e, best);
    if (joined.has(key)) continue;
    const bx = posts[best * 6], bz = posts[best * 6 + 1];
    if ([0.25, 0.5, 0.75].some((t) => blocked(x + (bx - x) * t, z + (bz - z) * t))) continue; // o fio não atravessa prédio
    joined.add(key); spans.push(e, best);
  }
  return { posts, spans };
}

/**
 * Transmissão (regra 7) de um bloco. `map(q)` leva um ponto do tile do Overture (unidades dele) a metros do bloco.
 * Devolve { posts: [x, z, ax, az, tipo, H] por apoio dentro do bloco, wires: [x0, z0, x1, z1, tipo, H] por vão }.
 * O vão é do bloco em que cai o meio dele; o que passa da borda do tile é cortado ali (o tile vizinho continua).
 */
export function powerGrid({ lines, extent, map, S }) {
  const posts = [], wires = [], seen = new Set(), E = extent;
  const inside = (p) => p[0] >= 0 && p[0] < S && p[1] >= 0 && p[1] < S;
  for (const ln of lines) {
    const P = ln.pts, H = ln.minor ? POLE_H + 0.5 : ln.volt >= 2e5 ? 38 : ln.volt >= 6e4 ? 28 : 24;
    const dir = (i) => { const a = P[i], b = P[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    for (let i = 0; i < P.length; i++) {
      const q = P[i];
      if (q[0] < 0 || q[0] >= E || q[1] < 0 || q[1] >= E) continue; // do tile vizinho
      const m = map(q);
      if (!inside(m)) continue;
      const key = q[0] * 8192 + q[1];
      if (seen.has(key)) continue;
      seen.add(key);
      const d0 = i > 0 ? dir(i - 1) : dir(i), d1 = i < P.length - 1 ? dir(i) : d0;
      let bx = d0[0] + d1[0], bz = d0[1] + d1[1]; const bl = Math.hypot(bx, bz);
      if (bl < 1e-3) { bx = d0[0]; bz = d0[1]; } else { bx /= bl; bz /= bl; }
      posts.push(m[0], m[1], -bz, bx, ln.minor ? POST.BARE : POST.TOWER, H);
    }
    for (let i = 1; i < P.length; i++) {
      // recorte do vão ao tile (Liang–Barsky)
      const a = P[i - 1], b = P[i], dx = b[0] - a[0], dy = b[1] - a[1];
      let t0 = 0, t1 = 1, ok = true;
      for (const [p, q] of [[-dx, a[0]], [dx, E - a[0]], [-dy, a[1]], [dy, E - a[1]]]) {
        if (p === 0) { if (q < 0) ok = false; } else { const t = q / p; if (p < 0) { if (t > t0) t0 = t; } else if (t < t1) t1 = t; }
      }
      if (!ok || t0 >= t1) continue;
      const A = map([a[0] + dx * t0, a[1] + dy * t0]), B = map([a[0] + dx * t1, a[1] + dy * t1]);
      if (!inside([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2])) continue;
      wires.push(A[0], A[1], B[0], B[1], ln.minor ? WIRE.MINOR : t0 > 0 || t1 < 1 ? WIRE.HV_CUT : WIRE.HV, H);
    }
  }
  return { posts, wires };
}
