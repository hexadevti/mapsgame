// Mobiliário urbano low-poly feito em código: ajudantes de montagem de malhas e as variantes de
// lixeiras, bancos, pontos de ônibus, paraciclos, floreiras, contêineres de lixo, gradis de árvore
// e canteiros de flores. Cada variante é uma geometria (cor por vértice) que vira um InstancedMesh.
//
// Eixos locais dos modelos: x = direita, y = frente, z = cima, origem no chão.
// Convenções de giro (props.js): bancos/abrigos/paraciclos/floreiras têm a frente (+y) para a rua
// e o comprimento em x (ao longo da calçada); contêiner tem o comprimento em x.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ------------------------------------------------------------------ montagem de malhas
export const T = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
export const UP = new THREE.Matrix4().makeRotationX(Math.PI / 2); // cilindros/cones do three ficam em Y

export function part(geo, color, matrix) {
  let g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  if (matrix) g.applyMatrix4(matrix);
  const c = new THREE.Color(color);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export function merge(parts) {
  const g = mergeGeometries(parts.flat());
  g.computeVertexNormals(); // não indexada => normais "facetadas" (visual low-poly)
  g.computeBoundingSphere();
  return g;
}

export const box = (w, d, h, color, x, y, z) => part(new THREE.BoxGeometry(w, d, h), color, T(x, y, z));
export const boxM = (w, d, h, color, m) => part(new THREE.BoxGeometry(w, d, h), color, m);
export const cyl = (r0, r1, h, seg, color, x, y, z) => part(new THREE.CylinderGeometry(r1, r0, h, seg), color, T(x, y, z).multiply(UP));
export const blob = (r, color, x, y, z, sz = 1, detail = 0) =>
  part(new THREE.IcosahedronGeometry(r, detail), color, T(x, y, z).multiply(new THREE.Matrix4().makeScale(1, 1, sz)));

const Y = new THREE.Vector3(0, 1, 0);
/** Barra cilíndrica de a até b ([x,y,z]). */
export function bar(a, b, r, color, seg = 6) {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const L = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(Y, d.normalize());
  const m = new THREE.Matrix4().compose(new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), q, new THREE.Vector3(1, 1, 1));
  return part(new THREE.CylinderGeometry(r, r, L, seg), color, m);
}
/** Tubo seguindo uma linha de pontos. */
export const tube = (pts, r, color, seg = 6) => pts.slice(1).map((p, i) => bar(pts[i], p, r, color, seg));

// ------------------------------------------------------------------ cores
const C = {
  wood: '#8a5a35', woodLight: '#a8743f', iron: '#333333', ironGreen: '#24402e', concrete: '#b9b5ad',
  steel: '#b8bcc0', steelDark: '#7d8288', post: '#4a4f55', glass: '#a9c4d6', soil: '#4a3726',
  plant: '#3f6b2e', plantDark: '#2f5524', brick: '#a0523a',
};

// ------------------------------------------------------------------ lixeiras
const BINS = [
  // 0 cesto verde redondo (o modelo antigo)
  () => merge([cyl(0.24, 0.22, 0.9, 8, '#2f5a45', 0, 0, 0.45), cyl(0.26, 0.26, 0.06, 8, '#1f2f28', 0, 0, 0.92)]),
  // 1 papeleira laranja presa num poste (a lixeira mais comum das calçadas brasileiras)
  () => merge([
    cyl(0.04, 0.04, 1.15, 6, '#6b7076', 0, -0.24, 0.575),
    box(0.1, 0.06, 0.12, '#6b7076', 0, -0.17, 0.95),
    cyl(0.17, 0.2, 0.5, 10, '#e8731c', 0, 0, 0.88),
    cyl(0.21, 0.21, 0.04, 10, '#c45a10', 0, 0, 1.14),
  ]),
  // 2 aço inox com tampa abaulada e boca de descarte
  () => merge([
    cyl(0.25, 0.25, 0.82, 10, C.steel, 0, 0, 0.41),
    blob(0.26, C.steelDark, 0, 0, 0.84, 0.35, 1),
    box(0.22, 0.06, 0.1, '#222426', 0, 0.22, 0.74),
    cyl(0.27, 0.27, 0.04, 10, '#5f6469', 0, 0, 0.02),
  ]),
  // 3 coleta seletiva: papel, plástico, vidro, metal (azul, vermelho, verde, amarelo) numa estrutura
  () => {
    const cols = ['#1f5fb0', '#c8241c', '#2e8b3e', '#e8c21c'];
    const parts = cols.map((c, i) => {
      const x = (i - 1.5) * 0.44;
      return [box(0.38, 0.36, 0.7, c, x, 0, 0.45), box(0.4, 0.38, 0.05, new THREE.Color(c).multiplyScalar(0.7), x, 0, 0.82),
        box(0.18, 0.02, 0.06, '#1a1a1a', x, 0.18, 0.7)];
    });
    return merge([...parts.flat(), box(0.05, 0.05, 1.0, C.post, -0.92, -0.1, 0.5), box(0.05, 0.05, 1.0, C.post, 0.92, -0.1, 0.5),
      box(1.9, 0.04, 0.05, C.post, 0, -0.18, 0.9), box(1.9, 0.04, 0.05, C.post, 0, -0.18, 0.12)]);
  },
];

