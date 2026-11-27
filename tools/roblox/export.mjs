// Exporta uma área do OpenStreetMap num JSON compacto para montar no Roblox (prova de conceito).
// Uso: node tools/roblox/export.mjs [lat] [lng] [raio_m]
// Saída: tools/roblox/area.json — coordenadas locais em metros (x = leste, z = sul, como no Roblox).
// Mesma lógica de altura de src/scene/buildings.js (height / building:levels / estimativa pelo tipo).

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decodePng } from './png.mjs';

const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const lat0 = Number(process.argv[2] ?? -23.5614);
const lng0 = Number(process.argv[3] ?? -46.6560);
const R = Number(process.argv[4] ?? 300);

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const around = `(around:${R},${lat0},${lng0})`;
const query = `[out:json][timeout:90];
(
  way["building"]${around};
  way["building:part"]${around};
  way["highway"]${around};
  node["natural"="tree"]${around};
  way["leisure"~"^(park|garden|playground|pitch)$"]${around};
  way["landuse"~"^(grass|recreation_ground|forest|village_green)$"]${around};
  way["natural"~"^(wood|scrub|water)$"]${around};
  relation["type"="multipolygon"]["leisure"~"^(park|garden)$"]${around};
  relation["type"="multipolygon"]["natural"~"^(wood|scrub|water)$"]${around};
  relation["type"="multipolygon"]["landuse"~"^(grass|forest)$"]${around};
);
out body geom qt;`;

// cache da resposta (mesma consulta = mesmo arquivo), para reexportar sem depender do Overpass
const cacheFile = fileURLToPath(new URL(`./.osm-${lat0}_${lng0}_${R}.json`, import.meta.url));
async function overpass() {
  if (existsSync(cacheFile)) { console.log('OSM do cache', cacheFile); return JSON.parse(readFileSync(cacheFile, 'utf8')); }
  let last;
  for (let round = 0; round < 3; round++) for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (/error/i.test(json.remark ?? '')) throw new Error(json.remark);
      console.log('OSM de', new URL(url).host);
      writeFileSync(cacheFile, JSON.stringify(json));
      return json;
    } catch (e) { last = e; console.warn('falhou', url, e.message); }
  }
  throw last;
}

const M_LAT = 111320, M_LNG = 111320 * Math.cos(lat0 * Math.PI / 180);
const proj = (p) => [+((p.lon - lng0) * M_LNG).toFixed(2), +(-(p.lat - lat0) * M_LAT).toFixed(2)];
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };

const HOUSE = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow']);
const SMALL = new Set(['garage', 'garages', 'shed', 'kiosk', 'carport', 'hut']);
const INDUSTRIAL = new Set(['industrial', 'warehouse', 'manufacture', 'service']);
const RESID = new Set(['apartments', 'residential', 'dormitory', 'hotel']);
const SHOPS = new Set(['retail', 'commercial', 'supermarket', 'office']);

function area(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return a / 2;
}
// ruído determinístico por id
const rand = (id) => { const x = Math.sin(id * 12.9898) * 43758.5453; return x - Math.floor(x); };

function height(t, a, id) {
  const type = t.building && t.building !== 'yes' ? t.building : (t['building:part'] !== 'yes' && t['building:part']) || 'yes';
  const lv = num(t['building:levels']);
  let h = num(t.height) ?? num(t['building:height']);
  if (h == null && lv != null) h = lv * 3 + 0.6;
  if (h == null) {
    if (SMALL.has(type)) h = 3;
    else if (HOUSE.has(type)) h = 6.2;
    else if (INDUSTRIAL.has(type)) h = 9;
    else if (RESID.has(type)) h = 15;
    else if (SHOPS.has(type)) h = 9;
    else h = a < 90 ? 5.5 : a < 250 ? 7 : a < 1200 ? 9.5 : 11;
    h *= 0.9 + rand(id) * 0.25;
  }
  h = Math.max(2.5, Math.min(h, 600));
  let minH = num(t.min_height) ?? (num(t['building:min_level']) != null ? num(t['building:min_level']) * 3 : 0);
  if (minH >= h - 0.3) minH = Math.max(0, h - 1);
  return { h: +h.toFixed(1), minH: +minH.toFixed(1), type };
}

// largura da pista (m) por tipo de via
const ROAD_W = {
  motorway: 14, trunk: 14, primary: 12, secondary: 10, tertiary: 9, residential: 8, unclassified: 7,
  living_street: 6, service: 4.5, motorway_link: 7, trunk_link: 7, primary_link: 7, secondary_link: 6, tertiary_link: 6,
  pedestrian: 6, footway: 2, path: 1.8, cycleway: 2, steps: 2,
};
const FOOT = new Set(['footway', 'path', 'cycleway', 'steps', 'pedestrian']);

// área arborizada: mata/bosque, ou parque grande (em São Paulo quase sempre tem copa densa)
function isWood(t, pts) {
  return t.natural === 'wood' || t.landuse === 'forest' || (t.leisure === 'park' && Math.abs(area(pts)) > 4000);
}

const json = await overpass();
const out = { center: [lat0, lng0], radius: R, buildings: [], roads: [], trees: [], green: [], water: [], woods: [] };
const ways = json.elements.filter((e) => e.type === 'way' && e.geometry);
// prédio que tem partes: desenha só as partes
const partIds = new Set();
for (const w of ways) if (w.tags['building:part']) partIds.add(w.id);

