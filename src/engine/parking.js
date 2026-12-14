// Carros estacionados (camada "Carros estacionados"): em que vagas de cada estacionamento do mapa há um carro.
//
// DADO. O tile do OpenFreeMap só traz o estacionamento como ponto (poi). A área vem do Overture, tema `base`
// (base.pmtiles, zoom até 13), camada `infrastructure`, conferida em tiles reais:
//  - class = parking: o polígono do estacionamento; class = parking_space: uma vaga (quando alguém mapeou vaga por
//    vaga) — mas há "vagas" de centenas de m², que são estacionamentos marcados com a etiqueta errada;
//  - level < 0 e source_tags.parking = underground / multi-storey / rooftop / carports…: o carro não fica à vista
//    no chão. Em São Paulo um terço dos polígonos é garagem subterrânea de prédio.
// Os corredores vêm do tile do mapa: transportation, class = service, service = parking_aisle.
//
// REGRAS (projeto de estacionamento: vaga a 90° de 2,5 x 5,0 m e corredor de mão dupla de 6 m, que é o padrão
// europeu e o usual no Brasil; o americano, 9 x 18 pés com corredor de 24, dá quase o mesmo módulo):
//  1. A vaga é perpendicular ao corredor, dos dois lados dele: o centro fica a 3 m (meio corredor) + 2,5 m (meia
//     vaga) do eixo, e as vagas se repetem a cada 2,5 m ao longo dele.
//  2. Módulo = vaga + corredor + vaga = 16 m. Estacionamento sem corredor no mapa é preenchido em fileiras ao longo
//     do lado mais comprido, nesse módulo (duas fileiras de costas uma para a outra entre dois corredores).
//  3. Faixa estreita (< 4,2 m: recuo de rua) é estacionamento paralelo ao meio-fio: vaga de 6,0 x 2,3 m em fila.
//  4. Vaga só existe inteira dentro do polígono, fora de prédio, fora do leito de qualquer via (o corredor
//     inclusive) e sem encostar em outra vaga. Vaga mapeada uma a uma vale antes das deduzidas.
//  5. A área inteira é de vagas: o que os corredores mapeados não alcançam é preenchido pela regra 2, com as
//     fileiras paralelas aos corredores que existem (a direção que soma mais comprimento) e o módulo em fase com
//     um deles — as fileiras novas continuam o desenho do que foi mapeado. A regra 4 tira o que não cabe.
//  6. Toda vaga (ocupada ou não, e as da folga além do bloco) é demarcada no piso: uma linha de cada lado dela — a
//     do meio serve às duas vizinhas — e, na vaga paralela ao meio-fio, uma linha em cada ponta.
//  7. Nem toda vaga está ocupada: cada uma tem uma ordem de chegada (0 = a primeira a encher); a camada mostra as
//     que estão abaixo da lotação da hora. Cada estacionamento enche mais ou menos que a média.
//
// Tudo sai do dado do tile, sem depender do bloco: blocos vizinhos calculam as mesmas vagas na emenda e cada um
// fica com as que têm o centro dentro dele.

import { overtureInfra } from './overture.js';

const SW = 2.5, SL = 5.0, AISLE = 6.0, MODULE = 2 * SL + AISLE; // vaga a 90°, corredor, módulo
const PAR_L = 6.0, PAR_W = 2.3, NARROW = 4.2;                   // vaga paralela ao meio-fio
const SPACE_MAX = 40;                                           // m²: acima disso a "vaga" é um estacionamento
const MARGIN = 30;                                              // m além do bloco em que as vagas são calculadas
const COVERED = new Set(['underground', 'multi-storey', 'rooftop', 'carports', 'garage_boxes', 'garage', 'sheds']);
const MIX = [0.4, 0.65, 0.87, 0.95, 1]; // hatch, sedã, SUV, picape, van (os 5 primeiros de VTYPES), acumulado