// contêiner de lixo com rodas (beira da pista, ruas residenciais): comprimento em x
const DUMPSTERS = ['#2f6b3a', '#3d4a57', '#6b6f72'].map((body) => () => {
  const dark = new THREE.Color(body).multiplyScalar(0.7);
  const lid = new THREE.Matrix4().makeTranslation(0, 0.02, 1.3).multiply(new THREE.Matrix4().makeRotationX(-0.12));
  const parts = [
    box(1.8, 1.05, 1.0, body, 0, 0, 0.72),
    boxM(1.86, 1.12, 0.06, dark, lid),
    box(1.9, 0.08, 0.08, dark, 0, -0.56, 1.05),  // alça de trás
    box(0.06, 1.1, 0.12, dark, -0.92, 0, 0.5),
    box(0.06, 1.1, 0.12, dark, 0.92, 0, 0.5),
  ];
  for (const [x, y] of [[-0.75, -0.4], [0.75, -0.4], [-0.75, 0.4], [0.75, 0.4]]) {
    parts.push(part(new THREE.CylinderGeometry(0.11, 0.11, 0.07, 8), '#18191b', T(x, y, 0.11).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2))));
    parts.push(box(0.05, 0.05, 0.12, C.post, x, y, 0.2));
  }
  return merge(parts);
});

// ------------------------------------------------------------------ bancos (frente = +y)
const BENCHES = [
  // 0 madeira com encosto e pés de ferro (o modelo antigo)
  () => merge([
    box(1.7, 0.45, 0.06, C.wood, 0, 0, 0.45),
    box(1.7, 0.06, 0.4, C.wood, 0, -0.22, 0.78),
    box(0.06, 0.45, 0.45, C.iron, -0.7, 0, 0.22),
    box(0.06, 0.45, 0.45, C.iron, 0.7, 0, 0.22),
  ]),
  // 1 concreto sem encosto (bloco com chanfro)
  () => merge([
    box(1.8, 0.5, 0.38, C.concrete, 0, 0, 0.19),
    box(1.86, 0.56, 0.07, '#c9c5bd', 0, 0, 0.415),
  ]),
  // 2 banco de praça de ferro fundido, com braços e ripas de madeira
  () => {
    const p = [];
    for (let k = 0; k < 4; k++) p.push(box(1.6, 0.09, 0.04, C.wood, 0, 0.17 - k * 0.11, 0.45));
    for (let k = 0; k < 3; k++) {
      const z = 0.6 + k * 0.13, y = -0.24 - k * 0.025;
      p.push(box(1.6, 0.03, 0.08, C.wood, 0, y, z));
    }
    for (const x of [-0.82, 0.82]) {
      p.push(box(0.05, 0.05, 0.45, C.ironGreen, x, 0.2, 0.22));          // pé da frente
      p.push(box(0.05, 0.05, 0.92, C.ironGreen, x, -0.26, 0.46));        // pé de trás + encosto
      p.push(box(0.05, 0.5, 0.05, C.ironGreen, x, -0.02, 0.43));         // apoio do assento
      p.push(box(0.06, 0.48, 0.05, C.ironGreen, x, -0.02, 0.68));        // braço
      p.push(box(0.05, 0.05, 0.24, C.ironGreen, x, 0.2, 0.56));
    }
    return merge(p);
  },
  // 3 banco moderno: tábuas largas de madeira sobre dois blocos de concreto
  () => {
    const p = [box(0.32, 0.52, 0.4, C.concrete, -0.7, 0, 0.2), box(0.32, 0.52, 0.4, C.concrete, 0.7, 0, 0.2)];
    for (let k = 0; k < 5; k++) p.push(box(2.0, 0.09, 0.06, C.woodLight, 0, -0.22 + k * 0.11, 0.43));
    return merge(p);
  },
];

