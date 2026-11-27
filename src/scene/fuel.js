// Postos de gasolina (OSM amenity=fuel, nó ou área): piso de concreto, cobertura com faixa
// colorida e luminárias, pilares, ilhas com bombas e totem de preços. As "bandeiras" são
// combinações de cores genéricas inventadas (sem nome nem logotipo de marca real).
//
// A cobertura fica alinhada com a rua mais próxima, num lugar livre da quadra (fora da pista,
// da calçada e dos prédios). Se o posto for um nó, procura em volta dele; se for área, dentro dela.

import * as THREE from 'three';
import { merge, box, part, T, bar } from './furniture.js';
import { pointInRing } from './satellite.js';

// [cor principal, cor da faixa / detalhes]
const BRANDS = [
  ['#0f7c7a', '#f2f2f2'], ['#5b2a86', '#f28c1c'], ['#1d3557', '#a7d129'],
  ['#8c1c24', '#b8bec4'], ['#e0661b', '#2b2f33'], ['#2a8fd6', '#ffffff'], ['#2f4f2f', '#e7d27a'],
];

const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

// placa de preços (genérica), desenhada uma vez
let priceTex;
function priceTexture() {
  if (priceTex) return priceTex;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, 128, 256);
  const rows = [['GASOLINA', '6,19'], ['ADITIVADA', '6,39'], ['ETANOL', '4,29'], ['DIESEL', '5,99']];
  g.textAlign = 'center';
  rows.forEach(([name, price], i) => {
    const y = 14 + i * 60;
    g.fillStyle = '#222'; g.font = 'bold 15px Arial, sans-serif'; g.fillText(name, 64, y + 12);
    g.fillStyle = '#111'; g.fillRect(10, y + 18, 108, 34);
    g.fillStyle = '#ff3b2f'; g.font = 'bold 28px "Courier New", monospace'; g.fillText(price, 64, y + 45);
  });
  priceTex = new THREE.CanvasTexture(c);
  priceTex.colorSpace = THREE.SRGBColorSpace;
  priceTex.anisotropy = 4;
  return priceTex;
}

/** Peças do posto no referencial dele: x ao longo da rua, +y para a rua, z para cima. */
function stationParts(L, W, [main, accent], H = 6.1) {
  // H: topo da cobertura; o padrão é 6,1 m, a do OSM pode ser outra
  const dz = H - 6.1;
  const p = [];
  const white = '#f1f0ec';
  // piso de concreto (desce um pouco para cobrir desníveis do terreno)
  p.push(box(L + 3, W + 3, 0.5, '#b4b1aa', 0, 0, -0.22));
  // ilhas com pilar e bombas (carros param dos dois lados: bombas viradas para ±x)
  const n = Math.max(2, Math.round(L / 6.5));
  const obst = [];
  for (let i = 0; i < n; i++) {
    const x = -L / 2 + (L * (i + 0.5)) / n;
    p.push(box(1.1, W * 0.6, 0.2, '#d8d5ce', x, 0, 0.1));
    p.push(box(1.12, 0.3, 0.21, '#e8c21c', x, W * 0.3 - 0.15, 0.1), box(1.12, 0.3, 0.21, '#e8c21c', x, -W * 0.3 + 0.15, 0.1));
    p.push(box(0.45, 0.45, 5.0 + dz, white, x, 0, 2.7 + dz / 2));
    p.push(box(0.5, 0.5, 0.5, main, x, 0, 0.45));
    obst.push([x, 0, 0.4]);
    for (const y of [-W * 0.18, W * 0.18]) {
      p.push(box(0.6, 0.5, 1.6, white, x, y, 1.0));
      p.push(box(0.64, 0.54, 0.24, main, x, y, 1.9));
      p.push(box(0.64, 0.54, 0.08, accent, x, y, 1.74));
      for (const s of [-1, 1]) {
        p.push(box(0.02, 0.34, 0.26, '#1b2b36', x + s * 0.31, y, 1.45));       // visor
        p.push(box(0.06, 0.08, 0.16, '#222', x + s * 0.32, y + 0.15, 1.05));   // bico
        p.push(bar([x + s * 0.32, y + 0.15, 0.98], [x + s * 0.45, y + 0.1, 0.35], 0.02, '#1a1a1a', 4));
      }
      obst.push([x, y, 0.45]);
    }
  }
  // cobertura: laje branca, faixa da bandeira e luminárias embaixo
  p.push(box(L, W, 0.9, white, 0, 0, 5.65 + dz));
  p.push(box(L + 0.16, W + 0.16, 0.42, main, 0, 0, 5.8 + dz));
  p.push(box(L + 0.2, W + 0.2, 0.1, accent, 0, 0, 5.48 + dz));
  for (let i = 0; i < Math.floor(L / 3); i++) {
    for (let j = 0; j < Math.floor(W / 3); j++) {
      p.push(box(1.0, 0.45, 0.04, '#fffbe8', -L / 2 + 1.5 + i * 3 + (L % 3) / 2, -W / 2 + 1.5 + j * 3 + (W % 3) / 2, 5.19 + dz));
    }
  }
  // totem de preços na esquina da frente
  const tx = L / 2 + 0.6, ty = W / 2 + 0.8;
  p.push(box(0.3, 0.3, 1.0, '#8a8c8f', tx - 0.45, ty, 0.5), box(0.3, 0.3, 1.0, '#8a8c8f', tx + 0.45, ty, 0.5));
  p.push(box(1.5, 0.42, 5.2, main, tx, ty, 3.6));
  p.push(box(1.56, 0.46, 1.1, accent, tx, ty, 6.55));
  p.push(box(1.2, 0.44, 0.12, accent, tx, ty, 1.15));
  obst.push([tx, ty, 0.8]);
  return { geo: merge(p), obst, totem: [tx, ty] };
}