/** Tile do Overture -> { extent, lots: [{ rings, space }] } só com o que fica a céu aberto, no chão. */
export function adaptParking(layers) {
  const ly = layers.infrastructure, lots = [];
  if (!ly) return { extent: 4096, lots };
  for (const ft of ly.features) {
    const p = ft.props;
    if (ft.type !== 3 || (p.class !== 'parking' && p.class !== 'parking_space') || Number(p.level) < 0) continue;
    let kind = '';
    try { kind = JSON.parse(p.source_tags || '{}').parking || ''; } catch { /* etiqueta ilegível: vale o polígono */ }
    if (COVERED.has(kind)) continue;
    lots.push({ rings: ft.geom, space: p.class === 'parking_space' });
  }
  return { extent: ly.extent, lots };
}

const cache = new WeakMap();
/** Estacionamentos do tile do Overture que cobre o tile z/x/y: { z, x, y, extent, lots } (z, x, y do tile lido). */
export async function parkingLots(z, x, y) {
  const t = await overtureInfra(z, x, y);
  let r = cache.get(t);
  if (!r) cache.set(t, (r = { z: t.z, x: t.x, y: t.y, ...adaptParking({ infrastructure: t }) }));
  return r;
}

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const inRings = (rings, x, z) => {
  let c = false;
  for (const r of rings) for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
    if ((r[a][1] > z) !== (r[b][1] > z) && x < r[b][0] + (r[a][0] - r[b][0]) * (z - r[b][1]) / (r[a][1] - r[b][1])) c = !c;
  }
  return c;
};
const ringArea = (r) => { let s = 0; for (let a = 0, b = r.length - 1; a < r.length; b = a++) s += (r[b][0] - r[a][0]) * (r[b][1] + r[a][1]); return s / 2; };

/**
 * Carros estacionados de um bloco. Tudo em metros do bloco (x = leste, z = sul; o bloco é [0, S] x [0, S]):
 *   lots:  [{ rings: [[[x, z], ...], ...], space }]   estacionamentos (o tile inteiro, não só os do bloco)
 *   roads: [{ pts: [[x, z], ...], hw, aisle }]        eixos das vias, meia largura do leito, é corredor?
 *   blocked(x, z)                                     há prédio no ponto?
 * Devolve { cars, marks }: marks = [x0, z0, x1, z1] por linha de demarcação (regra 6); cars = [x, z, rumo, tipo, ordem] por carro (rumo como o dos veículos: frente = (sen, cos); ordem: regra 7).
 */
/**
 * Carros nas vagas da faixa de estacionamento das ruas (roads.js, buildRoads → curb: [x, y, z, rumo, nx, nz] por
 * vaga). Devolve [x, y, z, rumo, nx, nz, tipo, ordem] por carro, já no formato da camada. A mistura de tipos é a
 * dos estacionamentos; 1 vaga em 10 fica sempre livre (quem chega e sai, carga e descarga).
 */
export const STREET_FILL = 0.9;
export function streetCars(slots, seed) {
  const rand = rng(seed ^ 0x5bd1e995), out = [];
  for (let i = 0; i < slots.length; i += 6) {
    const order = rand() / STREET_FILL;
    if (order >= 1) continue;
    const u = rand(), type = MIX.findIndex((m) => u < m);
    out.push(slots[i], slots[i + 1], slots[i + 2], slots[i + 3], slots[i + 4], slots[i + 5], type, order);
  }
  return out;
}