// ------------------------------------------------------------------ pontos de ônibus (frente = +y)
// abrigo de cobertura curva: arcos de chapa metálica
function curvedRoof(width, R, zc, a0, a1, n, color) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const t0 = a0 + ((a1 - a0) * k) / n, t1 = a0 + ((a1 - a0) * (k + 1)) / n;
    const y0 = R * Math.sin(t0), z0 = zc + R * Math.cos(t0), y1 = R * Math.sin(t1), z1 = zc + R * Math.cos(t1);
    const L = Math.hypot(y1 - y0, z1 - z0), ang = Math.atan2(z1 - z0, y1 - y0);
    out.push(boxM(width, L + 0.01, 0.05, color, T(0, (y0 + y1) / 2, (z0 + z1) / 2).multiply(new THREE.Matrix4().makeRotationX(ang))));
  }
  return out;
}
const SHELTERS = [
  // 0 abrigo de vidro (o modelo antigo)
  () => merge([
    box(3.6, 1.7, 0.1, '#7d868f', 0, 0, 2.55),
    box(3.4, 0.05, 1.9, C.glass, 0, -0.75, 1.4),
    box(0.06, 1.4, 1.9, C.glass, -1.7, -0.1, 1.4),
    box(0.08, 0.08, 2.5, C.post, -1.75, -0.78, 1.25),
    box(0.08, 0.08, 2.5, C.post, 1.75, -0.78, 1.25),
    box(0.08, 0.08, 2.5, C.post, -1.75, 0.78, 1.25),
    box(0.08, 0.08, 2.5, C.post, 1.75, 0.78, 1.25),
    box(2.4, 0.4, 0.06, C.wood, 0, -0.45, 0.48),
    box(0.5, 0.06, 0.9, '#1f5fb0', 1.3, 0.8, 2.1),
  ]),
  // 1 totem: poste simples com placa de parada e quadro de horários
  () => merge([
    cyl(0.05, 0.05, 2.9, 6, '#6b7076', 0, 0, 1.45),
    box(0.5, 0.04, 0.62, '#1f5fb0', 0, 0.06, 2.6),
    box(0.4, 0.045, 0.1, '#f2f2f2', 0, 0.06, 2.72),
    box(0.4, 0.045, 0.06, '#f2f2f2', 0, 0.06, 2.45),
    box(0.34, 0.04, 0.48, '#e9e6dc', 0, 0.06, 1.55),
    box(0.38, 0.03, 0.52, '#3a3d40', 0, 0.04, 1.55),
  ]),
  // 2 abrigo de cobertura curva metálica, fundo de chapa perfurada e banco
  () => {
    const R = 1.6, zc = 0.9, a = 36 * Math.PI / 180;
    const yb = -R * Math.sin(a) + 0.12;
    return merge([
      ...curvedRoof(3.6, R, zc, -a, a, 6, '#8e979f'),
      box(0.09, 0.09, 2.2, C.post, -1.6, yb, 1.1),
      box(0.09, 0.09, 2.2, C.post, 1.6, yb, 1.1),
      box(3.2, 0.04, 1.5, '#9aa3aa', 0, yb, 1.25),
      box(3.2, 0.05, 0.05, C.post, 0, yb, 2.0),
      box(2.6, 0.38, 0.05, C.steel, 0, yb + 0.25, 0.47),
      box(0.05, 0.3, 0.45, C.post, -1.1, yb + 0.2, 0.23),
      box(0.05, 0.3, 0.45, C.post, 1.1, yb + 0.2, 0.23),
      box(0.45, 0.05, 0.6, '#1f5fb0', 1.6, yb + 0.07, 2.45),
    ]);
  },
  // 3 abrigo grande com painel de anúncio iluminado na lateral (avenidas)
  () => merge([
    box(4.6, 1.8, 0.12, '#2e3236', 0, 0, 2.6),
    box(4.62, 1.82, 0.04, '#d9dde0', 0, 0, 2.52),
    box(4.2, 0.05, 1.9, C.glass, 0, -0.8, 1.4),
    box(0.1, 0.1, 2.55, C.post, -2.2, -0.82, 1.27),
    box(0.1, 0.1, 2.55, C.post, 2.2, -0.82, 1.27),
    box(0.1, 0.1, 2.55, C.post, -2.2, 0.8, 1.27),
    box(0.16, 1.35, 2.0, '#2e3236', 2.25, -0.05, 1.3),            // caixa do anúncio
    box(0.02, 1.2, 1.8, '#f6f0dc', 2.34, -0.05, 1.3),               // face iluminada (fora)
    box(0.02, 1.2, 1.8, '#e8f0f6', 2.16, -0.05, 1.3),               // face iluminada (dentro)
    box(3.2, 0.42, 0.06, C.steel, -0.3, -0.5, 0.48),
    box(0.05, 0.3, 0.45, C.post, -1.6, -0.5, 0.23),
    box(0.05, 0.3, 0.45, C.post, 1.0, -0.5, 0.23),
    box(1.6, 0.05, 0.3, '#1f5fb0', -1.2, 0.9, 2.35),                // letreiro com nome da parada
  ]),
];

