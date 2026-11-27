// Constrói o "mundo do carro" a partir das vias do OpenStreetMap:
// ruas com largura real, calçadas com meio-fio, faixas pintadas, faixas de pedestre,
// semáforos, placas, viadutos (com pilares e muretas) e túneis (paredes e teto).
// Também gera a "superfície dirigível" usada pela física do carro.
//
// Sistema local: origem no ponto escolhido, x = leste, y = norte, z = metros acima do mar.

import * as THREE from 'three';
import { elevation } from './dem.js';
import { stopTexture, giveWayTexture, speedTexture, regulatoryTexture, warningTexture, streetNameTexture,
  lensTexture, pedLightTexture } from './signs.js';
import { texture, textureMean } from './textures.js';
import { makeGrid, adaptWidths, buildGround, CURB, ROAD_LIFT } from './streets.js';
import { surfaceCode } from './asphalt.js';

// ------------------------------------------------------------------ parâmetros
const DRIVE_WIDTH = {
  motorway: 11, trunk: 10, primary: 10, secondary: 9, tertiary: 10.5,
  // rua de bairro mão dupla: largura de 4 carros (um estacionado de cada lado + um passando em cada sentido)
  unclassified: 10, residential: 10, living_street: 6, road: 9, busway: 6.5, service: 4, track: 3,
  motorway_link: 4.5, trunk_link: 4.5, primary_link: 4.5, secondary_link: 4.5, tertiary_link: 4.5,
};
const PATH_WIDTH = { pedestrian: 5, footway: 2, cycleway: 2.5, path: 1.8, bridleway: 2 };
// calçada "cheia" por tipo de via (vias rápidas ganham só um passeio/acostamento estreito)
const SIDEWALK_BASE = {
  primary: 3, secondary: 3, tertiary: 2.8, unclassified: 2.2, residential: 2.2, living_street: 1.8, road: 2.2,
  primary_link: 2, secondary_link: 2, tertiary_link: 2, busway: 2, motorway: 1.5, trunk: 1.8,
  motorway_link: 1.3, trunk_link: 1.5, service: 1.2,
};
const MINOR_SERVICE = new Set(['parking_aisle', 'driveway', 'drive-through']);
const DUAL_CLASSES = new Set(['trunk', 'primary', 'secondary']);

const STEP = 6;               // espaçamento máx. entre pontos (m) para seguir o relevo
const GRADE = 0.08;           // rampa de acesso a viadutos/túneis (8%)
const STRUCT_GRADE = 0.12;    // rampa dentro da própria estrutura
const BRIDGE_CLEARANCE = 6.5; // altura livre sob viaduto (layer=1)
const LAYER_STEP = 6;
const TUNNEL_DEPTH = 7.5;     // profundidade do piso do túnel (layer=-1)
const TUNNEL_HEIGHT = 5.5;
const DECK = 1.2;             // espessura do tabuleiro do viaduto
const CELL = 16;              // grade espacial da superfície

const DEG = Math.PI / 180;

// Países com mão inglesa (aproximação por caixas lng/lat)
const LHT_BOXES = [
  [-11, 49.8, 2, 61], [129, 30, 146, 46], [113.8, 22.1, 114.5, 22.6], [112, -45, 154, -10],
  [166, -48, 179, -34], [68, 6, 92, 36], [95, -11, 141, 6], [97, 6, 106, 20.5], [16, -35, 33, -22],
];
const isLeftHandTraffic = (lng, lat) => LHT_BOXES.some(([a, b, c, d]) => lng >= a && lng <= c && lat >= b && lat <= d);

// ------------------------------------------------------------------ util
const lerp = (a, b, t) => a + (b - a) * t;

// Casa térrea/sobrado (lote com recuo e muro na frente): tipo de casa, ou prédio genérico baixo e pequeno
// sem loja/escritório/serviço. Loja, comércio, galpão, prédio alto ou grande: não.
const LOT_HOUSE = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'villa']);
const LOT_GENERIC = new Set(['yes', 'residential']);
function isLot(t, ring) {
  if (t.shop || t.office || t.craft || (t.amenity && !t.amenity.startsWith('place')) || t.tourism) return false;
  if (LOT_HOUSE.has(t.building)) return true;
  if (!LOT_GENERIC.has(t.building)) return false;
  const lv = parseFloat(t['building:levels']);
  const h = parseFloat(t.height) || (lv ? lv * 3 + 0.6 : NaN);
  if (h > 9 || lv > 2) return false;
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % n];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a) / 2 < 300;
}
/** Gerador pseudoaleatório com semente (mesma cidade = mesmos objetos). */
export function seeded(seed) {
  let a = (Number(seed) % 2147483647) | 0 || 1;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ONEWAY_TRUE = new Set(['yes', '1', 'true', '-1']);
const SIDE_YES = new Set(['both', 'yes', 'separate', 'left', 'right']);

function parseMaxspeed(v) {
  if (!v) return null;
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return null;
  return /mph/.test(v) ? Math.round(n * 1.609) : Math.round(n);
}

function classify(tags, lht) {
  const hw = tags.highway;
  if (tags.area === 'yes' || tags.indoor === 'yes') return null;
  const isDrive = hw in DRIVE_WIDTH;
  const isPath = hw in PATH_WIDTH;
  if (!isDrive && !isPath) return null;

  const tunnel = tags.tunnel && !['no', 'building_passage', 'culvert'].includes(tags.tunnel);
  const bridge = tags.bridge && tags.bridge !== 'no';
  if (isPath) {
    // calçadas mapeadas à parte viram calçadas geradas; corredores de metrô etc. ficam de fora
    if (tags.footway === 'sidewalk' || tags.footway === 'crossing' || tags.cycleway === 'crossing' || tags.path === 'crossing') return null;
    if (tunnel) return null;
    const lvl = parseFloat(tags.level);
    if (lvl && lvl !== 0) return null;
  }

  let oneway = ONEWAY_TRUE.has(tags.oneway) || hw === 'motorway' || tags.junction === 'roundabout' || tags.junction === 'circular';
  if (tags.oneway === 'no') oneway = false;
  const reverse = tags.oneway === '-1';

  const lanes = parseInt(tags.lanes, 10);
  const wTag = parseFloat(tags.width);
  let width;
  if (isDrive) {
    if (wTag > 2 && wTag < 40) width = wTag;
    else if (lanes > 0) width = lanes * 3.3;
    else {
      width = DRIVE_WIDTH[hw];
      if (oneway && DUAL_CLASSES.has(hw)) width *= 0.7;
      // mão única: 3 carros (estacionados dos dois lados + um passando)
      else if (oneway && ['residential', 'unclassified', 'road', 'tertiary'].includes(hw)) width = 7.5;
      if (hw === 'service' && ['parking_aisle', 'driveway', 'alley', 'drive-through'].includes(tags.service)) width = 3.5;
    }
  } else {
    width = wTag > 0.5 && wTag < 20 ? wTag : PATH_WIDTH[hw];
  }

  // Toda via de carro tem calçada dos dois lados (exceto acessos de garagem/estacionamento e
  // trilhas). A largura acompanha a da pista: rua estreita, calçada estreita.
  const minor = isDrive && (hw === 'track' || (hw === 'service' && MINOR_SERVICE.has(tags.service)));
  let swL = 0, swR = 0;
  if (isDrive && !minor && !tunnel) {
    const base = SIDEWALK_BASE[hw] ?? 2;
    const sw = Math.max(1.2, Math.min(base, width * 0.34));
    const narrow = Math.max(1.2, Math.min(sw, 1.6));
    const both = tags.sidewalk ?? tags['sidewalk:both'];
    let left = true, right = true;
    if (both === 'no' || both === 'none') left = right = false;
    else if (both === 'left') right = false;
    else if (both === 'right') left = false;
    else if (!both && oneway && DUAL_CLASSES.has(hw)) { left = lht; right = !lht; } // pista dupla: canteiro do lado de dentro
    if (tags['sidewalk:left']) left = SIDE_YES.has(tags['sidewalk:left']);
    if (tags['sidewalk:right']) right = SIDE_YES.has(tags['sidewalk:right']);
    if (reverse) [left, right] = [right, left];
    // "sem calçada" no OSM vira faixa estreita (passeio/canteiro), nunca asfalto direto na quadra
    swL = left ? sw : narrow;
    swR = right ? sw : narrow;
  }

  return {
    kind: isDrive ? 'drive' : 'path',
    minor,
    cls: hw,
    hw: width / 2,
    swL, swR,
    oneway, reverse,
    lanes: lanes > 0 ? lanes : null,
    struct: bridge ? 'bridge' : tunnel ? 'tunnel' : null,
    layer: parseInt(tags.layer, 10) || 0,
    name: tags.name || tags.ref || '',
    maxspeed: parseMaxspeed(tags.maxspeed),
    street: tags.name || '',                // nome para as placas de rua
    surface: surfaceCode(tags, hw),        // tipo de piso (asphalt.js)
  };
}

// ------------------------------------------------------------------ geometria
class MeshData {
  constructor() { this.pos = []; this.uv = []; this.idx = []; }
  v(x, y, z, u = 0, w = 0) { this.pos.push(x, y, z); this.uv.push(u, w); return this.pos.length / 3 - 1; }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }
  get empty() { return this.idx.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

function interp(a, b, f) {
  return {
    x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), z: lerp(a.z, b.z, f), t: lerp(a.t, b.t, f),
    s: lerp(a.s, b.s, f), lng: lerp(a.lng, b.lng, f), lat: lerp(a.lat, b.lat, f),
  };
}

// Trecho [s0, s1] de uma polilinha densificada
function slice(dp, s0, s1) {
  const out = [];
  for (let k = 0; k < dp.length - 1; k++) {
    const a = dp[k], b = dp[k + 1];
    if (b.s <= s0 || a.s >= s1) continue;
    const len = b.s - a.s;
    if (!out.length) out.push(a.s >= s0 ? a : interp(a, b, (s0 - a.s) / len));
    if (b.s <= s1) out.push(b);
    else { out.push(interp(a, b, (s1 - a.s) / len)); break; }
  }
  return out;
}

// Ponto e direção na posição s
function pointAt(dp, s) {
  s = Math.max(0, Math.min(dp[dp.length - 1].s, s));
  for (let k = 0; k < dp.length - 1; k++) {
    const a = dp[k], b = dp[k + 1];
    if (s <= b.s || k === dp.length - 2) {
      const len = b.s - a.s || 1;
      const p = interp(a, b, (s - a.s) / len);
      p.dx = (b.x - a.x) / len; p.dy = (b.y - a.y) / len;
      return p;
    }
  }
  return null;
}

// Normais laterais (esquerda) com junta em meia-esquadria
function normals(pts) {
  const n = pts.length, out = new Array(n);
  const seg = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  };
  for (let i = 0; i < n; i++) {
    const n1 = i > 0 ? seg(pts[i - 1], pts[i]) : null;
    const n2 = i < n - 1 ? seg(pts[i], pts[i + 1]) : null;
    if (!n1) { out[i] = n2; continue; }
    if (!n2) { out[i] = n1; continue; }
    let mx = n1[0] + n2[0], my = n1[1] + n2[1];
    const ml = Math.hypot(mx, my);
    if (ml < 1e-3) { out[i] = n1; continue; }
    mx /= ml; my /= ml;
    const k = 1 / Math.max(0.35, mx * n1[0] + my * n1[1]);
    out[i] = [mx * k, my * k];
  }
  return out;
}