export function parkedCars({ lots, roads, blocked, S, seed }) {
  const lo = -MARGIN, hi = S + MARGIN, rand = rng(seed), out = [], marks = [], seen = new Set();
  const line = (x0, z0, x1, z1) => {
    const k = Math.round((x0 + x1) * 2) * 65537 + Math.round((z0 + z1) * 2);
    if (!seen.has(k)) { seen.add(k); marks.push(x0, z0, x1, z1); }
  };
  // estacionamentos que tocam o bloco (com a folga), com caixa, área e o anel maior
  const L = [];
  for (const lot of lots) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, area = 0, main = null, big = 0;
    for (const r of lot.rings) {
      const a = ringArea(r); area += a;
      if (Math.abs(a) > big) { big = Math.abs(a); main = r; }
      for (const q of r) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1]; }
    }
    area = Math.abs(area);
    if (!main || area < 9 || x1 < lo || x0 > hi || z1 < lo || z0 > hi) continue;
    const lr = rng(Math.round(area) * 7919 + main.length); // igual em todos os blocos que o estacionamento toca
    L.push({ rings: lot.rings, main, area, x0, z0, x1, z1, single: lot.space && area <= SPACE_MAX, fill: 0.7 + 0.55 * lr(), c2: 0, s2: 0, ref: [] });
  }
  if (!L.length) return { cars: out, marks };
  const lotAt = (x, z) => { for (const l of L) if (!l.single && x >= l.x0 && x <= l.x1 && z >= l.z0 && z <= l.z1 && inRings(l.rings, x, z)) return l; return null; };

  // leito das vias perto do bloco, em grade
  const CELL = 16, segs = new Map();
  for (const r of roads) for (let i = 1; i < r.pts.length; i++) {
    const a = r.pts[i - 1], b = r.pts[i], h = r.hw;
    const x0 = Math.min(a[0], b[0]) - h, x1 = Math.max(a[0], b[0]) + h, z0 = Math.min(a[1], b[1]) - h, z1 = Math.max(a[1], b[1]) + h;
    if (x1 < lo - SL || x0 > hi + SL || z1 < lo - SL || z0 > hi + SL) continue;
    const s = [a[0], a[1], b[0] - a[0], b[1] - a[1], h * h];
    for (let i0 = Math.floor(Math.max(x0, lo - SL) / CELL), i1 = Math.floor(Math.min(x1, hi + SL) / CELL); i0 <= i1; i0++) {
      for (let j = Math.floor(Math.max(z0, lo - SL) / CELL), j1 = Math.floor(Math.min(z1, hi + SL) / CELL); j <= j1; j++) {
        const k = i0 * 8191 + j; let l = segs.get(k); if (!l) segs.set(k, (l = [])); l.push(s);
      }
    }
  }
  const onRoad = (x, z) => {
    const l = segs.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL));
    if (!l) return false;
    for (const s of l) {
      const px = x - s[0], pz = z - s[1], d2 = s[2] * s[2] + s[3] * s[3], t = d2 > 0 ? Math.min(1, Math.max(0, (px * s[2] + pz * s[3]) / d2)) : 0;
      const ex = px - s[2] * t, ez = pz - s[3] * t;
      if (ex * ex + ez * ez < s[4]) return true;
    }
    return false;
  };

  // vagas aceitas, em grade (regra 4: não encostam)
  const GC = 8, placed = new Map();
  const apart = (a, b) => { // retângulos orientados separados? (eixos separadores; 10 cm de tolerância)
    const dx = b.x - a.x, dz = b.z - a.z;
    for (let k = 0; k < 4; k++) {
      const o = k < 2 ? a : b, ux = k & 1 ? -o.az : o.ax, uz = k & 1 ? o.ax : o.az;
      const ra = a.hl * Math.abs(a.ax * ux + a.az * uz) + a.hw * Math.abs(a.ax * uz - a.az * ux);
      const rb = b.hl * Math.abs(b.ax * ux + b.az * uz) + b.hw * Math.abs(b.ax * uz - b.az * ux);
      if (Math.abs(dx * ux + dz * uz) > ra + rb - 0.1) return true;
    }
    return false;
  };
  // vaga de centro (x, z), comprimento ao longo de (ax, az), meias medidas hl x hw, no estacionamento `lot`
  const stall = (x, z, ax, az, hl, hw, lot, thin, ends) => {
    if (x < lo || x > hi || z < lo || z > hi) return;
    const px = -az, pz = ax;
    if (thin) { // faixa de rua: o polígono tem a largura da vaga (e o tile, 1 m de resolução): vale a linha do meio
      for (const t of [0, -0.8, 0.8]) { const qx = x + ax * hl * t, qz = z + az * hl * t; if (!inRings(lot.rings, qx, qz) || blocked(qx, qz) || onRoad(qx, qz)) return; }
    } else {
      if (!inRings(lot.rings, x, z) || blocked(x, z) || onRoad(x, z)) return;
      for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1], [0, 1], [0, -1]]) {
        const qx = x + (ax * hl * a + px * hw * b) * 0.88, qz = z + (az * hl * a + pz * hw * b) * 0.88;
        if (!inRings(lot.rings, qx, qz) || blocked(qx, qz) || onRoad(qx, qz)) return;
      }
    }
    const s = { x, z, ax, az, hl, hw }, ci = Math.floor(x / GC), cj = Math.floor(z / GC);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const l = placed.get(i * 8191 + j);
      if (l) for (const o of l) if (!apart(s, o)) return;
    }
    const k = ci * 8191 + cj; let l = placed.get(k); if (!l) placed.set(k, (l = [])); l.push(s);
    for (const e of [-1, 1]) {
      if (ends) line(x + ax * hl * e - px * hw, z + az * hl * e - pz * hw, x + ax * hl * e + px * hw, z + az * hl * e + pz * hw);
      else line(x + px * hw * e - ax * hl, z + pz * hw * e - az * hl, x + px * hw * e + ax * hl, z + pz * hw * e + az * hl);
    }
    if (x < 0 || x >= S || z < 0 || z >= S) return; // do bloco vizinho: só ocupa o lugar
    const order = rand() / lot.fill;
    if (order >= 1) return; // vaga que este estacionamento nunca enche
    const u = rand(), type = MIX.findIndex((m) => u < m), flip = thin ? 1 : rand() < 0.7 ? 1 : -1; // de frente ou de ré
    const jl = (rand() - 0.5) * (thin ? 0.9 : 0.5), jw = (rand() - 0.5) * 0.3, yaw = Math.atan2(ax * flip, az * flip) + (rand() - 0.5) * 0.07;
    out.push(x + ax * jl + px * jw, z + az * jl + pz * jw, yaw, type, order);
  };

  // regra 4: vagas mapeadas uma a uma (o comprimento vai no lado mais comprido)
  for (const l of L) {
    if (!l.single) continue;
    const r = l.main; let cx = 0, cz = 0, ax = 1, az = 0, best = 0, n = 0;
    for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
      const dx = r[a][0] - r[b][0], dz = r[a][1] - r[b][1], d = Math.hypot(dx, dz);
      if (d < 1e-6) continue; // o anel repete o primeiro vértice no fim
      cx += r[a][0]; cz += r[a][1]; n++;
      if (d > best) { best = d; ax = dx / d; az = dz / d; }
    }
    if (!n || best < 3.5) continue;
    l.fill = 1.25; l.rings = [r];
    stall(cx / n, cz / n, ax, az, SL / 2, SW / 2 - 0.2, l, true);
  }

  // regra 1: vagas dos dois lados de cada corredor. O passo é contado desde o começo do corredor no tile.
  const aisles = roads.filter((r) => r.aisle);
  const walk = (r, fn) => { // (x, z, tx, tz) a cada SW ao longo do eixo, centrado em cada trecho reto
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz), n = Math.floor(len / SW);
      if (!n) continue;
      const tx = dx / len, tz = dz / len, t0 = (len - n * SW) / 2 + SW / 2;
      for (let k = 0; k < n; k++) fn(a[0] + tx * (t0 + k * SW), a[1] + tz * (t0 + k * SW), tx, tz);
    }
  };
  const off = AISLE / 2 + SL / 2;
  for (const r of aisles) walk(r, (x, z, tx, tz) => { for (const s of [-1, 1]) { const l = lotAt(x - tz * s * off, z + tx * s * off); if (l) { l.c2 += tx * tx - tz * tz; l.s2 += 2 * tx * tz; l.ref.push(x, z, tx, tz); } } });
  for (const r of aisles) walk(r, (x, z, tx, tz) => {
    for (const s of [-1, 1]) {
      const nx = -tz * s, nz = tx * s, cx = x + nx * off, cz = z + nz * off;
      if (cx < lo || cx > hi || cz < lo || cz > hi) continue;
      const l = lotAt(cx, cz);
      if (l) stall(cx, cz, -nx, -nz, SL / 2, SW / 2, l, false); // de frente = de costas para o corredor
    }
  });

  // regras 2, 3 e 5: fileiras no que os corredores não alcançam
  for (const l of L) {
    if (l.single) continue;
    const r = l.main; let ux = 1, uz = 0, va = null;
    const nr = l.ref.length / 4;
    if (nr && Math.hypot(l.c2, l.s2) > 0.5 * nr) { // corredores com direção dominante (média de direções sem sentido)
      const th = Math.atan2(l.s2, l.c2) / 2; ux = Math.cos(th); uz = Math.sin(th);
      for (let i = 0; i < l.ref.length && va === null; i += 4) if (Math.abs(l.ref[i + 2] * ux + l.ref[i + 3] * uz) > 0.985) va = -l.ref[i] * uz + l.ref[i + 1] * ux;
    } else {
      let best = 0;
      for (let a = 0, b = r.length - 1; a < r.length; b = a++) { const dx = r[a][0] - r[b][0], dz = r[a][1] - r[b][1], d = Math.hypot(dx, dz); if (d > best) { best = d; ux = dx / d; uz = dz / d; } }
    }
    let u0, u1, v0, v1;
    const ext = () => { u0 = v0 = Infinity; u1 = v1 = -Infinity; for (const q of r) { const u = q[0] * ux + q[1] * uz, v = -q[0] * uz + q[1] * ux; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; } };
    ext();
    if (va === null && u1 - u0 < v1 - v0) { const t = ux; ux = -uz; uz = t; ext(); } // as fileiras correm no lado mais comprido
    const len = u1 - u0, W = v1 - v0, vx = -uz, vz = ux;
    if (va === null && W < NARROW) { // regra 3
      const n = Math.floor(len / PAR_L), s0 = u0 + (len - n * PAR_L) / 2 + PAR_L / 2, vc = (v0 + v1) / 2;
      for (let k = 0; k < n; k++) { const u = s0 + k * PAR_L; stall(ux * u + vx * vc, uz * u + vz * vc, ux, uz, PAR_L / 2, PAR_W / 2, l, true, true); }
      continue;
    }
    // começo de um módulo (fileira, corredor, fileira): em fase com o corredor mapeado; sem ele, fileiras centradas
    let o;
    if (va !== null) o = va - MODULE / 2 - MODULE * Math.ceil((va - MODULE / 2 - v0) / MODULE);
    else {
      let last = -1;
      for (let p = 0; p + SL <= W; p += MODULE) { last = p + SL; if (p + MODULE > W) break; last = p + MODULE; }
      if (last < 0) continue;
      o = v0 + (W - last) / 2;
    }
    const n = Math.floor(len / SW), s0 = u0 + (len - n * SW) / 2 + SW / 2;
    for (let p = o; p < v1; p += MODULE) for (const [rc, side] of [[SL / 2, 1], [MODULE - SL / 2, -1]]) {
      const v = p + rc;
      if (v - SL / 2 < v0 - 0.01 || v + SL / 2 > v1 + 0.01) continue;
      for (let k = 0; k < n; k++) { const u = s0 + k * SW; stall(ux * u + vx * v, uz * u + vz * v, -vx * side, -vz * side, SL / 2, SW / 2, l, false); }
    }
  }
  return { cars: out, marks };
}
