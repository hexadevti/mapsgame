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
//     telecomunicação abaixo). Via expressa e calçadão não levam rede: têm coluna própria. A rede corre num lado
//     só da rua: na via larga com fileira dos dois lados, a do outro lado é só de iluminação (poste com
//     luminária); na avenida de pista dupla (duas vias de mão única, paralelas e de sentidos opostos, lado a
//     lado), só uma das pistas leva a rede. A rede é uma malha que segue a calçada (padrões de distribuidora —
//     COPEL NTC, CEMIG ND, Light — para rede urbana):
//     a. Continuidade: a rede não se parte por obstáculo, desvia dele. O poste que não coube recua ao longo da
//        calçada; sem lugar, o vão anterior estica (até 2,3 x o vão normal). O vão que não passa (curva, quina de
//        prédio na corda) ganha postes intermediários sobre o meio-fio (vãos de até 7 m), que fazem o fio seguir
//        a calçada. Poste de rede de outra rua a menos de 12 m é aproveitado como nó da fileira (poste comum).
//        A fileira só se parte onde seguir exigiria cruzar a rua no meio da quadra (b).
//     b. Travessia só na esquina: o vão só passa sobre o leito de uma via perto de um cruzamento (vértice
//        com três ramos ou mais, no raio das duas meias larguras + 8 m). No meio da quadra a rede não cruza a
//        rua. A ponta de cada fileira emenda no poste de rede de outra fileira que melhor CONTINUA o rumo dela
//        (o da frente antes do que está ao lado), dentro de 45 m, desde que o vão obedeça b e c.
//     c. Fio não atravessa prédio: cada condutor do vão (e não só o eixo) passa fora das edificações.
//     d. Calçada estreita: com prédio a menos de 1,1 m atrás do poste (onde iria a ponta de trás da cruzeta)
//        ou com o condutor de trás de um vão batendo em prédio, o poste usa a estrutura vertical (de beco):
//        os condutores empilhados num suporte do lado da rua, sem cruzeta nem transformador. Se nem assim o fio
//        passa (prédio no alinhamento do meio-fio: a calçada some), o suporte vai num afastador, que leva os
//        condutores para fora, sobre a beira da pista: 1,1 m, 1,8 m ou 2,5 m, o mais curto que livra o prédio.
//     e. Poste que não conseguiu vão nenhum (nem emendando em qualquer rumo) fica só com a luminária: cruzeta sem
//        fio não existe.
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

// POLE_V: rede vertical; POLE_A, A2, A3: vertical num afastador de 1,1 / 1,8 / 2,5 m (regra 4d); POLE_LAMP: poste de
// concreto só com a luminária (4e)
export const POST = { POLE: 0, POLE_TR: 1, COLUMN: 2, TOP: 3, TOWER: 4, BARE: 5, POLE_V: 6, POLE_LAMP: 7, POLE_A: 8, POLE_A2: 9, POLE_A3: 10 };
// estrutura do poste de rede (nível): 0 cruzeta, 1 vertical, 2 a 4 afastador cada vez mais longo
const BY_LEVEL = [POST.POLE, POST.POLE_V, POST.POLE_A, POST.POLE_A2, POST.POLE_A3], TOP_LEVEL = 4;
const isNet = (t) => t === POST.POLE || t === POST.POLE_TR || BY_LEVEL.includes(t);
/** nível da estrutura de um tipo de poste (0 = cruzeta) */
export const level = (t) => Math.max(0, BY_LEVEL.indexOf(t));
// afastamento (do eixo do poste para o lado da rua) dos condutores de cada nível
export const OFF = [[-0.75, 0.75], [0.2, 0.2], [1.1, 1.1], [1.8, 1.8], [2.5, 2.5]];
const BACK = 1.1, MINSEG = 7;
export const WIRE = { STREET: 0, HV: 1, HV_CUT: 2, MINOR: 3 }; // HV_CUT: vão cortado na borda do tile (sem flecha)
export const POLE_H = 9;