/**
 * @param world mundo de buildWorld (osm, toLocal, ground, surface, buildings, groundZ)
 * @returns { group, obstacles: [[x, y, r]], count, dispose }
 */
export function buildFuelStations(world) {
  const group = new THREE.Group();
  group.name = 'fuel';
  const obstacles = [];
  const geos = [], mats = [];
  const ground = world.ground;
  if (!ground) return { group, obstacles, count: 0, dispose() {} };

  // ruas de carro (para alinhar a cobertura)
  const segs = world.surface.segs.filter((s) => s.way.kind === 'drive' && s.way.struct !== 'tunnel' && !s.way.minor);
  const nearestRoad = (x, y) => {
    let best = null;
    for (const s of segs) {
      const dx = s.bx - s.ax, dy = s.by - s.ay, l2 = dx * dx + dy * dy || 1;
      const f = Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / l2));
      const px = s.ax + dx * f, py = s.ay + dy * f, d = Math.hypot(x - px, y - py);
      if (d < 60 && (!best || d < best.d)) {
        const l = Math.sqrt(l2);
        best = { d, px, py, dx: dx / l, dy: dy / l, way: s.way };
      }
    }
    return best;
  };

  // todas as estações (nós e áreas), sem repetir o nó que cai dentro da área
  const found = [];
  for (const el of world.osm.elements) {
    if (el.tags?.amenity !== 'fuel') continue;
    if (el.type === 'node') {
      const [x, y] = world.toLocal(el.lon, el.lat);
      found.push({ id: el.id, x, y, ring: null });
    } else if (el.type === 'way' && el.geometry?.length > 3) {
      const ring = el.geometry.filter(Boolean).map((g) => world.toLocal(g.lon, g.lat));
      let cx = 0, cy = 0;
      for (const [x, y] of ring) { cx += x; cy += y; }
      found.push({ id: el.id, x: cx / ring.length, y: cy / ring.length, ring });
    }
  }
  found.sort((a, b) => (b.ring ? 1 : 0) - (a.ring ? 1 : 0)); // áreas primeiro
  const placed = [];
  const canopies = new Map((world.fuelCanopies ?? []).map((c) => [c.station, c]));
  const priceMat = new THREE.MeshLambertMaterial({ map: priceTexture(), side: THREE.DoubleSide });
  const panels = [];

  for (const st of found) {
    const cano = canopies.get(st.id);
    if (cano) { st.x = cano.cx; st.y = cano.cy; }
    if (Math.abs(st.x) > 1100 || Math.abs(st.y) > 1100 || ground.classAt(st.x, st.y) < 0) continue;
    if (placed.some((p) => Math.hypot(p[0] - st.x, p[1] - st.y) < 35)) continue;
    if (st.ring && st.ring.length && placed.some((p) => pointInRing(p[0], p[1], st.ring))) continue;
    const road = nearestRoad(st.x, st.y);
    if (!road) continue;
    // normal da rua para o lado do posto
    let nx = -road.dy, ny = road.dx;
    if ((st.x - road.px) * nx + (st.y - road.py) * ny < 0) { nx = -nx; ny = -ny; }
    const ux = road.dx, uy = road.dy;
    // tamanho: área do OSM limita; nó = posto típico
    let L = 14, W = 9;
    if (cano) {
      // a cobertura do OSM manda: mesmo tamanho (pelos extremos ao longo da rua)
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const [x, y] of cano.ring) {
        const a = (x - st.x) * ux + (y - st.y) * uy, b = (x - st.x) * nx + (y - st.y) * ny;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
      }
      L = Math.max(6, Math.min(30, a1 - a0));
      W = Math.max(5, Math.min(16, b1 - b0));
      st.x += ux * (a0 + a1) / 2 + nx * (b0 + b1) / 2;
      st.y += uy * (a0 + a1) / 2 + ny * (b0 + b1) / 2;
    } else if (st.ring) {
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const [x, y] of st.ring) {
        const a = (x - st.x) * ux + (y - st.y) * uy, b = (x - st.x) * nx + (y - st.y) * ny;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
      }
      L = Math.max(8, Math.min(24, (a1 - a0) * 0.65));
      W = Math.max(7, Math.min(12, (b1 - b0) * 0.6));
    }
    L = Math.round(L); W = Math.round(W);
    // livre? (pega a área do piso + 1 m de folga)
    const free = (cx, cy) => {
      for (let i = -3; i <= 3; i++) {
        for (let j = -3; j <= 3; j++) {
          const a = (i / 3) * (L / 2 + 2), b = (j / 3) * (W / 2 + 2);
          const x = cx + ux * a + nx * b, y = cy + uy * a + ny * b;
          if (ground.classAt(x, y) !== 0) return false;
          if (world.buildings?.hit(x, y, 0.3)) return false;
          if (ground.waterAt?.(x, y)) return false;
        }
      }
      return true;
    };
    // candidatos: atrás da calçada, perto do ponto do OSM
    const along0 = (st.x - road.px) * ux + (st.y - road.py) * uy;
    const back = road.way.hw + Math.max(road.way.swL, road.way.swR) + W / 2 + 2.2;
    let at = cano ? [st.x, st.y] : null;
    if (!at) search: for (const extra of [0, 2, 4, 7, 10]) {
      for (const da of [0, -3, 3, -6, 6, -10, 10, -14, 14]) {
        const cx = road.px + ux * (along0 + da) + nx * (back + extra);
        const cy = road.py + uy * (along0 + da) + ny * (back + extra);
        if (Math.hypot(cx - st.x, cy - st.y) > 40) continue;
        if (st.ring && !pointInRing(cx, cy, st.ring)) continue;
        if (free(cx, cy)) { at = [cx, cy]; break search; }
      }
    }
    if (!at) continue;
    placed.push(at);
    const z = world.groundZ(at[0], at[1]);
    const brand = BRANDS[Math.floor(hash(st.id % 100000) * BRANDS.length)];
    const { geo, obst, totem } = stationParts(L, W, brand, cano ? cano.h : 6.1);
    // +y do modelo aponta para a rua (-n); +x ao longo dela
    const th = Math.atan2(nx, -ny);
    const m = T(at[0], at[1], z).multiply(new THREE.Matrix4().makeRotationZ(th));
    geo.applyMatrix4(m);
    geos.push(geo);
    const c = Math.cos(th), s = Math.sin(th);
    for (const [ox, oy, r] of obst) obstacles.push([at[0] + ox * c - oy * s, at[1] + ox * s + oy * c, r]);
    // placas de preço dos dois lados do totem
    for (const side of [1, -1]) {
      const g = new THREE.PlaneGeometry(1.2, 2.4);
      g.rotateX(Math.PI / 2);                      // plano em x-z, normal -y
      if (side > 0) g.rotateZ(Math.PI);            // virada para +y (rua)
      g.translate(totem[0], totem[1] + side * 0.215, 3.9);
      g.applyMatrix4(m);
      panels.push(g);
    }
  }

  if (geos.length) {
    const g = merge(geos);
    geos.forEach((x) => x.dispose());
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const mesh = new THREE.Mesh(g, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    mats.push(mat);
  }
  if (panels.length) {
    const g = mergeSimple(panels);
    const mesh = new THREE.Mesh(g, priceMat);
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  mats.push(priceMat);

  return {
    group,
    obstacles,
    count: placed.length,
    dispose() {
      group.traverse((o) => o.geometry?.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}

// junta planos com uv (o merge de furniture.js descarta uv)
function mergeSimple(list) {
  const pos = [], uv = [], nrm = [], idx = [];
  for (const g of list) {
    const b = pos.length / 3;
    pos.push(...g.attributes.position.array); uv.push(...g.attributes.uv.array); nrm.push(...g.attributes.normal.array);
    for (const i of g.index.array) idx.push(i + b);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setIndex(idx);
  out.computeBoundingSphere();
  return out;
}