// ------------------------------------------------------------------ paraciclos (comprimento em x)
const BIKES = [
  // 0 U invertido (4 arcos), bicicletas paradas ao longo de y
  () => {
    const p = [];
    for (let k = 0; k < 4; k++) {
      const x = (k - 1.5) * 0.85, r = 0.022;
      const pts = [[x, -0.38, 0], [x, -0.38, 0.62]];
      for (let a = 1; a <= 5; a++) { const t = Math.PI - (a * Math.PI) / 6; pts.push([x, 0.38 * Math.cos(t) * 1, 0.62 + 0.2 * Math.sin(t)]); }
      pts.push([x, 0.38, 0.62], [x, 0.38, 0]);
      p.push(...tube(pts, r, '#3a3d40'));
    }
    return merge(p);
  },
  // 1 serpentina (onda de tubo amarelo)
  () => {
    const pts = [];
    const n = 7;
    for (let k = 0; k <= n * 6; k++) {
      const t = k / (n * 6), x = -1.4 + 2.8 * t;
      pts.push([x, 0, 0.08 + 0.7 * Math.abs(Math.sin(t * n * Math.PI / 2 * 1.0001))]);
    }
    pts[0][2] = 0; pts[pts.length - 1][2] = 0;
    return merge([...tube(pts, 0.025, '#e3b31c'), box(2.9, 0.12, 0.04, '#5a5d60', 0, 0, 0.02)]);
  },
];

// ------------------------------------------------------------------ floreiras (frente = +y)
function flowerDots(colors, pts, z, r = 0.07) {
  return pts.map(([x, y], i) => blob(r, colors[i % colors.length], x, y, z, 0.8));
}
const PLANTERS = [
  // 0 vaso redondo de concreto com arbusto e flores vermelhas
  () => merge([
    cyl(0.45, 0.55, 0.6, 10, C.concrete, 0, 0, 0.3),
    cyl(0.5, 0.5, 0.03, 10, C.soil, 0, 0, 0.6),
    blob(0.42, C.plant, 0, 0, 0.88, 0.8, 1),
    ...flowerDots(['#d62c3a', '#f2f2f2'], [[0.3, 0.2], [-0.25, 0.28], [0.1, -0.35], [-0.32, -0.15], [0.35, -0.12]], 0.88),
  ]),
  // 1 floreira quadrada de concreto com flores amarelas e roxas
  () => merge([
    box(0.9, 0.9, 0.55, '#c3beb3', 0, 0, 0.275),
    box(0.8, 0.8, 0.04, C.soil, 0, 0, 0.55),
    blob(0.38, C.plantDark, 0, 0, 0.78, 0.75, 1),
    ...flowerDots(['#f2c62c', '#7b4bb0'], [[0.28, 0.28], [-0.28, 0.28], [0.28, -0.28], [-0.28, -0.28], [0, 0.33], [0.33, 0]], 0.72),
  ]),
  // 2 jardineira comprida de tijolo com folhagem e flores
  () => {
    const p = [box(2.0, 0.6, 0.5, C.brick, 0, 0, 0.25), box(2.06, 0.66, 0.05, '#c9c5bd', 0, 0, 0.52), box(1.9, 0.5, 0.06, C.soil, 0, 0, 0.5)];
    for (let k = 0; k < 4; k++) p.push(blob(0.3, k % 2 ? C.plant : C.plantDark, -0.72 + k * 0.48, 0, 0.66, 0.7, 1));
    p.push(...flowerDots(['#e86aa6', '#f2f2f2', '#f08a1c'], [[-0.85, 0.2], [-0.5, -0.2], [-0.15, 0.22], [0.2, -0.18], [0.55, 0.2], [0.85, -0.15]], 0.78));
    return merge(p);
  },
];