function ribbon(m, pts, nrm, o1, o2, dz) {
  let pa, pb;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], n = nrm[i];
    const a = m.v(p.x + n[0] * o1, p.y + n[1] * o1, p.z + dz);
    const b = m.v(p.x + n[0] * o2, p.y + n[1] * o2, p.z + dz);
    if (i > 0) m.quad(pa, pb, b, a);
    pa = a; pb = b;
  }
}

// Parede vertical ao longo da polilinha, no deslocamento lateral o
function wall(m, pts, nrm, o, zBottom, zTop) {
  let pa, pb;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], n = nrm[i];
    const x = p.x + n[0] * o, y = p.y + n[1] * o;
    const a = m.v(x, y, zBottom(p));
    const b = m.v(x, y, zTop(p));
    if (i > 0) m.quad(pa, a, b, pb);
    pa = a; pb = b;
  }
}

function box(m, cx, cy, z0, z1, hx, hy, ang = 0) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const P = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([u, v]) => [cx + u * c - v * s, cy + u * s + v * c]);
  for (let k = 0; k < 4; k++) {
    const [x0, y0] = P[k], [x1, y1] = P[(k + 1) % 4];
    m.quad(m.v(x0, y0, z0), m.v(x1, y1, z0), m.v(x1, y1, z1), m.v(x0, y0, z1));
  }
  m.quad(m.v(...P[0], z1), m.v(...P[1], z1), m.v(...P[2], z1), m.v(...P[3], z1));
}

// Quadrado vertical voltado para quem vem na direção (dx, dy)
function facingQuad(m, cx, cy, cz, dx, dy, w, h) {
  const rx = dy, ry = -dx; // "direita" de quem olha a placa
  m.quad(
    m.v(cx - rx * w / 2, cy - ry * w / 2, cz - h / 2, 0, 0),
    m.v(cx + rx * w / 2, cy + ry * w / 2, cz - h / 2, 1, 0),
    m.v(cx + rx * w / 2, cy + ry * w / 2, cz + h / 2, 1, 1),
    m.v(cx - rx * w / 2, cy - ry * w / 2, cz + h / 2, 0, 1),
  );
}

// Intervalos de [0, L] que sobram depois de remover [s-r, s+r]
function keepIntervals(L, cuts) {
  const ex = cuts.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  let cur = 0;
  for (const [a, b] of ex) {
    if (a > cur) out.push([cur, Math.min(a, L)]);
    cur = Math.max(cur, b);
    if (cur >= L) break;
  }
  if (cur < L) out.push([cur, L]);
  return out.filter(([a, b]) => b - a > 1);
}

