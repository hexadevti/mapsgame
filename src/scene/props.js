// Objetos da cidade, gerados em código (sem arquivos externos): árvores e arbustos
// (vegetation.js), postes, pontos de ônibus, bancos, lixeiras, paraciclos, floreiras, contêineres,
// golas de árvore, canteiros de flores, hidrantes, carros estacionados e postos de gasolina (fuel.js).
// Os modelos do mobiliário (com variantes) ficam em furniture.js.
// Cada tipo vira um InstancedMesh (milhares de objetos = poucas chamadas de desenho).
//
// Eixos locais dos modelos: x = direita, y = frente, z = cima, origem no chão.

import * as THREE from 'three';
import { seeded } from './world.js';
import { buildVegetation, SPECIES_SHADOW } from './vegetation.js';
import { buildToyVegetation, addModelInstances } from './toy.js';
import { T, part, merge, box, cyl, blob, FURNITURE } from './furniture.js';
import { buildFuelStations } from './fuel.js';

// ------------------------------------------------------------------ modelos
const MODELS = {
  // poste de iluminação: braço aponta para +x (para a rua)
  lamp: () => merge([
    cyl(0.11, 0.07, 8, 6, '#5d6166', 0, 0, 4),
    box(1.7, 0.08, 0.08, '#5d6166', 0.85, 0, 7.95),
    box(0.65, 0.3, 0.14, '#d9d4c0', 1.55, 0, 7.86),
  ]),
  // abrigos, bancos, lixeiras, paraciclos... ficam em furniture.js (várias variantes)
  hydrant: () => merge([
    cyl(0.13, 0.13, 0.55, 8, '#c8241c', 0, 0, 0.28),
    blob(0.14, '#c8241c', 0, 0, 0.6, 0.8),
    box(0.4, 0.09, 0.09, '#c8241c', 0, 0, 0.4),
  ]),
};

/** Carro low-poly: { body } recebe a cor da pintura; { detail } tem vidros, rodas e luzes. */
export function carGeometries() {
  const W = 1.78;
  const toCar = (w) => new THREE.Matrix4().set(0, 0, 1, -w / 2, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);
  const extr = (pts, w, color, bevel = 0.04) => {
    const sh = new THREE.Shape(pts.map(([a, b]) => new THREE.Vector2(a, b)));
    const g = new THREE.ExtrudeGeometry(sh, { depth: w - 2 * bevel, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1 });
    return part(g, color, toCar(w - 2 * bevel));
  };
  const body = merge([
    extr([[-2.2, 0.3], [2.12, 0.3], [2.22, 0.52], [2.14, 0.8], [0.95, 0.95], [-1.95, 0.99], [-2.22, 0.86], [-2.26, 0.45]], W, '#ffffff'),
    extr([[0.16, 1.4], [-1.28, 1.43], [-1.26, 1.5], [0.12, 1.47]], W - 0.14, '#ffffff', 0.02),
  ]);
  const detail = [
    extr([[0.95, 0.93], [0.16, 1.41], [-1.28, 1.44], [-1.92, 0.97]], W - 0.18, '#1e2a36', 0.03),
    box(W + 0.02, 0.2, 0.22, '#2a2d31', 0, 2.12, 0.38),
    box(W + 0.02, 0.2, 0.22, '#2a2d31', 0, -2.2, 0.42),
    box(0.42, 0.06, 0.14, '#fff2c4', -0.6, 2.2, 0.68),
    box(0.42, 0.06, 0.14, '#fff2c4', 0.6, 2.2, 0.68),
    box(0.42, 0.06, 0.13, '#b0161a', -0.6, -2.27, 0.78),
    box(0.42, 0.06, 0.13, '#b0161a', 0.6, -2.27, 0.78),
  ];
  for (const [x, y] of [[-0.8, 1.38], [0.8, 1.38], [-0.8, -1.35], [0.8, -1.35]]) {
    detail.push(part(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 10), '#18191b', T(x, y, 0.34).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2))));
    detail.push(part(new THREE.CylinderGeometry(0.18, 0.18, 0.25, 8), '#9aa0a6', T(x, y, 0.34).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2))));
  }
  return { body, detail: merge(detail) };
}