const SPEC = { // regra 2
  motorway: { H: 12, gap: 40 }, trunk: { H: 12, gap: 40 }, primary: { H: 10, gap: 35 }, secondary: { H: 10, gap: 35 },
  tertiary: { H: 9, gap: 35 }, minor: { H: 8, gap: 32 }, busway: { H: 8, gap: 32 }, pedestrian: { H: 4.5, gap: 20, top: true },
};
const WIRED = new Set(['primary', 'secondary', 'tertiary', 'minor', 'busway']); // regra 4
const CORNER_R = 7, SET = 1.0, SETS = [SET, 0.6, 0.35], BOTH_W = 12, URBAN = 48, MIN_LEN = 25;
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
    for (const g of ft.geom) if (g.length > 1) roads.push({ key, p, rail, w: rail ? 4 : sec.w, pts: g.map(toM), spec, rows: spec ? clipLine(g, transportation.extent).map((c) => c.map(toM)) : [] });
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
  // sobre o leito de uma via (sem folga; trilho não conta: a rede cruza a linha férrea na passagem de nível). Da
  // via `own` (a da fileira) só conta a metade de dentro: na curva o vão corta o lado de dentro sem cruzar a rua.
  const onBed = (x, z, own) => {
    const l = segs.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL));
    if (l) for (const s of l) {
      if (s[5].rail) continue;
      const px = x - s[0], pz = z - s[1], d2 = s[2] * s[2] + s[3] * s[3], t = d2 > 0 ? Math.min(1, Math.max(0, (px * s[2] + pz * s[3]) / d2)) : 0;
      if (Math.hypot(px - s[2] * t, pz - s[3] * t) < (s[5] === own ? s[4] * 0.5 : s[4])) return true;
    }
    return false;
  };

  // Esquina (regra 4b): vértice em que chegam três ramos de via ou mais (a rua que passa conta dois, a que
  // termina ali, um), ou em que a via dobra (dois ramos com 55° de virada ou mais: a rua vira a esquina; curva suave não conta). A área
  // dela vai até a soma das duas maiores meias larguras + 8 m.
  const jv = new Map(), JC = 32, junctions = new Map();
  for (const r of roads) {
    if (r.rail) continue;
    const P = r.pts, hw = r.w / 2;
    for (let i = 0; i < P.length; i++) {
      const key = Math.round(P[i][0] * 4) + ',' + Math.round(P[i][1] * 4);
      let v = jv.get(key); if (!v) jv.set(key, (v = [P[i][0], P[i][1], 0, 0, 0, []]));
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= P.length) continue;
        const dx = P[j][0] - P[i][0], dz = P[j][1] - P[i][1], l = Math.hypot(dx, dz);
        v[2]++; if (l > 0) v[5].push(dx / l, dz / l);
      }
      if (hw > v[3]) { v[4] = v[3]; v[3] = hw; } else if (hw > v[4]) v[4] = hw;
    }
  }
  // ...e a ponta de uma via que encosta no eixo de outra (o T em que o vértice comum sumiu na simplificação do tile)
  for (const r of roads) {
    if (r.rail) continue;
    for (const q of [r.pts[0], r.pts[r.pts.length - 1]]) {
      const l = segs.get(Math.floor(q[0] / CELL) * 8191 + Math.floor(q[1] / CELL));
      if (l) for (const s of l) {
        if (s[5] === r || s[5].rail) continue;
        const px = q[0] - s[0], pz = q[1] - s[1], d2 = s[2] * s[2] + s[3] * s[3], t = d2 > 0 ? Math.min(1, Math.max(0, (px * s[2] + pz * s[3]) / d2)) : 0;
        if (Math.hypot(px - s[2] * t, pz - s[3] * t) > s[4] + 1) continue;
        const key = Math.round(q[0] * 4) + ',' + Math.round(q[1] * 4), v = jv.get(key);
        v[2] = Math.max(v[2], 3); if (s[4] > v[3]) { v[4] = v[3]; v[3] = s[4]; } else if (s[4] > v[4]) v[4] = s[4];
        break;
      }
    }
  }
  for (const v of jv.values()) {
    const d = v[5];
    if (v[2] < 2 || (v[2] === 2 && !(d.length === 4 && d[0] * d[2] + d[1] * d[3] > -0.574))) continue;
    const key = Math.floor(v[0] / JC) * 8191 + Math.floor(v[1] / JC);
    let l = junctions.get(key); if (!l) junctions.set(key, (l = [])); l.push([v[0], v[1], v[3] + (v[2] === 2 ? v[3] : v[4]) + 8]);
  }
  const nearJunction = (x, z) => {
    const ci = Math.floor(x / JC), cj = Math.floor(z / JC);
    for (let i = ci - 2; i <= ci + 2; i++) for (let j = cj - 2; j <= cj + 2; j++) {
      const l = junctions.get(i * 8191 + j);
      if (l) for (const q of l) if (Math.hypot(q[0] - x, q[1] - z) < q[2]) return true;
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
  const posts = [], spans = [], rowOf = [], mapped = [], vert = [], GC = 24, grid = new Map();
  const add = (x, z, ax, az, type, H, row, map) => {
    const id = posts.length / 6, key = Math.floor(x / GC) * 8191 + Math.floor(z / GC);
    posts.push(x, z, ax, az, type, H); rowOf.push(row); mapped.push(map); vert.push(0);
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
  // poste de rede de outra fileira a menos de r (o mais perto), ou -1
  const netNear = (x, z, r, row) => {
    const ci = Math.floor(x / GC), cj = Math.floor(z / GC);
    let best = -1, bd = r;
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const l = grid.get(i * 8191 + j);
      if (l) for (const id of l) {
        if (rowOf[id] === row || !isNet(posts[id * 6 + 4])) continue;
        const d = Math.hypot(posts[id * 6] - x, posts[id * 6 + 1] - z);
        if (d < bd) { bd = d; best = id; }
      }
    }
    return best;
  };

  // ---- vãos de rede (regras 4b a 4d). Um apoio é [x, z, ax, az, vertical?] ((ax, az) = braço, para a rua).
  // O trecho de A a B passa fora de prédio (o condutor) ou, com `bed`, só sobre leito de via perto de esquina (o
  // eixo do vão). A cada 1 m.
  const clear = (ax, az, bx, bz, bed, own) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
    for (let i = 0; i <= n; i++) {
      const t = i / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      if (bed ? onBed(x, z, own) && !nearJunction(x, z) : blocked(x, z)) return false;
    }
    return true;
  };
  // pode passar rede de A a B? Devolve [estrutura em A, estrutura em B] (a mais simples que cabe), ou null
  const fits = (A, B, own) => {
    if (!clear(A[0], A[1], B[0], B[1], true, own)) return null;
    for (let sum = A[4] + B[4]; sum <= 2 * TOP_LEVEL; sum++) for (let va = A[4]; va <= TOP_LEVEL; va++) {
      const vb = sum - va;
      if (vb < B[4] || vb > TOP_LEVEL) continue;
      const oa = OFF[va], ob = OFF[vb];
      let ok = true;
      for (let k = 0; k < (va && vb ? 1 : 2) && ok; k++) ok = clear(A[0] + A[2] * oa[k], A[1] + A[3] * oa[k], B[0] + B[2] * ob[k], B[1] + B[3] * ob[k], false);
      if (ok) return [va, vb];
    }
    return null;
  };
  const node = (id) => [posts[id * 6], posts[id * 6 + 1], posts[id * 6 + 2], posts[id * 6 + 3], vert[id]];
  const linked = new Set();
  const link = (i, j, f) => {
    if (f[0] > vert[i]) vert[i] = f[0];
    if (f[1] > vert[j]) vert[j] = f[1];
    spans.push(i, j); linked.add(Math.min(i, j) * 65536 + Math.max(i, j));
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
  const ends = []; // [poste, rumo x, rumo z]: ponta de fileira de rede e para onde ela seguiria
  const OFFS = [0, 3, -3, 6, -6, 9, -9, 12, -12, 16, -16], MID = [0, 3, -3, 6, -6];
  let row = 0;
  const lit = roads.filter((r) => r.spec).sort((a, b) => STYLE[b.key].rank - STYLE[a.key].rank);
  // regra 3: o lado da fileira se mantém de um trecho para o seguinte da mesma rua. O mapa divide a rua em
  // pedaços; se cada um escolhesse o lado pelo próprio rumo, a rede trocaria de calçada (e cruzaria a rua) a cada
  // pedaço numa rua sinuosa. Encadeados = ponta com ponta num vértice só dos dois, virando menos de 55°.
  const vkey = (q) => Math.round(q[0] * 4) + ',' + Math.round(q[1] * 4), tipsAt = new Map();
  for (const r of lit) {
    r.side = 0;
    for (const e of [0, 1]) { const k = vkey(e ? r.pts[r.pts.length - 1] : r.pts[0]); let l = tipsAt.get(k); if (!l) tipsAt.set(k, (l = [])); l.push([r, e]); }
  }
  for (const r0 of lit) {
    if (r0.side) continue;
    const P = r0.pts, cx = P[P.length - 1][0] - P[0][0], cz = P[P.length - 1][1] - P[0][1];
    r0.side = -cz * 0.8 + cx * 0.6 >= 0 ? 1 : -1;
    const stack = [r0];
    while (stack.length) {
      const r = stack.pop();
      for (const e of [0, 1]) {
        const k = vkey(e ? r.pts[r.pts.length - 1] : r.pts[0]), v = jv.get(k), l = tipsAt.get(k);
        if (!v || v[2] !== 2 || !l || l.length !== 2 || v[5].length !== 4) continue;
        if (v[5][0] * v[5][2] + v[5][1] * v[5][3] > -0.574) continue;
        const [n, ne] = l[0][0] === r ? l[1] : l[0];
        if (n === r || n.side) continue;
        n.side = e !== ne ? r.side : -r.side; // fim de um com começo do outro: mesmo sentido, mesmo lado
        stack.push(n);
      }
    }
  }
  // regra 4: avenida de pistas separadas (pistas paralelas lado a lado, a até ~25 m de eixo a eixo: vias de
  // mão única, canaleta de ônibus, pista central). A rede vai numa borda só da avenida: a pista com outra pista
  // do lado da fileira dela (a fileira cairia no canteiro) não leva — a de mão dupla vira a fileira para fora,
  // se lá estiver livre; a pista do meio (com pista dos dois lados) não leva; das duas bordas, só a que tem a
  // calçada olhando para o sul/leste. Alça (ramp) não leva rede: é iluminação de obra viária.
  const dirOf = (r) => (r.p.oneway === -1 ? -1 : 1), isOw = (r) => r.p.oneway === 1 || r.p.oneway === -1;
  // pistas da mesma avenida ficam a até ~25 m de eixo a eixo (a quadra comum é mais funda). Pistas paralelas de
  // 3 a `far` m do ponto, na direção (ux, uz): bit 1 = alguma; bit 2 = de mão única no
  // sentido oposto ao de r, ou de mão dupla (a fileira dela olha para longe de r: é a outra borda)
  const parallel = (r, mx, mz, ux, uz, tx, tz, far) => {
    let f = 0;
    for (let d = 3; d <= far; d += 3) {
      const x = mx + ux * d, z = mz + uz * d, cl = segs.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL));
      if (cl) for (const sg of cl) {
        const o = sg[5];
        if (o === r || !o.spec || o.p.ramp) continue;
        const sl = Math.hypot(sg[2], sg[3]), c = sl > 0 ? (sg[2] * tx + sg[3] * tz) / sl : 0;
        if (Math.abs(c) < 0.7) continue;
        const px = x - sg[0], pz = z - sg[1], t = Math.min(1, Math.max(0, (px * sg[2] + pz * sg[3]) / (sl * sl)));
        if (Math.hypot(px - sg[2] * t, pz - sg[3] * t) >= sg[4] + 1.5) continue;
        f |= 1;
        if (!isOw(o) || c * dirOf(o) * (isOw(r) ? dirOf(r) : 1) < 0) f |= 2;
      }
    }
    return f;
  };
  for (const r of lit) {
    if (r.p.ramp) { r.netOff = true; continue; }
    const ow = isOw(r), P = r.pts;
    let side = ow ? dirOf(r) * (left ? -1 : 1) : r.side, tries = 0, outer = 0, inner = 0, edge = 0, ox = 0, oz = 0;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 4) continue;
      const tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l, nx = -tz * side, nz = tx * side, mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      ox += nx * l; oz += nz * l; tries++;
      const fo = parallel(r, mx, mz, nx, nz, tx, tz, 25), fi = parallel(r, mx, mz, -nx, -nz, tx, tz, 25);
      if (fo) outer++;
      if (fi) inner++;
      if (ow ? !fo && fi & 2 : !fo !== !fi) edge++;
    }
    const most = (n) => tries > 0 && n * 2 >= tries;
    if (!ow && most(outer) && !most(inner)) { r.side = -r.side; side = -side; ox = -ox; oz = -oz; } // mão dupla na borda: fileira para fora
    r.netOff = (most(outer) && (ow || most(inner))) || (most(edge) && ox * 0.6 + oz * 0.8 < 0);
  }
  for (const r of lit) for (const P of r.rows) {
    const cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    const len = cum[P.length - 1];
    if (len < MIN_LEN) continue;
    const { H, gap, top } = r.spec, wiredRoad = over && WIRED.has(r.key), hw = r.w / 2;
    const ow = r.p.oneway === 1 || r.p.oneway === -1;
    let sides;
    if (ow || r.p.ramp) sides = [(r.p.oneway === -1 ? -1 : 1) * (left ? -1 : 1)];
    else if (r.w >= BOTH_W) sides = [r.side, -r.side]; // a primeira leva a rede
    else sides = [r.side];
    const n = Math.max(1, Math.round(len / gap)), step = len / n;
    // ponto da fileira na abscissa s, a `set` do meio-fio: [x, z, nx, nz, tx, tz] ((nx, nz) = para fora da pista;
    // (tx, tz) = rumo da via)
    const at = (s, side, set) => {
      let seg = 1;
      while (seg < P.length - 1 && cum[seg] < s) seg++;
      const a = P[seg - 1], b = P[seg], sl = cum[seg] - cum[seg - 1];
      if (!(sl > 0)) return null;
      const tx = (b[0] - a[0]) / sl, tz = (b[1] - a[1]) / sl, u = s - cum[seg - 1], nx = -tz * side, nz = tx * side;
      return [a[0] + tx * u + nx * (hw + set), a[1] + tz * u + nz * (hw + set), nx, nz, tx, tz];
    };
    sides.forEach((side, si) => {
      row++;
      const wired = wiredRoad && si === 0 && !r.netOff; // rede num lado só da rua
      // lugar do poste em volta de s0, entre lo e hi (recua ao longo da calçada: esquina, prédio, pista; em calçada
      // estreita, chega até 0,35 m do meio-fio): { s, q, id } com id = poste de rede de outra fileira que serve de
      // nó aqui (regra 4a), ou -1 = poste novo
      // rp = distância mínima a outro poste (o intermediário de desvio fica mais perto dos vizinhos)
      const spot = (s0, offs, lo, hi, rp = 12) => {
        for (const d of offs) {
          const s = s0 + d;
          if (s < lo || s > hi) continue;
          for (const set of SETS) {
            const q = at(s, side, set);
            if (!q) break;
            const x = q[0], z = q[1];
            if (inCorner(x, z) || !urban(x, z)) break;
            if (blocked(x, z) || onRoad(x, z)) continue;
            if (wired) { const id = netNear(x, z, Math.min(rp, 12), row); if (id >= 0) return { s, q, id }; }
            if (taken(x, z, rp, gap * 0.6)) break;
            return { s, q, id: -1 };
          }
        }
        return null;
      };
      // o apoio de um lugar, antes de virar poste (vertical se a ponta de trás da cruzeta bate em prédio)
      const probe = (h) => h.id >= 0 ? node(h.id) : [h.q[0], h.q[1], -h.q[2], -h.q[3], blocked(h.q[0] + h.q[2] * BACK, h.q[1] + h.q[3] * BACK) ? 1 : 0];
      const plant = (h) => {
        if (h.id >= 0) return h.id;
        const [x, z, nx, nz] = h.q;
        let type = top ? POST.TOP : POST.COLUMN;
        if (wired) type = (Math.abs(Math.round(x * 7.3) + Math.round(z * 3.1)) % 6) === 0 ? POST.POLE_TR : POST.POLE;
        else if (wiredRoad) type = POST.POLE_LAMP; // o lado sem rede: o mesmo poste, só com a luminária
        const id = add(x, z, -nx, -nz, type, wiredRoad ? POLE_H : H, row, false);
        if (wired) vert[id] = blocked(x + nx * BACK, z + nz * BACK) ? 1 : 0;
        return id;
      };
      const tip = (id, h, back) => ends.push([id, back ? -h.q[4] : h.q[4], back ? -h.q[5] : h.q[5]]);
      // rede do poste ia (lugar ha) até o lugar hb (regra 4a): o vão direto; senão, partido no meio da calçada
      // entre os dois (recursivo, até vãos de MINSEG); sem divisão, de afastador. Devolve { ok, id, h } = o último
      // poste ligado (hb, ou onde a fileira teve de parar)
      const route = (ia, ha, hb, depth) => {
        const A = node(ia), B = probe(hb), d = Math.hypot(B[0] - A[0], B[1] - A[1]);
        if (d <= gap * 2.3) {
          const f = fits(A, B, r);
          if (f) { const ib = plant(hb); link(ia, ib, f); return { ok: true, id: ib, h: hb }; }
        }
        if (hb.s - ha.s >= 2 * MINSEG && depth < 6) {
          const sm = (ha.s + hb.s) / 2, lo = ha.s + MINSEG, hi = hb.s - MINSEG, rp = MINSEG * 0.8;
          const m = spot(sm, MID, lo, hi, rp);
          if (m && m.id !== ia && (m.id < 0 || m.id !== hb.id)) {
            const a1 = route(ia, ha, m, depth + 1);
            return a1.ok ? route(a1.id, m, hb, depth + 1) : a1;
          }
        }
        // sem como dividir e sem afastador que livre o prédio (o contorno dele entra na pista): vai no afastador
        // mais longo, desde que não cruze a rua — a rede não se parte
        if (d <= gap * 2.3 && clear(A[0], A[1], B[0], B[1], true, r)) { const ib = plant(hb); link(ia, ib, [TOP_LEVEL, TOP_LEVEL]); return { ok: true, id: ib, h: hb }; }
        return { ok: false, id: ia, h: ha };
      };
      let prev = -1, hp = null;
      for (let kq = si ? 1 : 0; kq < n; kq++) {
        const s0 = si ? kq * step : (kq + 0.5) * step; // a segunda fileira fica no meio dos vãos da primeira
        const h = spot(s0, OFFS, hp ? hp.s + 6 : 0, len);
        if (!h) continue;
        if (!wired) { plant(h); continue; }
        if (h.id >= 0 && h.id === prev) continue;
        if (prev >= 0) {
          const res = route(prev, hp, h, 0);
          if (res.ok) { prev = res.id; hp = h; continue; }
          tip(res.id, res.h, false); // a fileira se parte aqui: as duas pontas procuram emenda adiante
        }
        prev = plant(h); hp = h;
        tip(prev, h, true);
      }
      if (prev >= 0) tip(prev, hp, false);
    });
  }

  // ---- regra 4b: a ponta de cada fileira emenda no poste de rede de outra fileira que melhor continua o rumo
  // dela (o da frente pesa menos que o do lado; para trás, nada), se o vão couber. Poste que ainda ficou sem fio
  // tenta qualquer rumo; se nada couber, fica só com a luminária (regra 4e).
  const deg = new Map();
  const join = (e, dx, dz, any, REACH) => {
    const R = Math.ceil(REACH / GC), x = posts[e * 6], z = posts[e * 6 + 1], ci = Math.floor(x / GC), cj = Math.floor(z / GC), cand = [];
    for (let i = ci - R; i <= ci + R; i++) for (let j = cj - R; j <= cj + R; j++) {
      const l = grid.get(i * 8191 + j);
      if (l) for (const id of l) {
        if (id === e || (!any && rowOf[id] === rowOf[e]) || !isNet(posts[id * 6 + 4])) continue;
        if (linked.has(Math.min(e, id) * 65536 + Math.max(e, id))) continue;
        const px = posts[id * 6] - x, pz = posts[id * 6 + 1] - z, d = Math.hypot(px, pz);
        if (d > REACH || d < 1) continue;
        const c = any ? 1 : (px * dx + pz * dz) / d;
        if (c < 0) continue;
        cand.push([d / (0.4 + 0.6 * c), id]);
      }
    }
    cand.sort((a, b) => a[0] - b[0]);
    for (const [, id] of cand) { const f = fits(node(e), node(id)); if (f) { link(e, id, f); return true; } }
    for (let c = 0; c < cand.length && c < 4; c++) if (corner(e, cand[c][1])) return true;
    return false;
  };
  // Poste de esquina: a corda entre as pontas de duas ruas que dobram a esquina corta o lote da esquina (o
  // prédio dela). A rede dobra num poste no arco do meio-fio: sai do meio da corda para o lado das duas ruas (a
  // soma dos braços) até achar calçada livre de onde os dois vãos passam.
  const corner = (e, id) => {
    const E = node(e), C = node(id);
    let ux = E[2] + C[2], uz = E[3] + C[3];
    const ul = Math.hypot(ux, uz);
    if (ul < 0.5) return false; // braços opostos: calçadas frente a frente, não é esquina
    ux /= ul; uz /= ul;
    const mx = (E[0] + C[0]) / 2, mz = (E[1] + C[1]) / 2;
    for (let t = 0; t <= 16; t += 2) {
      const x = mx + ux * t, z = mz + uz * t;
      if (blocked(x, z) || onRoad(x, z) || taken(x, z, 5, 0)) continue;
      const M = [x, z, ux, uz, blocked(x - ux * BACK, z - uz * BACK) ? 1 : 0], f1 = fits(E, M);
      const f2 = f1 && fits([x, z, ux, uz, f1[1]], C);
      if (!f2) continue;
      const m = add(x, z, ux, uz, POST.POLE, POLE_H, rowOf[e], false);
      link(e, m, f1); link(m, id, f2);
      return true;
    }
    return false;
  };
  // a ponta procura primeiro perto (45 m), depois mais longe (75 m: a esquina de avenida larga)
  const left2 = ends.filter(([e, dx, dz]) => !join(e, dx, dz, false, 45));
  for (const [e, dx, dz] of left2) join(e, dx, dz, false, 75);
  for (const i of spans) deg.set(i, 1);
  for (let id = 0; id < rowOf.length; id++) {
    if (!isNet(posts[id * 6 + 4]) || deg.has(id)) continue;
    if (join(id, 0, 0, true, 75)) { deg.set(id, 1); deg.set(spans[spans.length - 1], 1); }
  }
  // regra 4d: poste vertical não tem cruzeta nem transformador; 4e: o que não tem fio é só de iluminação
  for (let id = 0; id < vert.length; id++) {
    if (!isNet(posts[id * 6 + 4])) continue;
    if (!deg.has(id)) posts[id * 6 + 4] = POST.POLE_LAMP;
    else if (vert[id]) posts[id * 6 + 4] = BY_LEVEL[vert[id]];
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