// ------------------------------------------------------------------ superfície dirigível
class Surface {
  constructor() { this.grid = new Map(); this.segs = []; }
  add(a, b, hw, way) {
    const seg = { ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, hw, way };
    this.segs.push(seg);
    const x0 = Math.floor((Math.min(a.x, b.x) - hw) / CELL), x1 = Math.floor((Math.max(a.x, b.x) + hw) / CELL);
    const y0 = Math.floor((Math.min(a.y, b.y) - hw) / CELL), y1 = Math.floor((Math.max(a.y, b.y) + hw) / CELL);
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
      const k = `${i},${j}`;
      let list = this.grid.get(k);
      if (!list) this.grid.set(k, (list = []));
      list.push(seg);
    }
  }
  /** Superfície sob (x,y) mais próxima de zRef, sem estar acima de zRef + tol. */
  query(x, y, zRef, tol = 1.2) {
    const list = this.grid.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`);
    if (!list) return null;
    let best = null;
    for (const s of list) {
      const dx = s.bx - s.ax, dy = s.by - s.ay;
      const l2 = dx * dx + dy * dy || 1;
      const fr = ((x - s.ax) * dx + (y - s.ay) * dy) / l2;
      const f = Math.max(0, Math.min(1, fr));
      const px = s.ax + dx * f, py = s.ay + dy * f;
      const d2 = (x - px) ** 2 + (y - py) ** 2;
      if (d2 > s.hw * s.hw) continue;
      const z = lerp(s.az, s.bz, f);
      if (z > zRef + tol) continue;
      // a mais próxima da altura atual (evita pular entre vias sobrepostas), mas
      // penalizando o ponto "além da ponta" do segmento: senão a ponta do segmento
      // anterior (mais baixa numa subida) vence e o carro sobe em degraus
      const over = Math.abs(fr - f) * Math.sqrt(l2);
      const score = Math.abs(z - zRef) + over;
      if (!best || score < best.score) best = { z, way: s.way, dx, dy, px, py, dist: Math.sqrt(d2), score };
    }
    return best;
  }
  /** Via na altura do chão em (x,y) (ignora túneis por baixo); t = altura do terreno. */
  atGround(x, y, t, up = 3, tol = 4) {
    const q = this.query(x, y, t + up, tol);
    return q && q.z > t - 2 ? q : null;
  }
}

// ------------------------------------------------------------------ construção
export function buildWorld(osm, origin, { clipRadius = 1100, radius = 800, buildings = null, green = null } = {}) {
  const O = maplibregl.MercatorCoordinate.fromLngLat(origin);
  const scale = O.meterInMercatorCoordinateUnits();
  const toLocal = (lng, lat) => {
    const m = maplibregl.MercatorCoordinate.fromLngLat([lng, lat]);
    return [(m.x - O.x) / scale, -(m.y - O.y) / scale];
  };
  const toLngLat = (x, y) => new maplibregl.MercatorCoordinate(O.x + x * scale, O.y - y * scale, 0).toLngLat();
  const terrainAt = (x, y) => { const ll = toLngLat(x, y); return elevation(ll.lng, ll.lat); };

  const lht = isLeftHandTraffic(origin.lng, origin.lat);
  const americas = origin.lng < -25;
  const stopText = origin.lng > -75 && origin.lng < -34 && origin.lat < 6 && origin.lat > -34 ? 'PARE' : 'STOP';

  // ---------- vias
  const ways = [];
  for (const el of osm.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
    const spec = classify(el.tags || {}, lht);
    if (!spec) continue;
    let geom = el.geometry, nodes = el.nodes;
    if (spec.reverse) { geom = [...geom].reverse(); nodes = [...nodes].reverse(); }
    // mantém o maior trecho contínuo dentro da área
    let best = [0, -1], start = -1;
    const pts = geom.map((g) => {
      if (!g) return null;
      const [x, y] = toLocal(g.lon, g.lat);
      return { x, y, lng: g.lon, lat: g.lat };
    });
    for (let i = 0; i <= pts.length; i++) {
      const inside = i < pts.length && pts[i] && Math.abs(pts[i].x) < clipRadius && Math.abs(pts[i].y) < clipRadius;
      if (inside && start < 0) start = i;
      if (!inside && start >= 0) { if (i - 1 - start > best[1] - best[0]) best = [start, i - 1]; start = -1; }
    }
    if (best[1] - best[0] < 1) continue;
    ways.push({ ...spec, id: el.id, pts: pts.slice(best[0], best[1] + 1), nodes: nodes.slice(best[0], best[1] + 1),
      clipA: best[0] > 0, clipB: best[1] < pts.length - 1 });
  }

  // ---------- nós compartilhados
  const nodeRefs = new Map();
  for (const w of ways) {
    w.nodes.forEach((id, i) => {
      let r = nodeRefs.get(id);
      if (!r) nodeRefs.set(id, (r = []));
      r.push({ w, i });
    });
  }
  const arms = (id) => {
    let n = 0;
    for (const { w, i } of nodeRefs.get(id)) n += (i > 0) + (i < w.nodes.length - 1);
    return n;
  };

  // ---------- densifica e amostra o relevo
  for (const w of ways) {
    const dp = [];
    w.nodeS = [];
    let s = 0;
    for (let i = 0; i < w.pts.length; i++) {
      const p = w.pts[i];
      if (i > 0) {
        const q = w.pts[i - 1];
        const len = Math.hypot(p.x - q.x, p.y - q.y);
        if (len < 0.05) { w.nodeS.push(s); continue; } // nó duplicado
        const n = Math.max(1, Math.ceil(len / STEP));
        for (let k = 1; k < n; k++) {
          const f = k / n;
          dp.push({ x: lerp(q.x, p.x, f), y: lerp(q.y, p.y, f), lng: lerp(q.lng, p.lng, f), lat: lerp(q.lat, p.lat, f), s: s + len * f, seg: i - 1, f });
        }
        s += len;
      }
      w.nodeS.push(s);
      dp.push({ x: p.x, y: p.y, lng: p.lng, lat: p.lat, s, seg: Math.max(0, i - 1), f: i > 0 ? 1 : 0 });
    }
    for (const p of dp) p.t = elevation(p.lng, p.lat) ?? 0;
    w.dp = dp;
    w.length = s;
    w.nodeT = w.nodeS.map((ns) => dp.find((p) => p.s === ns).t);
  }

  // ---------- suaviza o perfil das ruas (o relevo tem degraus que viram "ondas" nas ladeiras)
  // Regressão linear ponderada ao longo da via: preserva a rampa média e tira os solavancos.
  // A janela cresce com a declividade (ladeira = mais suave); o desvio do relevo é limitado.
  {
    const smoothT = (dp) => {
      const out = new Float64Array(dp.length);
      for (let i = 0; i < dp.length; i++) {
        const s0 = dp[i].s;
        // declividade local (±15 m) decide a janela
        let lo = i, hi = i;
        while (lo > 0 && s0 - dp[lo - 1].s <= 15) lo--;
        while (hi < dp.length - 1 && dp[hi + 1].s - s0 <= 15) hi++;
        const g = hi > lo ? Math.abs(dp[hi].t - dp[lo].t) / Math.max(1, dp[hi].s - dp[lo].s) : 0;
        const R = 14 + 36 * Math.min(1, Math.max(0, (g - 0.03) / 0.1));
        let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
        for (let k = i; k >= 0 && s0 - dp[k].s < R; k--) {
          const d = dp[k].s - s0, wt = 1 - Math.abs(d) / R;
          sw += wt; sx += wt * d; sy += wt * dp[k].t; sxx += wt * d * d; sxy += wt * d * dp[k].t;
        }
        for (let k = i + 1; k < dp.length && dp[k].s - s0 < R; k++) {
          const d = dp[k].s - s0, wt = 1 - Math.abs(d) / R;
          sw += wt; sx += wt * d; sy += wt * dp[k].t; sxx += wt * d * d; sxy += wt * d * dp[k].t;
        }
        const det = sw * sxx - sx * sx;
        const a = det > 1e-6 ? (sy * sxx - sx * sxy) / det : sy / sw;
        out[i] = dp[i].t + Math.max(-1.5, Math.min(1.5, a - dp[i].t));
      }
      return out;
    };
    const flat = ways.filter((w) => !w.struct && w.dp.length > 2);
    const sm = new Map(flat.map((w) => [w, smoothT(w.dp)]));
    // nós compartilhados: todas as vias passam pela mesma altura (média; relevo cru se tocar viaduto/túnel)
    const nodeVal = new Map();
    for (const w of flat) {
      const v = sm.get(w);
      w.nodes.forEach((id, i) => {
        if (nodeRefs.get(id).length < 2 && i > 0 && i < w.nodes.length - 1) return;
        const k = w.dp.findIndex((p) => p.s === w.nodeS[i]);
        const e = nodeVal.get(id) ?? { sum: 0, n: 0, fixed: null };
        e.sum += v[k]; e.n++;
        nodeVal.set(id, e);
      });
    }
    for (const [id, e] of nodeVal) {
      const r = nodeRefs.get(id).find((r) => r.w.struct || !sm.has(r.w));
      if (r) e.fixed = r.w.nodeT[r.i];
    }
    for (const w of flat) {
      const v = sm.get(w);
      // correções nos nós de junção, interpoladas ao longo da via
      const anchors = [];
      w.nodes.forEach((id, i) => {
        const e = nodeVal.get(id);
        if (!e || (e.n < 2 && e.fixed == null)) return;
        const k = w.dp.findIndex((p) => p.s === w.nodeS[i]);
        anchors.push([w.nodeS[i], (e.fixed ?? e.sum / e.n) - v[k]]);
      });
      let a = 0;
      w.dp.forEach((p, k) => {
        let d = 0;
        if (anchors.length) {
          while (a < anchors.length - 1 && anchors[a + 1][0] <= p.s) a++;
          const [sa, da] = anchors[a];
          if (p.s <= sa || a === anchors.length - 1) d = da;
          else { const [sb, db] = anchors[a + 1]; d = lerp(da, db, (p.s - sa) / Math.max(1e-6, sb - sa)); }
        }
        p.t = v[k] + d;
      });
      w.nodeT = w.nodeS.map((ns) => w.dp.find((p) => p.s === ns).t);
    }
  }

  // ---------- alturas de viadutos e túneis
  // Para cada conjunto conectado de vias "bridge" (ou "tunnel"):
  //  - âncoras = nós onde ele encontra vias normais;
  //  - a altura do tabuleiro é interpolada entre as âncoras (vão sobre vales fica reto)
  //    e garante uma altura livre mínima sobre o terreno;
  //  - nas âncoras a via normal sobe/desce numa rampa de 8% (propagada pela malha).
  const lift = { bridge: new Map(), tunnel: new Map() };
  const structInfo = new Map(); // nodeId -> {base, dist} por tipo
  for (const kind of ['bridge', 'tunnel']) {
    const sw = ways.filter((w) => w.struct === kind);
    const seen = new Set();
    for (const w0 of sw) {
      if (seen.has(w0)) continue;
      // componente conectado
      const comp = [];
      const stack = [w0];
      seen.add(w0);
      while (stack.length) {
        const w = stack.pop();
        comp.push(w);
        for (const id of w.nodes) for (const r of nodeRefs.get(id)) {
          if (r.w.struct === kind && !seen.has(r.w)) { seen.add(r.w); stack.push(r.w); }
        }
      }
      const hasDrive = comp.some((w) => w.kind === 'drive');
      const layer = Math.max(...comp.map((w) => Math.abs(w.layer) || 1));
      const target = kind === 'bridge' ? BRIDGE_CLEARANCE + LAYER_STEP * (layer - 1) : TUNNEL_DEPTH * layer;

      // grafo do componente
      const adj = new Map();
      const nodeT = new Map();
      let tMin = Infinity, tMax = -Infinity;
      for (const w of comp) {
        for (const p of w.dp) { tMin = Math.min(tMin, p.t); tMax = Math.max(tMax, p.t); }
        w.nodes.forEach((id, i) => {
          nodeT.set(id, w.nodeT[i]);
          if (!adj.has(id)) adj.set(id, []);
          if (i > 0) {
            const len = w.nodeS[i] - w.nodeS[i - 1];
            adj.get(id).push([w.nodes[i - 1], len]);
            adj.get(w.nodes[i - 1]).push([id, len]);
          }
        });
      }
      // âncoras
      const anchors = [];
      for (const id of adj.keys()) {
        const refs = nodeRefs.get(id);
        const touchesGround = refs.some((r) => r.w.struct !== kind && (!hasDrive || r.w.kind === 'drive'));
        const dangling = refs.length === 1 && (refs[0].i === 0 || refs[0].i === refs[0].w.nodes.length - 1);
        if (touchesGround || dangling) anchors.push(id);
      }
      if (!anchors.length) anchors.push(w0.nodes[0], w0.nodes[w0.nodes.length - 1]);

      const anchorZ = anchors.map((id) => {
        const t = nodeT.get(id);
        const l = kind === 'bridge' ? Math.max(0, target - (t - tMin)) : Math.max(0, target - (tMax - t));
        const map = lift[kind];
        if (!map.has(id) || map.get(id) < l) map.set(id, l);
        return kind === 'bridge' ? t + l : t - l;
      });

      // distâncias pela malha a partir de cada âncora
      const dists = anchors.map((a) => {
        const d = new Map([[a, 0]]);
        const queue = [a];
        while (queue.length) {
          const u = queue.shift();
          for (const [v, len] of adj.get(u)) {
            const nd = d.get(u) + len;
            if (nd < (d.get(v) ?? Infinity)) { d.set(v, nd); queue.push(v); }
          }
        }
        return d;
      });
      for (const id of adj.keys()) {
        let sw0 = 0, sz = 0, dist = Infinity;
        anchors.forEach((_, k) => {
          const d = dists[k].get(id);
          if (d == null) return;
          const wgt = 1 / (d + 0.01);
          sw0 += wgt; sz += wgt * anchorZ[k];
          dist = Math.min(dist, d);
        });
        structInfo.set(`${kind}:${id}`, { base: sw0 ? sz / sw0 : nodeT.get(id), dist, target });
      }
    }
  }

  // propaga as rampas pelas vias normais (cada nó guarda a maior elevação/rebaixo)
  const groundAdj = new Map();
  for (const w of ways) {
    if (w.struct) continue;
    for (let i = 1; i < w.nodes.length; i++) {
      const a = w.nodes[i - 1], b = w.nodes[i], len = w.nodeS[i] - w.nodeS[i - 1];
      if (!groundAdj.has(a)) groundAdj.set(a, []);
      if (!groundAdj.has(b)) groundAdj.set(b, []);
      groundAdj.get(a).push([b, len]);
      groundAdj.get(b).push([a, len]);
    }
  }
  const propagate = (seed) => {
    const val = new Map(seed);
    const queue = [...seed.keys()];
    while (queue.length) {
      const u = queue.pop();
      for (const [v, len] of groundAdj.get(u) || []) {
        const c = val.get(u) - GRADE * len;
        if (c > 0.01 && c > (val.get(v) ?? 0)) { val.set(v, c); queue.push(v); }
      }
    }
    return val;
  };
  const up = propagate(lift.bridge);
  const down = propagate(lift.tunnel);

  for (const w of ways) {
    const L = (i) => w.nodeS[i + 1] - w.nodeS[i];
    if (w.struct) {
      const info = w.nodes.map((id) => structInfo.get(`${w.struct}:${id}`));
      for (const p of w.dp) {
        const a = info[p.seg], b = info[Math.min(p.seg + 1, info.length - 1)];
        const len = L(p.seg) || 0;
        const base = lerp(a.base, b.base, p.f);
        const dist = Math.min(a.dist + p.f * len, b.dist + (1 - p.f) * len);
        const clear = Math.min(a.target, STRUCT_GRADE * dist);
        p.z = (w.struct === 'bridge' ? Math.max(base, p.t + clear) : Math.min(base, p.t - clear)) + ROAD_LIFT;
      }
    } else {
      const cone = (vals, p) => {
        const va = vals.get(w.nodes[p.seg]) ?? 0, vb = vals.get(w.nodes[Math.min(p.seg + 1, w.nodes.length - 1)]) ?? 0;
        const len = L(p.seg) || 0;
        return Math.max(0, va - GRADE * p.f * len, vb - GRADE * (1 - p.f) * len);
      };
      for (const p of w.dp) p.z = p.t + cone(up, p) - cone(down, p) + ROAD_LIFT;
    }
  }

  // ---------- chão contínuo: pistas, calçadas, esquinas e quadras (streets.js)
  const footprints = [], lots = [];
  for (const el of buildings?.elements ?? []) {
    const t = el.tags ?? {};
    if (!t.building || t.building === 'no' || t.building === 'roof' || t.location === 'underground') continue;
    if (parseFloat(t.min_height) > 1.5 || parseFloat(t['building:min_level']) > 0 || parseInt(t.layer, 10) < 0) continue;
    const lines = el.type === 'way' ? [el.geometry] : (el.members ?? []).filter((m) => (m.role || 'outer') === 'outer').map((m) => m.geometry);
    const rings = [];
    for (const g of lines) {
      if (!g || g.length < 4) continue;
      rings.push(g.filter(Boolean).map((q) => toLocal(q.lon, q.lat)));
    }
    footprints.push(...rings);
    // casa (pode ter muro na frente; buildings.js não põe loja nela)
    if (rings.length === 1 && isLot(t, rings[0])) { t._lot = '1'; lots.push(rings[0]); }
  }
  const water = [], parks = [], coast = [], rivers = [];
  for (const el of green?.elements ?? []) {
    const t = el.tags ?? {};
    const line = () => (el.geometry ?? []).filter(Boolean).map((q) => toLocal(q.lon, q.lat));
    if (t.natural === 'coastline' && el.type === 'way') { coast.push(line()); continue; }
    if (el.type === 'way' && (t.waterway === 'river' || t.waterway === 'canal')) {
      // rio/canal desenhado só como linha (o polígono, se houver, vem de natural=water): largura do tag ou estimada
      if (t.tunnel || t.covered === 'yes' || t.location === 'underground' || Number(t.layer) < 0) continue;
      const wd = parseFloat(t.width) || (t.waterway === 'river' ? 14 : 8);
      rivers.push({ line: line(), width: Math.min(120, wd) });
      continue;
    }
    // água coberta (córrego canalizado sob o canteiro, piscinão tampado): o mapa não desenha, o chão fica
    const hidden = t.covered === 'yes' || t.tunnel || t.location === 'underground' || t.location === 'indoor' || Number(t.layer) < 0;
    const isWater = !hidden && (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin');
    const isPark = !hidden && !isWater && (t.leisure || t.landuse || t.natural);
    if (!isWater && !isPark) continue;
    const lines = (el.type === 'way' ? [el.geometry] : (el.members ?? []).map((m) => m.geometry))
      .filter((g) => g && g.length > 2).map((g) => g.filter(Boolean).map((q) => toLocal(q.lon, q.lat)));
    (isWater ? water : parks).push(lines);
  }
  const grid = makeGrid(radius, terrainAt, { buildingRings: footprints, lotRings: lots, water, parks, coast, rivers });
  const narrowed = adaptWidths(grid, ways);
  // pontas retas só onde a via continua como viaduto/túnel ou foi cortada na borda da área
  const touchesStruct = (id) => (nodeRefs.get(id) || []).some((r) => r.w.struct);
  for (const w of ways) {
    w.capFlatA = w.clipA || (!w.struct && touchesStruct(w.nodes[0]));
    w.capFlatB = w.clipB || (!w.struct && touchesStruct(w.nodes[w.nodes.length - 1]));
  }
  const holes = [];
  for (const w of ways) {
    if (w.struct !== 'tunnel') continue;
    for (let k = 1; k < w.dp.length; k++) {
      const a = w.dp[k - 1], b = w.dp[k];
      // só a boca do túnel (trecho sem teto) fica aberta; por cima do trecho coberto o chão continua
      const open = (p) => p.t - p.z > 0.8 && p.t - p.z <= TUNNEL_HEIGHT + 0.6;
      if (open(a) || open(b)) holes.push({ a, b, r: w.hw + 0.6 });
    }
  }
  // rampas de acessibilidade: nos dois meios-fios de cada faixa de pedestres mapeada
  const ramps = [];
  for (const el of osm.elements) {
    const tg = el.type === 'node' && el.tags;
    if (!tg || !(tg.highway === 'crossing' || (tg.highway === 'traffic_signals' && tg.crossing) || tg.crossing)) continue;
    if (tg.crossing === 'no') continue;
    for (const { w, i } of nodeRefs.get(el.id) || []) {
      if (w.kind !== 'drive' || w.struct || w.minor || w.hw < 2) continue;
      const p = pointAt(w.dp, w.nodeS[i]);
      if (!p) continue;
      for (const side of [1, -1]) {
        if ((side > 0 ? w.swL : w.swR) < 1.2) continue;
        ramps.push({ x: p.x - p.dy * side * w.hw, y: p.y + p.dx * side * w.hw, dx: p.dx, dy: p.dy });
      }
    }
  }
  const ground = buildGround(grid, ways, { walls: americas && origin.lat < 33, holes, ramps });

  // ---------- malhas
  const M = {};
  const mesh = (key) => (M[key] ??= new MeshData());
  const surface = new Surface();
  // Trechos de w (faixa lateral [o0, o1]) que invadem as outras vias de cada cruzamento.
  // Mede de verdade, amostrando: em ângulos fechados o corte fica longo só do lado
  // do ângulo agudo; do lado oposto de um "T" a calçada segue contínua.
  const CUT_MAX = 45, CUT_STEP = 0.75;
  const cuts = (w, o0, o1, radiusFn) => {
    const out = [];
    w.nodes.forEach((id, i) => {
      if (arms(id) < 3) return;
      const s0 = w.nodeS[i];
      const segs = [];
      for (const ref of nodeRefs.get(id)) {
        if (ref.w === w || ref.w.kind !== 'drive') continue;
        const r = radiusFn(ref.w), dp = ref.w.dp, sn = ref.w.nodeS[ref.i];
        for (let k = 1; k < dp.length; k++) {
          if (dp[k].s < sn - CUT_MAX - 20 || dp[k - 1].s > sn + CUT_MAX + 20) continue;
          // pontas da outra via são retas (não arredondadas)
          segs.push({ a: dp[k - 1], b: dp[k], r, capA: k === 1, capB: k === dp.length - 1 });
        }
      }
      if (!segs.length) return;
      const inside = (x, y) => {
        for (const g of segs) {
          const dx = g.b.x - g.a.x, dy = g.b.y - g.a.y, l2 = dx * dx + dy * dy || 1;
          let f = ((x - g.a.x) * dx + (y - g.a.y) * dy) / l2;
          if ((f < 0 && g.capA) || (f > 1 && g.capB)) continue;
          f = Math.max(0, Math.min(1, f));
          if ((x - g.a.x - dx * f) ** 2 + (y - g.a.y - dy * f) ** 2 < g.r * g.r) return true;
        }
        return false;
      };
      const reach = (dir) => {
        let last = -1;
        for (let d = 0; d <= CUT_MAX; d += CUT_STEP) {
          const s = s0 + dir * d;
          if (s < 0 || s > w.length) break;
          const p = pointAt(w.dp, s);
          const nx = -p.dy, ny = p.dx;
          for (const o of [o0, (o0 + o1) / 2, o1]) {
            if (inside(p.x + nx * o, p.y + ny * o)) { last = d; break; }
          }
        }
        return last < 0 ? 0 : last + CUT_STEP;
      };
      const back = reach(-1), fwd = reach(1);
      if (back > 0 || fwd > 0) out.push([s0 - back, s0 + fwd]);
    });
    return out;
  };

  for (const w of ways) {
    const dp = w.dp;
    const nrm = normals(dp);
    const isDrive = w.kind === 'drive';

    // pista (no chão comum a pista e a calçada vêm de streets.js; aqui só viadutos e túneis)
    if (w.struct) ribbon(mesh(isDrive ? 'asphalt' : 'path'), dp, nrm, -w.hw, w.hw, 0);

    // superfície dirigível (inclui calçadas)
    const reach = w.hw + Math.max(w.swL, w.swR) + 0.3;
    for (let k = 1; k < dp.length; k++) surface.add(dp[k - 1], dp[k], reach, w);

    if (isDrive) {
      // calçadas sobre viadutos
      if (w.struct === 'bridge') {
        for (const [side, sw] of [[1, w.swL], [-1, w.swR]]) {
          if (!sw) continue;
          const o0 = side * w.hw, o1 = side * (w.hw + sw);
          ribbon(mesh('sidewalk'), dp, nrm, o0, o1, CURB);
          wall(mesh('curb'), dp, nrm, o0, (p) => p.z, (p) => p.z + CURB);
        }
      }

      // sinalização horizontal
      const keep = keepIntervals(w.length, cuts(w, -w.hw, w.hw, (o) => o.hw + 0.5));
      w.markKeep = keep;
      const lanes = w.lanes ?? (w.oneway ? Math.max(1, Math.round((w.hw * 2) / 3.3)) : 2);
      const dashed = (key, offset, width, dash, gap) => {
        for (const [s0, s1] of keep) {
          for (let s = s0 + gap / 2; s + dash <= s1; s += dash + gap) {
            const pts = slice(dp, s, s + dash);
            if (pts.length >= 2) ribbon(mesh(key), pts, normals(pts), offset - width / 2, offset + width / 2, 0.02);
          }
        }
      };
      const solid = (key, offset, width) => {
        for (const [s0, s1] of keep) {
          const pts = slice(dp, s0, s1);
          if (pts.length >= 2) ribbon(mesh(key), pts, normals(pts), offset - width / 2, offset + width / 2, 0.02);
        }
      };
      const big = !['service', 'track', 'living_street'].includes(w.cls) && w.hw >= 2.5;
      if (big) {
        const center = americas ? 'yellow' : 'white';
        if (!w.oneway) {
          if (lanes >= 4 || ['primary', 'trunk'].includes(w.cls)) {
            solid(center, 0.13, 0.12);
            solid(center, -0.13, 0.12);
          } else {
            dashed(center, 0, 0.14, 3, 6);
          }
          const perDir = Math.floor(lanes / 2);
          const lw = w.hw / Math.max(1, perDir);
          for (let k = 1; k < perDir; k++) { dashed('white', k * lw, 0.12, 3, 6); dashed('white', -k * lw, 0.12, 3, 6); }
        } else if (lanes >= 2) {
          const lw = (2 * w.hw) / lanes;
          for (let k = 1; k < lanes; k++) dashed('white', -w.hw + k * lw, 0.12, 3, 6);
        }
      }
    }

    // viaduto: laterais, fundo, muretas e pilares
    if (w.struct === 'bridge') {
      const eL = w.hw + w.swL, eR = -(w.hw + w.swR);
      const topL = w.swL ? CURB : 0, topR = w.swR ? CURB : 0;
      const m = mesh('concrete');
      wall(m, dp, nrm, eL, (p) => p.z - DECK, (p) => p.z + topL);
      wall(m, dp, nrm, eR, (p) => p.z - DECK, (p) => p.z + topR);
      ribbon(m, dp, nrm, eR, eL, -DECK);
      for (const [e, top, inward] of [[eL, topL, -0.25], [eR, topR, 0.25]]) {
        wall(m, dp, nrm, e + inward, (p) => p.z + top, (p) => p.z + top + 0.9);
        ribbon(m, dp, nrm, e, e + inward, top + 0.9);
      }
      for (let s = 12; s < w.length - 5; s += 28) {
        const p = pointAt(dp, s);
        if (p.z - p.t < 3.5) continue;
        const ang = Math.atan2(p.dy, p.dx);
        const offs = w.hw + Math.max(w.swL, w.swR) > 6 ? [w.hw * 0.55, -w.hw * 0.55] : [0];
        for (const o of offs) {
          box(m, p.x - p.dy * o, p.y + p.dx * o, p.t - 0.5, p.z - DECK, 0.5, 0.5, ang);
        }
      }
    }

    // túnel: paredes; teto só onde está de fato debaixo da terra
    if (w.struct === 'tunnel') {
      const e = w.hw + 0.6;
      const m = mesh('tunnel');
      for (let k = 1; k < dp.length; k++) {
        const a = dp[k - 1], b = dp[k];
        const pts = [a, b], n = [nrm[k - 1], nrm[k]];
        const covered = a.t - a.z > TUNNEL_HEIGHT + 0.6 && b.t - b.z > TUNNEL_HEIGHT + 0.6;
        const top = covered ? (p) => p.z + TUNNEL_HEIGHT : (p) => Math.max(p.z + 1, p.t + 0.8);
        wall(m, pts, n, e, (p) => p.z, top);
        wall(m, pts, n, -e, (p) => p.z, top);
        // passeio estreito entre a pista e a parede (sem ele sobra um vão)
        ribbon(mesh('sidewalk'), pts, n, w.hw, e, CURB);
        ribbon(mesh('sidewalk'), pts, n, -e, -w.hw, CURB);
        wall(mesh('curb'), pts, n, w.hw, (p) => p.z, (p) => p.z + CURB);
        wall(mesh('curb'), pts, n, -w.hw, (p) => p.z, (p) => p.z + CURB);
        if (covered) ribbon(m, pts, n, -e, e, TUNNEL_HEIGHT);
      }
    }
  }

  // ---------- mobiliário gerado ao longo das vias (só posições; as malhas ficam em props.js)
  const props = { lamp: [], parked: [], furniture: [] };
  const osmLamps = osm.elements.filter((e) => e.type === 'node' && e.tags?.highway === 'street_lamp').length;
  for (const w of ways) {
    if (w.kind !== 'drive' || w.struct === 'tunnel') continue;
    const rnd = seeded(w.id);
    // postes: na beira da calçada, lados alternados (só se o OSM não tiver os postes mapeados)
    if (osmLamps < 40 && !w.struct && !w.minor && !['service', 'track'].includes(w.cls)) {
      for (const side of [1, -1]) {
        for (let s = 5 + (side > 0 ? 0 : 17); s < w.length - 4; s += 34) {
          const p = pointAt(w.dp, s);
          const nx = -p.dy, ny = p.dx, o = side * (w.hw + 0.45);
          const x = p.x + nx * o, y = p.y + ny * o;
          // só em calçada de verdade (fora das esquinas e de outras pistas)
          if (ground.classAt(x, y) !== 1 || ground.classAt(x + nx * side * 0.4, y + ny * side * 0.4) === 2) continue;
          if (ground.roadField(x, y) < 0.25) continue;
          props.lamp.push({ x, y, z: ground.zAt(x, y), rot: Math.atan2(-side * ny, -side * nx) });
        }
      }
    }
    // carros estacionados: só onde sobra pista. Rua mão dupla larga (4 carros): dos dois lados;
    // mão única ou mais estreita: de um lado. Nunca na frente de rampa (garagem, faixa de pedestres).
    if (!w.struct && w.markKeep && ['residential', 'unclassified', 'tertiary', 'living_street', 'road'].includes(w.cls) &&
        ((w.oneway && w.hw >= 2.9) || w.hw >= 4.5)) {
      const both = (w.oneway && w.hw >= 3.6) || (!w.oneway && w.hw >= 4.8);
      const sides = both ? [1, -1] : [rnd() < 0.5 ? 1 : -1];
      for (const side of sides) {
        for (const [s0, s1] of w.markKeep) {
          for (let s = s0 + 9; s < s1 - 9; s += 6.3) {
            if (rnd() > 0.5) continue;
            const p = pointAt(w.dp, s);
            const nx = -p.dy, ny = p.dx, o = side * (w.hw - 1.05);
            let blocked = false;
            for (const a of [-2.6, 0, 2.6]) { // o carro tem ~4,5 m: confere a calçada ao longo dele
              const e = side * (w.hw + 0.35), d = ground.dropAt(p.x + p.dx * a + nx * e, p.y + p.dy * a + ny * e);
              if (d.car > 0.05 || d.ped > 0.05) { blocked = true; break; }
            }
            if (blocked) continue;
            props.parked.push({ x: p.x + nx * o, y: p.y + ny * o, z: p.z, rot: Math.atan2(p.dy, p.dx) + (rnd() < 0.2 ? Math.PI : 0), c: rnd() });
          }
        }
      }
    }
    // lixeiras, bancos, paraciclos e floreiras na calçada; contêineres na beira da pista.
    // props.js sorteia o modelo e tira o que bater em poste, árvore, carro ou ponto de ônibus.
    if (w.struct || w.minor || ['service', 'track'].includes(w.cls)) continue;
    const frnd = seeded(w.id * 3 + 7);
    const big = ['primary', 'secondary', 'tertiary', 'trunk'].includes(w.cls);
    const resid = ['residential', 'unclassified', 'living_street'].includes(w.cls);
    // ponto livre na calçada a "off" do eixo: calçada de verdade, sem rampa em volta
    const onWalk = (p, side, off) => {
      const nx = -p.dy, ny = p.dx, x = p.x + nx * side * off, y = p.y + ny * side * off;
      if (ground.classAt(x, y) !== 1 || ground.classAt(x + nx * side * 0.5, y + ny * side * 0.5) === 2) return null;
      if (ground.roadField(x, y) < 0.3) return null;
      for (const a of [-1.2, 1.2]) {
        const d = ground.dropAt(x + p.dx * a, y + p.dy * a);
        if (d.car > 0.05 || d.ped > 0.05) return null;
      }
      return { x, y, z: ground.zAt(x, y), ang: Math.atan2(-side * ny, -side * nx) };
    };
    if (big || resid) {
      for (const side of [1, -1]) {
        const sw = side > 0 ? w.swL : w.swR;
        if (!(sw >= (big ? 2.3 : 2))) continue;
        for (let s = 8 + frnd() * 20; s < w.length - 8; s += big ? 22 + frnd() * 30 : 60 + frnd() * 60) {
          const p = pointAt(w.dp, s);
          // o que cabe nessa calçada
          const opts = [['bin', 0.45]];
          if (big && sw >= 2.8) opts.push(['bench', 0.75], ['bench', 0.75]);
          if (big && sw >= 3) opts.push(['bike', 0.8]);
          if (big && sw >= 2.6) opts.push(['planter', 0.6]);
          const [kind, inset] = opts[Math.floor(frnd() * opts.length)];
          const q = onWalk(p, side, w.hw + inset);
          if (q) props.furniture.push({ kind, ...q, sw, cls: w.cls });
        }
      }
    }
    // contêiner de lixo com rodinhas encostado no meio-fio (rua residencial larga)
    if (['residential', 'unclassified'].includes(w.cls) && w.hw >= 3.5) {
      for (let s = 30 + frnd() * 90; s < w.length - 10; s += 120 + frnd() * 130) {
        const p = pointAt(w.dp, s), side = frnd() < 0.5 ? 1 : -1;
        const nx = -p.dy, ny = p.dx, o = side * (w.hw - 0.75);
        const e = side * (w.hw + 0.35);
        if ([-1.4, 0, 1.4].some((a) => {
          const d = ground.dropAt(p.x + p.dx * a + nx * e, p.y + p.dy * a + ny * e);
          return d.car > 0.05 || d.ped > 0.05;
        })) continue;
        const x = p.x + nx * o, y = p.y + ny * o;
        if (ground.classAt(x, y) !== 2) continue;
        props.furniture.push({ kind: 'dumpster', x, y, z: ground.zAt(x, y), ang: Math.atan2(p.dy, p.dx), sw: 0, cls: w.cls });
      }
    }
  }

  /** Altura do chão desenhado em (x, y): calçada, pista ou terreno. */
  const groundZ = (x, y) => {
    const t = terrainAt(x, y) ?? 0;
    const q = surface.atGround(x, y, t, 2, 2.5);
    if (q && q.way.struct === 'bridge' && q.z - t > 1) return q.z; // em cima do viaduto
    const g = ground.zAt(x, y);
    if (g != null) return g;
    if (!q) return t;
    const onSidewalk = q.way.kind === 'drive' && q.dist > q.way.hw + 0.05 && (q.way.swL || q.way.swR);
    return q.z + (onSidewalk ? CURB : 0);
  };

  // ---------- sinalização vertical (nós do OSM)
  // lugares já ocupados por postes (não empilha placas nem põe em cima de rampa)
  const SPOT = 3, spots = new Map();
  const spotFree = (x, y, r) => {
    const bi = Math.floor(x / SPOT), bj = Math.floor(y / SPOT);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const q of spots.get((bi + a) * 100003 + bj + b) || []) if (Math.hypot(q[0] - x, q[1] - y) < r) return false;
    }
    return true;
  };
  const claim = (x, y) => {
    const k = Math.floor(x / SPOT) * 100003 + Math.floor(y / SPOT);
    if (!spots.has(k)) spots.set(k, []);
    spots.get(k).push([x, y]);
  };
  const onRamp = (x, y) => { const d = ground.dropAt(x, y); return d.car > 0.05 || d.ped > 0.05; };
  const hashN = (a, b) => { const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return v - Math.floor(v); };
  // grupo do semáforo pela direção do tráfego (N-S = 0, L-O = 1)
  const lightGroup = (dx, dy) => (((((Math.atan2(dx, dy) / DEG) + 45) % 180) + 180) % 180 < 90 ? 0 : 1);
  const BIG_CLASSES = new Set(['primary', 'secondary', 'trunk', 'primary_link', 'secondary_link', 'trunk_link']);
  const isBig = (w) => w.hw >= 5 || (w.lanes || 0) >= 3 || BIG_CLASSES.has(w.cls);

  // ponto na beira da via, à direita (ou à esquerda, na mão inglesa) de quem anda no sentido fwd
  const roadside = (w, s, fwd) => {
    const p = pointAt(w.dp, s);
    if (!p) return null;
    const dx = fwd ? p.dx : -p.dx, dy = fwd ? p.dy : -p.dy; // sentido do motorista
    const side = lht ? 1 : -1;
    const sideSw = fwd ? (side > 0 ? w.swL : w.swR) : (side > 0 ? w.swR : w.swL);
    const off = w.hw + (sideSw ? 0.6 : 0.8);
    const nx = -dy * side, ny = dx * side; // normal para o lado escolhido
    return { p, dx, dy, nx, ny, off, sideSw, x: p.x + nx * off, y: p.y + ny * off, z0: p.z + (sideSw ? CURB : 0), ang: Math.atan2(dy, dx) };
  };
  // procura, perto de s, um lugar livre e fora das rampas para um poste
  const findSpot = (w, s, fwd, r = 1.5) => {
    for (const ds of [0, 1.5, -1.5, 3, -3]) {
      const ss = s + ds;
      if (ss < 1 || ss > w.length - 1) continue;
      const q = roadside(w, ss, fwd);
      if (q && spotFree(q.x, q.y, r) && !onRamp(q.x, q.y)) return q;
    }
    return null;
  };

  // grupo focal de 3 luzes (vermelho, amarelo, verde): caixa, anteparo preto com borda branca,
  // lentes e palas. (x, y, zc) = centro da caixa; (dx, dy) = sentido de quem olha; s = escala
  const head3 = (x, y, zc, dx, dy, g, s = 1) => {
    const ang = Math.atan2(dy, dx), H = 0.525 * s;
    box(mesh('head'), x, y, zc - H, zc + H, 0.15 * s, 0.19 * s, ang);
    facingQuad(mesh('plateRim'), x - dx * 0.153 * s, y - dy * 0.153 * s, zc, dx, dy, 0.7 * s, 1.36 * s);
    facingQuad(mesh('head'), x - dx * 0.163 * s, y - dy * 0.163 * s, zc, dx, dy, 0.62 * s, 1.28 * s);
    ['r', 'y', 'g'].forEach((c, k) => {
      const cz = zc + (0.33 - k * 0.33) * s;
      facingQuad(mesh(`lamp${g}${c}`), x - dx * 0.175 * s, y - dy * 0.175 * s, cz, dx, dy, 0.24 * s, 0.24 * s);
      box(mesh('head'), x - dx * 0.255 * s, y - dy * 0.255 * s, cz + 0.125 * s, cz + 0.14 * s, 0.08 * s, 0.14 * s, ang);
    });
  };
  // semáforo de pedestre: boneco vermelho em cima, verde embaixo, voltado para (fx, fy)
  const pedHead = (x, y, z0, fx, fy, g) => {
    const ang = Math.atan2(fy, fx);
    box(mesh('pole'), x, y, z0, z0 + 2.75, 0.05, 0.05, ang);
    box(mesh('head'), x, y, z0 + 2.05, z0 + 2.72, 0.1, 0.17, ang);
    facingQuad(mesh(`ped${g}r`), x - fx * 0.115, y - fy * 0.115, z0 + 2.54, fx, fy, 0.28, 0.28);
    facingQuad(mesh(`ped${g}g`), x - fx * 0.115, y - fy * 0.115, z0 + 2.23, fx, fy, 0.28, 0.28);
    for (const cz of [2.54, 2.23]) box(mesh('head'), x - fx * 0.17, y - fy * 0.17, z0 + cz + 0.145, z0 + cz + 0.16, 0.06, 0.15, ang);
  };
  // placa num poste: quadrada (w = h) ou retangular, centro a zc m do chão
  const signPost = (q, tex, w = 0.8, h = w, zc = 2.35) => {
    const { x, y, z0, dx, dy } = q;
    box(mesh('pole'), x, y, z0, z0 + zc - h / 2 + 0.05, 0.04, 0.04, q.ang);
    facingQuad(mesh(`sign:${tex}`), x - dx * 0.05, y - dy * 0.05, z0 + zc, dx, dy, w, h);
    facingQuad(mesh('signBack'), x - dx * 0.03, y - dy * 0.03, z0 + zc, dx, dy, w, h);
    claim(x, y);
    signCount++;
  };

  const placeSign = (w, i, forward, kind, tex) => {
    // forward: tráfego no sentido da geometria
    const s = w.nodeS[i];
    let back = 0;
    if (arms(w.nodes[i]) >= 3) {
      for (const ref of nodeRefs.get(w.nodes[i])) {
        if (ref.w !== w && ref.w.kind === 'drive') back = Math.max(back, ref.w.hw + Math.max(ref.w.swL, ref.w.swR) + 0.8);
      }
    }
    const q = roadside(w, forward ? s - back : s + back, forward);
    if (!q) return false;
    const { x, y, z0, dx, dy, nx, ny, off } = q;

    if (kind === 'signal') {
      const g = lightGroup(dx, dy);
      if (isBig(w)) {
        // semáforo grande: coluna na calçada e braço sobre a pista, com dois grupos focais
        const top = z0 + 6.05;
        box(mesh('pole'), x, y, z0, top + 0.1, 0.11, 0.11, q.ang);
        // grupos sobre as faixas de quem chega (mão dupla: só a metade da pista desse sentido)
        const a1 = w.oneway ? off - w.hw * 0.55 : off - w.hw * 0.3;
        const a2 = w.oneway ? off - w.hw * 1.45 : off - w.hw * 0.8;
        const L = Math.max(a2 + 0.6, 2.5);
        const aang = Math.atan2(-ny, -nx);
        box(mesh('pole'), x - nx * L / 2, y - ny * L / 2, top - 0.16, top, L / 2, 0.07, aang);
        // mão-francesa: degraus curtos do poste até ~45% do braço
        for (let k = 1; k <= 6; k++) {
          const t = k / 7, d = t * L * 0.45, zz = top - 1.2 * (1 - t);
          box(mesh('pole'), x - nx * d, y - ny * d, zz - 0.04, zz + 0.04, 0.13, 0.03, aang);
        }
        for (const a of [a1, a2]) {
          const hx = x - nx * a, hy = y - ny * a;
          box(mesh('pole'), hx, hy, top - 0.3, top - 0.16, 0.03, 0.03, q.ang);
          head3(hx, hy, top - 0.3 - 0.525, dx, dy, g);
        }
        // repetidor baixo na coluna, para quem para junto da faixa
        head3(x - dx * 0.12, y - dy * 0.12, z0 + 2.4, dx, dy, g, 0.6);
      } else {
        // semáforo de coluna, com repetidor menor embaixo
        box(mesh('pole'), x, y, z0, z0 + 3.0, 0.07, 0.07, q.ang);
        head3(x, y, z0 + 3.525, dx, dy, g);
        head3(x - dx * 0.12, y - dy * 0.12, z0 + 2.15, dx, dy, g, 0.55);
      }
      claim(x, y);
      return true;
    }
    if (!spotFree(x, y, 0.9)) return false;
    signPost(q, tex);
    return true;
  };

  const nodeTags = new Map();
  for (const el of osm.elements) if (el.type === 'node' && el.tags) nodeTags.set(el.id, el.tags);

  let signalCount = 0, signCount = 0, pedCount = 0;
  const crossings = []; // faixas sem semáforo: recebem a placa de "travessia de pedestres"
  for (const [id, tags] of nodeTags) {
    const refs = (nodeRefs.get(id) || []).filter((r) => r.w.kind === 'drive' && r.w.struct !== 'tunnel');
    if (!refs.length) continue;
    const hwTag = tags.highway;
    const dir = tags['traffic_signals:direction'] || tags.direction;

    if (hwTag === 'crossing' || (hwTag === 'traffic_signals' && tags.crossing)) {
      // faixa de pedestres
      if (hwTag === 'crossing' && (tags.crossing === 'unmarked' || tags.crossing === 'no' || tags['crossing:markings'] === 'no')) continue;
      const pedSignals = tags.crossing === 'traffic_signals' || tags['crossing:signals'] === 'yes' ||
        (hwTag === 'traffic_signals' && tags.crossing !== 'no');
      for (const { w, i } of refs) {
        if (w.hw < 2) continue;
        const p = pointAt(w.dp, w.nodeS[i]);
        if (!p) continue;
        const rx = -p.dy, ry = p.dx; // lateral
        for (let o = -w.hw + 0.5; o <= w.hw - 0.4; o += 1.1) {
          const cx = p.x + rx * (o + 0.25), cy = p.y + ry * (o + 0.25);
          box(mesh('zebra'), cx, cy, p.z + 0.03, p.z + 0.03, 1.5, 0.25, Math.atan2(p.dy, p.dx));
        }
        if (pedSignals) {
          // um em cada lado da via, logo depois da faixa, olhando para quem está do outro lado
          const g = lightGroup(p.dx, p.dy);
          for (const sg of [1, -1]) {
            const sw = sg > 0 ? w.swL : w.swR;
            const off = w.hw + (sw ? 0.5 : 0.7);
            const x = p.x + rx * sg * off + p.dx * 1.9, y = p.y + ry * sg * off + p.dy * 1.9;
            if (!spotFree(x, y, 1.0)) continue;
            pedHead(x, y, p.z + (sw ? CURB : 0), rx * sg, ry * sg, g);
            claim(x, y);
            pedCount++;
          }
        } else if (hwTag === 'crossing') crossings.push({ w, i });
      }
      if (hwTag === 'crossing') continue;
    }

    for (const { w, i } of refs) {
      const n = w.nodes.length;
      let dirs = [];
      if (i > 0) dirs.push(true);
      if (!w.oneway && i < n - 1) dirs.push(false);
      if (dir === 'forward') dirs = dirs.filter((d) => d);
      else if (dir === 'backward') dirs = dirs.filter((d) => !d);
      else if (hwTag !== 'traffic_signals' && dirs.length === 2) {
        // placa de PARE/preferência sem sentido: vale para quem vai em direção ao cruzamento mais próximo
        dirs = [w.nodeS[i] > w.length / 2];
      }
      for (const fwd of dirs) {
        if (hwTag === 'traffic_signals') { if (placeSign(w, i, fwd, 'signal')) signalCount++; }
        else if (hwTag === 'stop') placeSign(w, i, fwd, 'sign', 'stop');
        else if (hwTag === 'give_way') placeSign(w, i, fwd, 'sign', 'giveway');
        else if (/^(bump|hump|table|cushion)$/.test(tags.traffic_calming || '')) {
          // lombada (só aparece se o OSM trouxer o nó com traffic_calming)
          const s = fwd ? w.nodeS[i] - 30 : w.nodeS[i] + 30;
          const q = s > 3 && s < w.length - 3 && findSpot(w, s, fwd);
          if (q) signPost(q, 'bump');
        }
      }
    }
    // área escolar (nós com hazard=school_zone/children, se vierem do OSM)
    if (/^(school_zone|children)$/.test(tags.hazard || '')) {
      const { w, i } = refs[0];
      for (const fwd of w.oneway ? [true] : [true, false]) {
        const s = fwd ? w.nodeS[i] - 20 : w.nodeS[i] + 20;
        const q = s > 3 && s < w.length - 3 && findSpot(w, s, fwd);
        if (q) signPost(q, 'school');
      }
    }
  }

  // "travessia de pedestres" (losango amarelo) ~25 m antes das faixas sem semáforo
  for (const { w, i } of crossings) {
    if (w.cls === 'service' || w.cls === 'living_street' || w.cls === 'track') continue;
    for (const fwd of w.oneway ? [true] : [true, false]) {
      const s = fwd ? w.nodeS[i] - 25 : w.nodeS[i] + 25;
      if (s < 6 || s > w.length - 6) continue;
      const q = findSpot(w, s, fwd, 6); // longe de outras placas (faixas vizinhas)
      if (q) signPost(q, 'pedestrian', 0.85);
    }
  }

  // placas de velocidade no início de vias longas
  for (const w of ways) {
    if (w.kind !== 'drive' || !w.maxspeed || w.length < 80 || w.struct === 'tunnel') continue;
    for (const fwd of w.oneway ? [true] : [true, false]) {
      const q = findSpot(w, fwd ? 12 : w.length - 12, fwd);
      if (q) signPost(q, `speed${w.maxspeed}`, 0.75, 0.75, 2.4);
    }
  }

  // mão única: "sentido obrigatório" (seta) na entrada, "sentido proibido" na saída e
  // "proibido virar" para quem, na via transversal, entraria na contramão
  const LOCAL_ONEWAY = new Set(['residential', 'unclassified', 'tertiary', 'living_street', 'road']);
  const turnBan = (w, i, fwd, bx, by) => {
    // fwd: sentido de quem chega ao nó i por w; (bx, by): direção proibida saindo do nó
    const p = pointAt(w.dp, w.nodeS[i]);
    if (!p) return;
    const dx = fwd ? p.dx : -p.dx, dy = fwd ? p.dy : -p.dy;
    const cr = dx * by - dy * bx, dt = dx * bx + dy * by;
    if (Math.abs(cr) < 0.6 || dt > 0.5) return; // só curvas de verdade
    placeSign(w, i, fwd, 'sign', cr > 0 ? 'noleft' : 'noright');
  };
  for (const w of ways) {
    if (w.kind !== 'drive' || !w.oneway || w.struct || !LOCAL_ONEWAY.has(w.cls) || w.length < 25) continue;
    const n = w.nodes.length;
    if (!w.clipA && arms(w.nodes[0]) >= 3) {
      const q = findSpot(w, 7, true);
      if (q) signPost(q, 'ahead', 0.75);
    }
    if (!w.clipB && arms(w.nodes[n - 1]) >= 3) {
      const q = findSpot(w, w.length - 6, false);
      if (q) signPost(q, 'noentry');
      // direção da contramão saindo do nó final
      const e = pointAt(w.dp, w.length);
      for (const ref of nodeRefs.get(w.nodes[n - 1])) {
        const o = ref.w;
        if (o === w || o.kind !== 'drive' || o.struct) continue;
        if (ref.i > 0) turnBan(o, ref.i, true, -e.dx, -e.dy);
        if (ref.i < o.nodes.length - 1 && !o.oneway) turnBan(o, ref.i, false, -e.dx, -e.dy);
      }
    }
  }

  // avenidas: "proibido estacionar" de vez em quando, dos dois lados
  for (const w of ways) {
    if (w.kind !== 'drive' || w.struct || !isBig(w) || w.length < 60) continue;
    for (const fwd of w.oneway ? [true] : [true, false]) {
      for (let s = 30; s < w.length - 20; s += 110) {
        if (hashN(w.id % 100000, Math.round(s) + (fwd ? 0 : 7)) > 0.55) continue;
        const q = findSpot(w, fwd ? s : w.length - s, fwd, 8);
        if (q) signPost(q, 'noparking', 0.75);
      }
    }
  }

  // placas com o nome das ruas: uma por cruzamento, numa esquina, uma placa por rua (empilhadas)
  for (const [id, refs] of nodeRefs) {
    if (arms(id) < 3) continue;
    const drive = refs.filter((r) => r.w.kind === 'drive' && !r.w.struct && r.w.cls !== 'service');
    if (!drive.some((r) => r.w.street)) continue;
    let done = false;
    for (const { w, i } of drive) {
      if (done || !w.street) continue;
      const other = drive.find((r) => r.w.street && r.w.street !== w.street);
      // recua até sair da outra via (fica na esquina, na calçada de w)
      let back = 0;
      for (const r of drive) if (r.w !== w) back = Math.max(back, r.w.hw + Math.max(r.w.swL, r.w.swR) * 0.5 + 0.4);
      for (const fwd of [true, false]) {
        if (done) break;
        const s = fwd ? w.nodeS[i] - back : w.nodeS[i] + back;
        if (s < 1 || s > w.length - 1) continue;
        const q = roadside(w, s, fwd);
        if (!q || !q.sideSw || !spotFree(q.x, q.y, 1.2) || onRamp(q.x, q.y)) continue;
        const { x, y, z0 } = q;
        box(mesh('pole'), x, y, z0, z0 + 3.1, 0.035, 0.035, q.ang);
        // placa paralela à rua, com duas faces (cada uma legível de um lado, sem texto espelhado)
        const plate = (street, ux, uy, zc) => {
          const nx = -uy, ny = ux;
          facingQuad(mesh(`sign:name:${street}`), x - nx * 0.012, y - ny * 0.012, zc, nx, ny, 1.0, 0.25);
          facingQuad(mesh(`sign:name:${street}`), x + nx * 0.012, y + ny * 0.012, zc, -nx, -ny, 1.0, 0.25);
        };
        plate(w.street, q.p.dx, q.p.dy, z0 + 2.95);
        if (other) {
          const po = pointAt(other.w.dp, other.w.nodeS[other.i]);
          if (po) plate(other.w.street, po.dx, po.dy, z0 + 2.65);
        }
        claim(x, y);
        signCount++;
        done = true;
      }
    }
  }

  // ---------- materiais e objetos three.js
  const lambert = (color, offset = 0) => new THREE.MeshLambertMaterial({
    color, side: THREE.DoubleSide,
    polygonOffset: offset !== 0, polygonOffsetFactor: offset, polygonOffsetUnits: offset * 2,
  });
  // asfalto e calçadas com textura fotográfica (coordenadas = metros do mundo), tingida até a cor base
  const textured = (name, color, offset, roughness = 0.95) => {
    const { map, normalMap } = texture(name);
    const want = new THREE.Color(color), m = textureMean(name);
    return new THREE.MeshStandardMaterial({
      map, normalMap, normalScale: new THREE.Vector2(0.7, 0.7), roughness, metalness: 0,
      color: new THREE.Color(Math.min(2.5, want.r / m.r), Math.min(2.5, want.g / m.g), Math.min(2.5, want.b / m.b)),
      side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: offset, polygonOffsetUnits: offset * 2,
    });
  };
  const lampColors = { r: [0xff2a1a, 0x3a0d0a], y: [0xffc21a, 0x3a2c0a], g: [0x2bff5a, 0x0a3a14] };
  const lampMaterials = {};
  const materials = {
    asphalt: textured('asphalt', 0x4a4c50, -1, 0.9),
    path: textured('sidewalk', 0xb9b2a4, -1),
    sidewalk: textured('sidewalk', 0xb3b2ae, -1),
    curb: textured('roof', 0xd2cec6, 0),
    white: lambert(0xf2f2f2, -4),
    yellow: lambert(0xf0b923, -4),
    zebra: lambert(0xf5f5f5, -4),
    concrete: lambert(0xa19d95),
    tunnel: lambert(0x77736c),
    pole: lambert(0x5b6168),
    head: lambert(0x1d1f22),
    signBack: lambert(0x8a8f96),
    plateRim: lambert(0xe8e8e4),     // borda branca do anteparo dos semáforos
  };
  for (const g of [0, 1]) for (const c of ['r', 'y', 'g']) {
    lampMaterials[`${g}${c}`] = new THREE.MeshBasicMaterial({ color: lampColors[c][1], map: lensTexture(), alphaTest: 0.5, side: THREE.DoubleSide });
  }
  // semáforos de pedestre: boneco vermelho/verde (cor branca = aceso, cinza = apagado)
  const pedMaterials = {};
  for (const g of [0, 1]) for (const c of ['r', 'g']) {
    pedMaterials[`${g}${c}`] = new THREE.MeshBasicMaterial({ color: 0x2a2a2a, map: pedLightTexture(c), side: THREE.DoubleSide });
  }
  const signMaterials = [];
  const signTex = (key) => {
    if (key === 'stop') return stopTexture(stopText);
    if (key === 'giveway') return giveWayTexture();
    if (key.startsWith('name:')) return streetNameTexture(key.slice(5));
    if (key === 'noparking' || key === 'noleft' || key === 'noright' || key === 'noentry' || key === 'ahead') return regulatoryTexture(key);
    if (key === 'pedestrian' || key === 'bump' || key === 'school') return warningTexture(key);
    return speedTexture(parseInt(key.slice(5), 10));
  };

  const group = new THREE.Group();
  group.add(ground.group);
  for (const [key, data] of Object.entries(M)) {
    if (data.empty) continue;
    let mat;
    // lentes, bonecos e placas usam o UV do próprio quadrado; o resto, UV = metros do mundo
    const ownUV = key.startsWith('lamp') || key.startsWith('ped') || key.startsWith('sign:');
    if (key.startsWith('lamp')) mat = lampMaterials[key.slice(4)];
    else if (key.startsWith('ped')) mat = pedMaterials[key.slice(3)];
    else if (key.startsWith('sign:')) {
      mat = new THREE.MeshBasicMaterial({ map: signTex(key.slice(5)), transparent: false, alphaTest: 0.5, side: THREE.DoubleSide });
      signMaterials.push(mat);
    } else mat = materials[key];
    const geo = data.geometry();
    if (mat.map && !ownUV) {
      // UV = posição em metros (a textura repete no tamanho real)
      const p = geo.attributes.position.array, uv = geo.attributes.uv.array;
      for (let i = 0, j = 0; i < p.length; i += 3, j += 2) { uv[j] = p[i]; uv[j + 1] = p[i + 1]; }
      if (key === 'curb') for (let i = 0, j = 0; i < p.length; i += 3, j += 2) uv[j + 1] = p[i + 2] * 1.0 + p[i + 1];
    }
    const obj = new THREE.Mesh(geo, mat);
    obj.frustumCulled = false;
    if (key === 'concrete' || key === 'tunnel' || key === 'pole' || key === 'head' || key === 'signBack' || key === 'plateRim' || key.startsWith('sign:')) obj.castShadow = true;
    obj.renderOrder = key === 'white' || key === 'yellow' || key === 'zebra' ? 2 : 1;
    group.add(obj);
  }

  // ciclo dos semáforos: dois grupos (N-S e L-O) alternando
  const CYCLE = 24;
  const updateLights = (time) => {
    const t = time % CYCLE;
    const states = [
      t < 9 ? 'g' : t < 12 ? 'y' : 'r',
      t < 12 ? 'r' : t < 21 ? 'g' : 'y',
    ];
    for (const g of [0, 1]) for (const c of ['r', 'y', 'g']) {
      lampMaterials[`${g}${c}`].color.setHex(lampColors[c][states[g] === c ? 0 : 1]);
    }
    // pedestre: verde enquanto os carros do mesmo grupo estão no vermelho, vermelho piscando nos
    // últimos 3 s desse vermelho (grupo 0: carros parados em [12, 24); grupo 1: em [0, 12))
    const blinkOn = Math.floor(time * 2) % 2 === 0;
    for (const g of [0, 1]) {
      const u = (((t - (g === 0 ? 12 : 0)) % CYCLE) + CYCLE) % CYCLE;
      const walk = u < 9, blink = u >= 9 && u < 12;
      pedMaterials[`${g}g`].color.setHex(walk ? 0xffffff : 0x2a2a2a);
      pedMaterials[`${g}r`].color.setHex(!walk && (!blink || blinkOn) ? 0xffffff : 0x2a2a2a);
    }
  };
  updateLights(0);

  // ponto de partida: via de carro mais próxima de (x, y), fora de túnel
  const findSpawn = (x, y) => {
    let best = null, bestD = Infinity;
    for (const s of surface.segs) {
      const w = s.way;
      if (w.kind !== 'drive' || w.struct === 'tunnel') continue;
      const dx = s.bx - s.ax, dy = s.by - s.ay, l2 = dx * dx + dy * dy || 1;
      const fr = ((x - s.ax) * dx + (y - s.ay) * dy) / l2;
      const f = Math.max(0, Math.min(1, fr));
      const px = s.ax + dx * f, py = s.ay + dy * f;
      let d = Math.hypot(x - px, y - py);
      if (['service', 'track'].includes(w.cls)) d += 40; // prefere ruas de verdade
      if (d < bestD) { bestD = d; best = { s, f, px, py }; }
    }
    if (!best) return null;
    const { s, f, px, py } = best;
    const len = Math.hypot(s.bx - s.ax, s.by - s.ay) || 1;
    const dx = (s.bx - s.ax) / len, dy = (s.by - s.ay) / len;
    // mão de direção: faixa da direita (ou esquerda) em vias de mão dupla
    const lane = s.way.oneway ? 0 : s.way.hw / 2;
    const side = lht ? 1 : -1;
    return {
      x: px - dy * side * lane,
      y: py + dx * side * lane,
      z: lerp(s.az, s.bz, f),
      heading: ((Math.atan2(dx, dy) / DEG) + 360) % 360,
    };
  };

  return {
    origin: O,
    originLngLat: origin,
    scale,
    group,
    surface,
    toLocal,
    toLngLat,
    terrainAt,
    findSpawn,
    updateLights,
    groundZ,
    ground,
    props,
    osm,
    stats: { ways: ways.length, signals: signalCount, signs: signCount, pedSignals: pedCount,
      bridges: ways.filter((w) => w.struct === 'bridge').length, tunnels: ways.filter((w) => w.struct === 'tunnel').length,
      narrowed, ground: ground.stats },
    dispose() {
      group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      ground.dispose();
      Object.values(materials).forEach((m) => m.dispose());
      Object.values(lampMaterials).forEach((m) => m.dispose());
      Object.values(pedMaterials).forEach((m) => m.dispose());
      signMaterials.forEach((m) => m.dispose());
    },
  };
}