for (const w of ways) {
  const t = w.tags ?? {};
  const pts = w.geometry.map(proj);
  const closed = w.nodes[0] === w.nodes[w.nodes.length - 1];
  if (closed) pts.pop();
  if ((t.building || t['building:part']) && closed && pts.length >= 3) {
    let ring = pts;
    const a = area(ring);
    if (a > 0) ring = ring.slice().reverse(); // anti-horário visto de cima (x leste, z sul)
    const { h, minH, type } = height(t, Math.abs(a), w.id);
    if (t.layer && num(t.layer) < 0) continue;
    out.buildings.push({
      id: w.id, h, minH, type, part: !!t['building:part'],
      color: t['building:colour'] ?? null, roof: t['roof:colour'] ?? null,
      pts: ring,
    });
  } else if (t.highway && t.area !== 'yes') {
    if (t.tunnel && t.tunnel !== 'no') continue;
    const w0 = num(t.width) ?? ROAD_W[t.highway];
    if (!w0) continue;
    out.roads.push({ k: t.highway, w: w0, foot: FOOT.has(t.highway), br: t.bridge && t.bridge !== 'no' ? 1 : 0, pts });
  } else if (closed && (t.natural === 'water')) {
    out.water.push(pts);
  } else if (closed && (t.leisure || t.landuse || t.natural)) {
    out.green.push(pts);
    if (isWood(t, pts)) out.woods.push(pts);
  }
}
// multipolígonos (ex.: parques grandes): costura os membros "outer" em anéis fechados
for (const r of json.elements.filter((e) => e.type === 'relation' && e.members)) {
  const t = r.tags ?? {};
  let segs = r.members.filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry.map(proj));
  const key = (p) => p[0].toFixed(1) + ',' + p[1].toFixed(1);
  while (segs.length) {
    let ring = segs.shift();
    let grew = true;
    while (grew && key(ring[0]) !== key(ring[ring.length - 1])) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i], end = key(ring[ring.length - 1]);
        if (key(s[0]) === end) ring = ring.concat(s.slice(1));
        else if (key(s[s.length - 1]) === end) ring = ring.concat(s.slice().reverse().slice(1));
        else continue;
        segs.splice(i, 1); grew = true; break;
      }
    }
    if (key(ring[0]) !== key(ring[ring.length - 1]) || ring.length < 4) continue;
    ring.pop();
    if (t.natural === 'water') out.water.push(ring);
    else { out.green.push(ring); if (isWood(t, ring)) out.woods.push(ring); }
  }
}
// contornos de prédio com partes por cima: remove o contorno (as partes já descrevem o volume)
const parts = out.buildings.filter((b) => b.part);
out.buildings = out.buildings.filter((b) => {
  if (b.part) return true;
  const [cx, cz] = b.pts.reduce((s, p) => [s[0] + p[0] / b.pts.length, s[1] + p[1] / b.pts.length], [0, 0]);
  return !parts.some((p) => inside(p.pts, cx, cz));
});
function inside(poly, x, z) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
for (const n of json.elements) if (n.type === 'node' && n.tags?.natural === 'tree') out.trees.push(proj(n));

// relevo: grade regular (m) amostrada dos mesmos tiles terrarium do app (z15, bilinear)
const EZ = 15, TS = 256, STEP = 10;
const tileCache = new Map();
async function tile(tx, ty) {
  const k = `${tx}/${ty}`;
  if (!tileCache.has(k)) {
    const res = await fetch(TERRARIUM_URL.replace('{z}', EZ).replace('{x}', tx).replace('{y}', ty));
    if (!res.ok) throw new Error(`tile ${k}: HTTP ${res.status}`);
    const { data, bpp } = decodePng(Buffer.from(await res.arrayBuffer()));
    const f = new Float32Array(TS * TS);
    for (let i = 0; i < TS * TS; i++) f[i] = data[i * bpp] * 256 + data[i * bpp + 1] + data[i * bpp + 2] / 256 - 32768;
    tileCache.set(k, f);
  }
  return tileCache.get(k);
}
function toPixel(lng, lat) {
  const n = 2 ** EZ * TS, s = Math.sin(lat * Math.PI / 180);
  return [((lng + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}
async function elevPx(X, Y) {
  const t = await tile(Math.floor(X / TS), Math.floor(Y / TS));
  return t[(Y % TS) * TS + (X % TS)];
}
async function elevAt(x, z) {
  const [px, py] = toPixel(lng0 + x / M_LNG, lat0 - z / M_LAT);
  const X = Math.floor(px - 0.5), Y = Math.floor(py - 0.5), fx = px - 0.5 - X, fy = py - 0.5 - Y;
  const [a, b, c, d] = await Promise.all([elevPx(X, Y), elevPx(X + 1, Y), elevPx(X, Y + 1), elevPx(X + 1, Y + 1)]);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
const EXT = Math.ceil((R * 1.25) / STEP) * STEP, N = (2 * EXT) / STEP + 1;
const grid = [];
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) grid.push(await elevAt(-EXT + i * STEP, -EXT + j * STEP));
const base = Math.min(...grid);
out.elev = { x0: -EXT, z0: -EXT, step: STEP, n: N, base: +base.toFixed(1), h: grid.map((v) => +(v - base).toFixed(1)) };
console.log(`relevo ${N}x${N}, ${base.toFixed(0)}–${Math.max(...grid).toFixed(0)} m`);

const file = fileURLToPath(new URL('./area.json', import.meta.url));
writeFileSync(file, JSON.stringify(out));
console.log(`prédios ${out.buildings.length}, vias ${out.roads.length}, árvores ${out.trees.length}, verdes ${out.green.length}, água ${out.water.length}`);
console.log(file);