const material = () => new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });

/** Carro do jogador (mesmo modelo dos estacionados). */
export function buildPlayerCar(color = 0xc81e26) {
  const { body, detail } = carGeometries();
  const g = new THREE.Group();
  const paint = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, color });
  g.add(new THREE.Mesh(body, paint), new THREE.Mesh(detail, material()));
  g.traverse((o) => { o.frustumCulled = false; });
  return g;
}

// ------------------------------------------------------------------ sombras "de mentira"
let shadowTex;
function shadowMaterial() {
  if (!shadowTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(0,0,0,0.4)');
    grad.addColorStop(0.6, 'rgba(0,0,0,0.2)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    shadowTex = new THREE.CanvasTexture(c);
  }
  return new THREE.MeshBasicMaterial({
    map: shadowTex, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}

// ------------------------------------------------------------------ colisão simples
class Obstacles {
  constructor() { this.grid = new Map(); this.G = 8; }
  add(x, y, r) {
    const k = `${Math.floor(x / this.G)},${Math.floor(y / this.G)}`;
    (this.grid.get(k) ?? this.grid.set(k, []).get(k)).push({ x, y, r });
  }
  /** Algum obstáculo a menos de r (+ raio dele) de (x, y)? */
  hit(x, y, r) {
    const gi = Math.floor(x / this.G), gj = Math.floor(y / this.G);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const o of this.grid.get(`${gi + a},${gj + b}`) ?? []) {
        const rr = o.r + r;
        if ((o.x - x) ** 2 + (o.y - y) ** 2 < rr * rr) return true;
      }
    }
    return false;
  }
  clearAround(x, y, r) {
    for (const list of this.grid.values()) {
      for (let i = list.length - 1; i >= 0; i--) if ((list[i].x - x) ** 2 + (list[i].y - y) ** 2 < r * r) list.splice(i, 1);
    }
  }
}

// ------------------------------------------------------------------ montagem
const CAR_COLORS = ['#e8e8e8', '#e8e8e8', '#b9bcc0', '#b9bcc0', '#2b2d30', '#2b2d30', '#5c6168', '#8f1d1d', '#1e3f73', '#c9b48a', '#2f5d3a'];

/**
 * Cria os objetos da cidade.
 * @param world  mundo de buildWorld (usa props, osm, surface, groundZ, toLocal)
 * @param satTrees árvores achadas na foto de satélite (detectTrees)
 * @param opts.style  'real' (árvores detalhadas) ou 'toy' (low-poly)
 * @param opts.models modelos .glb opcionais (toy.js/loadModels) que substituem os feitos em código
 */
export function buildProps(world, satTrees = [], lawn = null, { style = 'real', models = null } = {}) {
  const group = new THREE.Group();
  group.name = 'props';
  const obstacles = new Obstacles();
  // itens com "v" = índice da variante em FURNITURE[tipo]
  const list = { lamp: [], shelter: [], bench: [], bin: [], hydrant: [], bike: [], planter: [], dumpster: [], treebox: [], flowerbed: [] };
  const rnd = seeded(12345);
  const coastal = Math.abs(world.originLngLat.lat) < 30;

  // direção para a via mais próxima (ângulo) e distância ao eixo dela
  const towardRoad = (x, y) => {
    const q = world.surface.atGround(x, y, world.terrainAt(x, y) ?? 0);
    if (!q || q.way.kind !== 'drive') return null;
    const d = Math.hypot(q.px - x, q.py - y);
    if (d < 0.05) return { ang: Math.atan2(-q.dx, q.dy), dist: 0, q }; // está no eixo
    return { ang: Math.atan2(q.py - y, q.px - x), dist: d, q };
  };

  // espécie: pelas tags do OSM quando houver; senão sorteada (proporções de rua brasileira)
  const speciesOf = (r, t) => {
    if (t) {
      const name = `${t.genus ?? ''} ${t.species ?? ''} ${t.taxon ?? ''} ${t['species:pt'] ?? ''}`.toLowerCase();
      if (/handroanthus|tabebuia|ipê|ipe/.test(name)) return 'ipe';
      if (/arecaceae|palm|syagrus|roystonea|cocos|phoenix|washingtonia|jerivá|palmeira/.test(name) || t.leaf_type === 'palm') return 'palm';
      if (t.leaf_type === 'needleleaved' || /pinus|araucaria|cupressus|thuja/.test(name)) return 'conical';
    }
    if (r < (coastal ? 0.035 : 0.01)) return 'palm';
    if (r < (coastal ? 0.075 : 0.05)) return 'ipe';
    if (r < (coastal ? 0.12 : 0.1)) return 'conical';
    if (r < 0.48) return 'umbrella';
    return 'broad';
  };
  const IPE = ['#f39ac8', '#ec7fb8', '#e070b0', '#f6d23c', '#f2c62c'];
  const trees = [];
  const addTree = (x, y, s = 1, r = rnd(), tags = null) => {
    if (world.buildings?.hit(x, y, 0.8)) return; // árvore "dentro" de prédio
    if (world.ground?.classAt(x, y) === 2 || (world.ground && world.ground.roadField(x, y) < 0.5)) return; // na pista
    const kind = speciesOf(r, tags);
    const color = new THREE.Color();
    if (kind === 'ipe') color.set(IPE[Math.floor(rnd() * IPE.length)]);
    else {
      // variação de tom: mais amarelada ou mais azulada, mais clara ou mais escura
      const l = 0.82 + rnd() * 0.36, h = rnd() - 0.5;
      color.setRGB(l * (1 + h * 0.12), l, l * (1 - h * 0.18));
    }
    trees.push({ x, y, z: world.groundZ(x, y), rot: rnd() * Math.PI * 2, s: s * (0.85 + rnd() * 0.3), sw: 0.85 + rnd() * 0.3, kind, color });
    obstacles.add(x, y, 0.35);
  };

  // ---- OSM: árvores, fileiras de árvores, postes, pontos de ônibus, bancos...
  const osmTrees = []; // [x, y, tags]
  for (const el of world.osm.elements) {
    const t = el.tags;
    if (!t) continue;
    if (el.type === 'way' && t.natural === 'tree_row' && el.geometry) {
      const pts = el.geometry.filter(Boolean).map((g) => world.toLocal(g.lon, g.lat));
      for (let k = 1; k < pts.length; k++) {
        const [ax, ay] = pts[k - 1], [bx, by] = pts[k], L = Math.hypot(bx - ax, by - ay);
        for (let d = 0; d < L; d += 8) osmTrees.push([ax + ((bx - ax) * d) / L, ay + ((by - ay) * d) / L, t]);
      }
      continue;
    }
    if (el.type !== 'node') continue;
    const [x, y] = world.toLocal(el.lon, el.lat);
    if (Math.abs(x) > 1100 || Math.abs(y) > 1100) continue;
    if (t.natural === 'tree') { osmTrees.push([x, y, t]); continue; }
    if (t.highway === 'street_lamp') {
      const tr = towardRoad(x, y);
      list.lamp.push({ x, y, z: world.groundZ(x, y), rot: tr ? tr.ang : rnd() * 6.28 });
      obstacles.add(x, y, 0.15);
    } else if (t.highway === 'bus_stop') {
      let px = x, py = y;
      const tr = towardRoad(x, y);
      // ponto marcado em cima da rua: vai para a calçada da direita
      if (tr && tr.dist < tr.q.way.hw + 0.5) {
        const off = tr.q.way.hw + 1.4 - tr.dist;
        px = x - Math.cos(tr.ang) * off;
        py = y - Math.sin(tr.ang) * off;
      }
      // avenida: abrigos maiores (com painel de propaganda); rua comum: totem ou abrigo simples
      const way = tr?.q.way;
      const avenue = way && (['primary', 'secondary', 'trunk'].includes(way.cls) || way.hw >= 5);
      const r = rnd();
      const v = avenue ? [0, 3, 2][Math.floor(r * 3)] : r < 0.5 ? 1 : r < 0.75 ? 2 : 0;
      list.shelter.push({ x: px, y: py, z: world.groundZ(px, py), rot: (tr ? tr.ang : 0) - Math.PI / 2, v });
      obstacles.add(px, py, v === 1 ? 0.4 : v === 3 ? 1.4 : 0.9);
    } else if (t.amenity === 'bench') {
      const tr = towardRoad(x, y);
      list.bench.push({ x, y, z: world.groundZ(x, y), rot: (tr && tr.dist < 15 ? tr.ang : rnd() * 6.28) - Math.PI / 2, v: Math.floor(rnd() * FURNITURE.bench.length) });
      obstacles.add(x, y, 0.8);
    } else if (t.amenity === 'waste_basket') {
      const tr = towardRoad(x, y);
      list.bin.push({ x, y, z: world.groundZ(x, y), rot: (tr ? tr.ang : rnd() * 6.28) - Math.PI / 2, v: Math.floor(rnd() * 3) });
      obstacles.add(x, y, 0.3);
    } else if (t.amenity === 'recycling' && t.recycling_type !== 'centre') {
      const tr = towardRoad(x, y);
      list.bin.push({ x, y, z: world.groundZ(x, y), rot: (tr ? tr.ang : rnd() * 6.28) - Math.PI / 2, v: 3 });
      obstacles.add(x, y, 1);
    } else if (t.amenity === 'bicycle_parking') {
      const tr = towardRoad(x, y);
      list.bike.push({ x, y, z: world.groundZ(x, y), rot: (tr && tr.dist < 15 ? tr.ang : rnd() * 6.28) - Math.PI / 2, v: rnd() < 0.7 ? 0 : 1 });
      obstacles.add(x, y, 1.1);
    } else if (t.emergency === 'fire_hydrant') {
      list.hydrant.push({ x, y, z: world.groundZ(x, y), rot: 0 });
    }
  }
  // árvore do OSM só onde a foto mostra copa (cadastro antigo: a árvore pode ter sido cortada)
  for (const [x, y, t] of osmTrees) {
    if (satTrees.canopyAt?.(x, y, 4) === false) continue;
    addTree(x, y, 0.9 + rnd() * 0.4, rnd(), t);
  }

  // ---- satélite: copas que o OSM não tem
  const G = 4, taken = new Set(osmTrees.map(([x, y]) => `${Math.floor(x / G)},${Math.floor(y / G)}`));
  for (const t of satTrees) {
    if (taken.has(`${Math.floor(t.x / G)},${Math.floor(t.y / G)}`)) continue;
    addTree(t.x, t.y, t.s, t.rnd);
  }

  // ---- arbustos nos parques, praças e matas
  // alguns pontos viram canteiros (floreira de tijolo com flores e arbustinhos) ou flores soltas
  const flowers = []; // { x, y, z, rot, s, c }
  const FLOWER_MAX = 20000;
  const PALETTES = [['#e63946', '#ffd166'], ['#f72585', '#ffffff'], ['#ff9f1c', '#e71d36'], ['#9b5de5', '#f15bb5'], ['#fee440', '#ff6b6b'], ['#ffffff', '#4895ef']];
  const flowerAt = (x, y, z, pal) => {
    if (flowers.length >= FLOWER_MAX) return;
    flowers.push({ x, y, z, rot: rnd() * 6.28, s: 0.8 + rnd() * 0.5, c: pal[rnd() < 0.6 ? 0 : 1] });
  };
  for (const p of lawn?.shrubSpots(rnd) ?? []) {
    if (obstacles.hit(p.x, p.y, 1.2) || world.buildings?.hit(p.x, p.y, 0.8)) continue;
    const r = rnd();
    if (r < 0.1 && !obstacles.hit(p.x, p.y, 2.2) && !world.buildings?.hit(p.x, p.y, 2.2)) {
      const v = rnd() < 0.6 ? 0 : 1, rot = rnd() * 6.28, z = world.groundZ(p.x, p.y);
      list.flowerbed.push({ x: p.x, y: p.y, z, rot, v });
      obstacles.add(p.x, p.y, v === 0 ? 1.45 : 1.6);
      const pal = PALETTES[Math.floor(rnd() * PALETTES.length)];
      const c = Math.cos(rot), sn = Math.sin(rot);
      for (let k = 0; k < 25; k++) {
        // ponto dentro da terra do canteiro (redondo r 1,2; retangular 2,7 x 1,3)
        let a, b;
        if (v === 0) { const rr = 1.15 * Math.sqrt(rnd()), t = rnd() * 6.28; a = rr * Math.cos(t); b = rr * Math.sin(t); }
        else { a = (rnd() - 0.5) * 2.6; b = (rnd() - 0.5) * 1.2; }
        flowerAt(p.x + a * c - b * sn, p.y + a * sn + b * c, z + 0.38, pal);
      }
      const nS = 1 + Math.floor(rnd() * 2);
      for (let k = 0; k < nS; k++) {
        const a = v === 0 ? (k - (nS - 1) / 2) * 0.6 : (k - (nS - 1) / 2) * 1.1;
        trees.push({ x: p.x + a * c, y: p.y + a * sn, z: z + 0.38, rot: rnd() * 6.28, s: 0.35 + rnd() * 0.15, sw: 1, kind: 'shrub',
          color: new THREE.Color(0.8, 0.9, 0.7) });
      }
      continue;
    }
    if (r < 0.18) { // manchinha de flores na grama
      const pal = PALETTES[Math.floor(rnd() * PALETTES.length)];
      for (let k = 0; k < 12; k++) {
        const x = p.x + (rnd() - 0.5) * 2.4, y = p.y + (rnd() - 0.5) * 2.4;
        flowerAt(x, y, world.groundZ(x, y), pal);
      }
      continue;
    }
    const l = 0.75 + rnd() * 0.35;
    trees.push({ x: p.x, y: p.y, z: world.groundZ(p.x, p.y), rot: rnd() * 6.28, s: 0.6 + rnd() * 0.8, sw: 1 + rnd() * 0.4,
      kind: 'shrub', color: new THREE.Color(l * 0.95, l, l * 0.85) });
  }
  const veg = style === 'toy' ? buildToyVegetation(trees, models) : buildVegetation(trees);
  group.add(veg.group);

  // ---- gerados ao longo das vias (world.js)
  for (const l of world.props.lamp) { list.lamp.push(l); obstacles.add(l.x, l.y, 0.15); }
  const parked = world.props.parked;
  // carros acompanham a declividade: amostra o chão nas 4 "rodas" e inclina (arfagem e rolagem)
  const upZ = new THREE.Vector3(0, 0, 1), fwd = new THREE.Vector3(), side = new THREE.Vector3(), nrm = new THREE.Vector3();
  for (const p of parked) {
    const fx = Math.cos(p.rot), fy = Math.sin(p.rot), lx = -fy, ly = fx;
    const z = (a, b) => world.groundZ(p.x + fx * a + lx * b, p.y + fy * a + ly * b) ?? p.z;
    const zF = (z(1.4, 0.75) + z(1.4, -0.75)) / 2, zB = (z(-1.4, 0.75) + z(-1.4, -0.75)) / 2;
    const zL = (z(1.4, 0.75) + z(-1.4, 0.75)) / 2, zR = (z(1.4, -0.75) + z(-1.4, -0.75)) / 2;
    const clampS = (v) => Math.max(-0.35, Math.min(0.35, v));
    fwd.set(fx, fy, clampS((zF - zB) / 2.8));
    side.set(lx, ly, clampS((zL - zR) / 1.5));
    nrm.crossVectors(fwd, side).normalize();
    p.tilt = new THREE.Quaternion().setFromUnitVectors(upZ, nrm);
    p.z = (zF + zB) / 2;
  }
  for (const p of parked) {
    for (const k of [-1.15, 1.15]) obstacles.add(p.x + Math.cos(p.rot) * k, p.y + Math.sin(p.rot) * k, 0.95);
  }

  // ---- postos de gasolina (OSM amenity=fuel)
  const fuel = buildFuelStations(world);
  group.add(fuel.group);
  for (const [x, y, r] of fuel.obstacles) obstacles.add(x, y, r);

  // ---- lixeiras, bancos, paraciclos, floreiras e contêineres gerados ao longo das vias (world.js)
  const RADIUS = { bin: 0.3, bench: 0.9, bike: 1.2, planter: 0.8, dumpster: 0.9 };
  for (const f of world.props.furniture ?? []) {
    let v = 0, r = RADIUS[f.kind];
    if (f.kind === 'bin') {
      // papeleira no poste é a mais comum; coleta seletiva só em calçada larga
      const a = rnd();
      v = a < 0.45 ? 1 : a < 0.7 ? 2 : a < 0.85 && f.sw >= 3 ? 3 : 0;
      if (v === 3) r = 1;
    } else v = Math.floor(rnd() * FURNITURE[f.kind].length);
    if (f.kind === 'planter' && v === 2) r = 1.05;
    if (obstacles.hit(f.x, f.y, r + 0.6) || world.buildings?.hit(f.x, f.y, r)) continue;
    // contêiner: comprimento ao longo do meio-fio; o resto: frente (+y) para a rua
    const rot = f.kind === 'dumpster' ? f.ang : f.ang - Math.PI / 2;
    list[f.kind].push({ x: f.x, y: f.y, z: f.z, rot, v });
    if (f.kind === 'dumpster') {
      for (const k of [-0.6, 0.6]) obstacles.add(f.x + Math.cos(rot) * k, f.y + Math.sin(rot) * k, 0.6);
    } else obstacles.add(f.x, f.y, r);
  }

  // ---- gola (canteiro) na base das árvores de calçada; algumas com protetor de ferro
  if (world.ground) {
    const g = world.ground, e = 1.5;
    for (const t of trees) {
      if (t.kind === 'shrub' || g.classAt(t.x, t.y) !== 1 || rnd() > 0.55) continue;
      // giro alinhado com a rua: contrário ao gradiente do campo de distância das pistas
      const gx = g.roadField(t.x + e, t.y) - g.roadField(t.x - e, t.y);
      const gy = g.roadField(t.x, t.y + e) - g.roadField(t.x, t.y - e);
      const rot = Math.atan2(gy, gx);
      const c = Math.cos(rot) * 0.85, s = Math.sin(rot) * 0.85;
      if ([[c - s, s + c], [c + s, s - c], [-c - s, -s + c], [-c + s, -s - c]].some(([a, b]) => g.classAt(t.x + a, t.y + b) !== 1)) continue;
      const v = rnd() < 0.45 ? (rnd() < 0.5 ? 1 : 2) : 0;
      list.treebox.push({ x: t.x, y: t.y, z: t.z, rot, v });
    }
  }

  // ---- malhas instanciadas
  const mat = material();
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), zAxis = new THREE.Vector3(0, 0, 1);
  const pos = new THREE.Vector3(), scl = new THREE.Vector3(), col = new THREE.Color();
  const matrixOf = (it, s = 1, rotOffset = 0) => {
    q.setFromAxisAngle(zAxis, (it.rot ?? 0) + rotOffset);
    if (it.tilt) q.premultiply(it.tilt);
    return m4.compose(pos.set(it.x, it.y, it.z), q, scl.set(s, s, s));
  };
  const instanced = (geo, material, items, fn) => {
    const im = new THREE.InstancedMesh(geo, material, items.length);
    items.forEach((it, i) => fn(im, it, i));
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.frustumCulled = false;
    group.add(im);
    return im;
  };
  const counts = {};
  for (const t of trees) counts[t.kind] = (counts[t.kind] ?? 0) + 1;
  for (const [kind, items] of Object.entries(list)) {
    counts[kind] = items.length;
    if (!items.length) continue;
    if (models?.[kind]) { addModelInstances(group, models[kind], items, (it) => matrixOf(it, it.s ?? 1)); continue; }
    if (MODELS[kind]) { instanced(MODELS[kind](), mat, items, (im, it, i) => im.setMatrixAt(i, matrixOf(it, it.s ?? 1))); continue; }
    // uma malha instanciada por variante
    const byV = new Map();
    for (const it of items) {
      const v = (it.v ?? 0) % FURNITURE[kind].length;
      (byV.get(v) ?? byV.set(v, []).get(v)).push(it);
    }
    for (const [v, its] of byV) instanced(FURNITURE[kind][v](), mat, its, (im, it, i) => im.setMatrixAt(i, matrixOf(it, it.s ?? 1)));
  }
  // flores: tufo verde + botão colorido (cor por instância)
  counts.flowers = flowers.length;
  if (flowers.length) {
    instanced(merge([blob(0.11, '#3f6b2e', 0, 0, 0.1, 0.7)]), mat, flowers, (im, it, i) => im.setMatrixAt(i, matrixOf(it, it.s)));
    instanced(merge([blob(0.075, '#ffffff', 0, 0, 0.26, 0.75)]), mat, flowers, (im, it, i) => {
      im.setMatrixAt(i, matrixOf(it, it.s));
      im.setColorAt(i, col.set(it.c));
    });
  }
  counts.fuel = fuel.count;
  // carros estacionados (modelo com frente em +y; rot = direção da frente)
  counts.parked = parked.length;
  if (parked.length && models?.car) {
    addModelInstances(group, models.car, parked.map((p) => ({ ...p, rot: p.rot - Math.PI / 2 })), (it) => matrixOf(it));
  } else if (parked.length) {
    const { body, detail } = carGeometries();
    const items = parked.map((p) => ({ ...p, rot: p.rot - Math.PI / 2 }));
    instanced(body, mat, items, (im, it, i) => {
      im.setMatrixAt(i, matrixOf(it));
      im.setColorAt(i, col.set(CAR_COLORS[Math.floor(it.c * CAR_COLORS.length)]));
    });
    instanced(detail, mat, items, (im, it, i) => im.setMatrixAt(i, matrixOf(it)));
  }
  // sombras sob árvores e carros
  const shadows = [];
  for (const t of trees) {
    const r = SPECIES_SHADOW[t.kind] * t.s * (t.sw ?? 1);
    shadows.push({ x: t.x, y: t.y, z: t.z + 0.04, sx: r, sy: r, rot: 0 });
  }
  for (const p of parked) shadows.push({ x: p.x, y: p.y, z: p.z + 0.03, sx: 5.2, sy: 2.4, rot: p.rot, tilt: p.tilt });
  if (shadows.length) {
    instanced(new THREE.PlaneGeometry(1, 1), shadowMaterial(), shadows, (im, it, i) => {
      q.setFromAxisAngle(zAxis, it.rot);
      if (it.tilt) q.premultiply(it.tilt);
      im.setMatrixAt(i, m4.compose(pos.set(it.x, it.y, it.z), q, scl.set(it.sx, it.sy, 1)));
    });
  }

  return {
    group,
    obstacles,
    counts,
    /** Vento e nível de detalhe das árvores (foco = ponto olhado). */
    update: (time, fx, fy) => veg.update(time, fx, fy),
    dispose() {
      veg.dispose();
      group.remove(veg.group);
      fuel.dispose();
      group.remove(fuel.group);
      group.traverse((o) => {
        if (o.userData.shared) { o.dispose?.(); return; } // modelos em cache: só a instância
        o.geometry?.dispose(); o.material?.dispose?.();
      });
    },
  };
}