// ------------------------------------------------------------------ árvores de calçada (giro = ao longo da rua)
const TREEBOX = [
  // 0 caixa de terra com borda de concreto (sem gradil)
  () => merge([box(1.2, 1.2, 0.06, '#b7b3aa', 0, 0, 0.0), box(1.04, 1.04, 0.07, C.soil, 0, 0, 0.005)]),
  // 1 caixa + gradil quadrado de ferro
  () => {
    const p = [box(1.2, 1.2, 0.06, '#b7b3aa', 0, 0, 0.0), box(1.04, 1.04, 0.07, C.soil, 0, 0, 0.005)];
    const h = 0.5, col = '#2b2e30';
    for (const [x, y] of [[-h, -h], [h, -h], [h, h], [-h, h]]) p.push(box(0.04, 0.04, 1.1, col, x, y, 0.55));
    for (const z of [0.35, 1.05]) {
      p.push(box(1.04, 0.03, 0.03, col, 0, -h, z), box(1.04, 0.03, 0.03, col, 0, h, z));
      p.push(box(0.03, 1.04, 0.03, col, -h, 0, z), box(0.03, 1.04, 0.03, col, h, 0, z));
    }
    for (let k = -2; k <= 2; k++) {
      const o = k * 0.2;
      p.push(box(0.02, 0.02, 0.7, col, o, -h, 0.7), box(0.02, 0.02, 0.7, col, o, h, 0.7));
      p.push(box(0.02, 0.02, 0.7, col, -h, o, 0.7), box(0.02, 0.02, 0.7, col, h, o, 0.7));
    }
    return merge(p);
  },
  // 2 caixa + protetor redondo verde (anel com hastes)
  () => {
    const p = [box(1.2, 1.2, 0.06, '#b7b3aa', 0, 0, 0.0), box(1.04, 1.04, 0.07, C.soil, 0, 0, 0.005)];
    const col = '#2e5a3a', r = 0.42, n = 10;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      p.push(box(0.025, 0.025, 1.3, col, Math.cos(a) * r, Math.sin(a) * r, 0.65));
    }
    for (const z of [0.4, 1.28]) {
      const ring = [];
      for (let k = 0; k <= 12; k++) { const a = (k / 12) * Math.PI * 2; ring.push([Math.cos(a) * r, Math.sin(a) * r, z]); }
      p.push(...tube(ring, 0.02, col, 4));
    }
    return merge(p);
  },
];

// ------------------------------------------------------------------ canteiros de praça (as flores são instanciadas à parte)
const FLOWERBEDS = [
  // 0 redondo de tijolo (r ~1,4 m)
  () => merge([
    cyl(1.45, 1.45, 0.35, 16, C.brick, 0, 0, 0.175),
    cyl(1.5, 1.5, 0.05, 16, '#c9c5bd', 0, 0, 0.36),
    cyl(1.3, 1.3, 0.05, 16, C.soil, 0, 0, 0.37),
  ]),
  // 1 retangular 3 × 1,6 m de alvenaria pintada
  () => merge([
    box(3.0, 1.6, 0.35, '#d9d2c3', 0, 0, 0.175),
    box(3.06, 1.66, 0.05, '#bdb7aa', 0, 0, 0.36),
    box(2.8, 1.4, 0.05, C.soil, 0, 0, 0.37),
  ]),
];

/** Flor: botão colorido (a cor vem da instância) sobre um tufo verde. */
export function flowerGeometry() {
  return merge([
    blob(0.11, '#3f6b2e', 0, 0, 0.1, 0.7),
    blob(0.075, '#ffffff', 0, 0, 0.26, 0.75),
  ]);
}

/** Variantes por tipo: listas de fábricas de geometria. */
export const FURNITURE = {
  bin: BINS,
  dumpster: DUMPSTERS,
  bench: BENCHES,
  shelter: SHELTERS,
  bike: BIKES,
  planter: PLANTERS,
  treebox: TREEBOX,
  flowerbed: FLOWERBEDS,
};
