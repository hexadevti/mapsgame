// Camada "Carros estacionados": desenha os carros parados que o worker do mundo calculou para cada bloco detalhado
// (engine/parking.js: em que vaga de cada estacionamento do mapa há um carro). Aqui é só desenho: uma malha
// instanciada por tipo de carro e por bloco, montada uma vez quando o bloco chega e solta quando ele sai.
//
// As malhas ficam num grupo desta camada, não no grupo do bloco: o mundo descarta geometria e material de tudo que
// está no bloco, e os carros dividem os dois entre todos os blocos.
//
// LOTAÇÃO: cada carro traz a ordem de chegada dele (0 = o primeiro). As instâncias ficam nessa ordem, então mostrar
// a lotação da hora é só mudar quantas são desenhadas — de madrugada sobra um carro ou outro, no meio do dia enche.

import * as THREE from 'three';
import { VTYPES, CAR_COL, LOD_NEAR, hexLin, tab } from './common.js';
const PARK_FAR = 900; // m: além disso os carros estacionados não são desenhados
import { vehicleGeo, shadowTex } from './life.js';
import { tag } from '../debug/inspect.js';

// fração das vagas ocupadas por hora (0–23 h): comércio e serviço enchem no horário comercial
const FILL = [0.10, 0.08, 0.07, 0.07, 0.08, 0.12, 0.22, 0.42, 0.66, 0.82, 0.90, 0.94, 0.92, 0.92, 0.94, 0.92, 0.86, 0.76, 0.64, 0.52, 0.40, 0.28, 0.18, 0.13];
const NT = 5;      // tipos que estacionam: os 5 primeiros de VTYPES (hatch, sedã, SUV, picape, van)
const STRIDE = 8;  // [x, y, z, rumo, nx, nz, tipo, ordem]

let st = null;

function setup(ctx) {
  const group = new THREE.Group(); ctx.scene.add(group);
  const matPaint = new THREE.MeshLambertMaterial({ vertexColors: true }), matDetail = new THREE.MeshLambertMaterial({ vertexColors: true });
  const matShadow = new THREE.MeshBasicMaterial({
    map: shadowTex(), transparent: true, premultipliedAlpha: true, blending: THREE.MultiplyBlending, depthWrite: false, fog: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const colW = CAR_COL.reduce((s, c) => s + c[1], 0), cols = CAR_COL.map((c) => hexLin(c[0]));
  return {
    group, matPaint, matDetail, matShadow, cols, colW, built: new Map(), hour: -1,
    types: VTYPES.slice(0, NT).map((t) => ({ ...t, geo: vehicleGeo(t.id) })),
    plane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  };
}

// matriz do carro: frente (+z do modelo) no rumo, deitado no chão de normal n; sw/sl = escala em x e z (sombra)
function pose(M, o, x, y, z, yaw, nx, nz, sw, sl) {
  const ny = Math.sqrt(Math.max(0.01, 1 - nx * nx - nz * nz));
  let fx = Math.sin(yaw), fz = Math.cos(yaw), fy = -(fx * nx + fz * nz) / ny; // frente no plano do chão
  const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
  const rx = ny * fz - nz * fy, ry = nz * fx - nx * fz, rz = nx * fy - ny * fx; // direita = n x frente
  M[o] = rx * sw; M[o + 1] = ry * sw; M[o + 2] = rz * sw; M[o + 3] = 0;
  M[o + 4] = nx; M[o + 5] = ny; M[o + 6] = nz; M[o + 7] = 0;
  M[o + 8] = fx * sl; M[o + 9] = fy * sl; M[o + 10] = fz * sl; M[o + 11] = 0;
  M[o + 12] = x; M[o + 13] = y; M[o + 14] = z; M[o + 15] = 1;
}

function build(c) {
  const P = c.parked, n = P.length / STRIDE, x0 = c.box.x0, z0 = c.box.z0;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => P[a * STRIDE + 7] - P[b * STRIDE + 7]);
  const g = new THREE.Group(), sets = [];
  const sh = new Float32Array(n * 16), rank = new Float32Array(n);
  order.forEach((i, k) => {
    const o = i * STRIDE, T = st.types[P[o + 6]] || st.types[0];
    pose(sh, k * 16, x0 + P[o], P[o + 1] + 0.05, z0 + P[o + 2], P[o + 3], P[o + 4], P[o + 5], T.W * 1.75, T.L * 1.22);
    rank[k] = P[o + 7];
  });
  const shadow = new THREE.InstancedMesh(st.plane, st.matShadow, n);
  shadow.instanceMatrix.array.set(sh); shadow.renderOrder = 2;
  tag(shadow, 'parked:shadow');
  g.add(shadow);
  for (let ti = 0; ti < NT; ti++) {
    const ids = order.filter((i) => P[i * STRIDE + 6] === ti);
    if (!ids.length) continue;
    const T = st.types[ti], paint = new THREE.InstancedMesh(T.geo[0], st.matPaint, ids.length), detail = new THREE.InstancedMesh(T.geo[1], st.matDetail, ids.length);
    const M = paint.instanceMatrix.array, C = new Float32Array(ids.length * 3), r = new Float32Array(ids.length);
    ids.forEach((i, k) => {
      const o = i * STRIDE;
      pose(M, k * 16, x0 + P[o], P[o + 1], z0 + P[o + 2], P[o + 3], P[o + 4], P[o + 5], 1, 1);
      // cor pela posição (a mesma sempre que o bloco é remontado), no peso da frota
      let u = (Math.abs(Math.sin(P[o] * 12.9898 + P[o + 2] * 78.233) * 43758.5453) % 1) * st.colW, ci = 0;
      while (ci < st.cols.length - 1 && (u -= CAR_COL[ci][1]) >= 0) ci++;
      const j = 0.88 + 0.24 * (Math.abs(Math.sin(P[o] * 39.3468 + P[o + 2] * 11.135) * 24634.6345) % 1);
      C[k * 3] = st.cols[ci][0] * j; C[k * 3 + 1] = st.cols[ci][1] * j; C[k * 3 + 2] = st.cols[ci][2] * j;
      r[k] = P[o + 7];
    });
    paint.instanceColor = new THREE.InstancedBufferAttribute(C, 3);
    detail.instanceMatrix = paint.instanceMatrix;
    paint.receiveShadow = detail.receiveShadow = true;
    tag(paint, 'parked'); tag(detail, 'parked');
    g.add(paint, detail);
    sets.push({ paint, detail, rank: r });
  }
  // o bloco inteiro some de uma vez quando sai da vista
  const sphere = new THREE.Sphere(new THREE.Vector3(x0 + c.box.S / 2, P[1], z0 + c.box.S / 2), c.box.S);
  for (const m of g.children) { m.boundingSphere = sphere; m.matrixAutoUpdate = false; }
  g.userData.chunk = c.key;
  st.group.add(g);
  return { src: P, g, sets, shadow, shRank: rank, sphere, fill: -1 };
}

const below = (rank, v) => { let a = 0, b = rank.length; while (a < b) { const m = (a + b) >> 1; if (rank[m] < v) a = m + 1; else b = m; } return a; };

function drop(b) {
  st.group.remove(b.g);
  for (const m of b.g.children) m.dispose(); // só os atributos por instância: geometria e material são de todos
}

export const parkedLayer = {
  id: 'life-parked', group: 'Trânsito', name: 'Carros estacionados', default: true,
  desc: 'carros parados nas vagas dos estacionamentos do mapa (áreas do Overture; os subterrâneos e edifícios-garagem ficam de fora), mais cheios no horário comercial',
  enable(ctx) { st ??= setup(ctx); st.group.visible = true; ctx.world.setOption('parking', true); },
  disable(ctx) {
    ctx.world.setOption('parking', false);
    if (!st) return;
    for (const b of st.built.values()) drop(b);
    st.built.clear(); st.group.visible = false;
  },
  update(ctx) {
    if (!st) return;
    const world = ctx.world, fill = tab(FILL, ctx.hour()), cam = ctx.camera.position;
    for (const [c, b] of st.built) {
      if (world.chunks.get(c.key) === c && c.parked === b.src) continue;
      drop(b); st.built.delete(c); // bloco descartado ou refeito
    }
    for (const c of world.visible) {
      if (!c.parked) continue;
      let b = st.built.get(c);
      if (!b) st.built.set(c, (b = build(c)));
    }
    for (const [c, b] of st.built) {
      // além de ~900 m um carro tem poucos pixels: o bloco inteiro de estacionados some (eram >1 M triângulos)
      const d = b.sphere.center.distanceTo(cam);
      const vis = world.visible.has(c) && d < PARK_FAR + 0.71 * b.sphere.radius; // raio da esfera = lado do bloco
      b.g.visible = vis;
      if (!vis) continue;
      if (b.fill !== fill) {
        b.fill = fill;
        for (const s of b.sets) s.paint.count = s.detail.count = below(s.rank, fill);
        b.shadow.count = below(b.shRank, fill);
      }
      // de longe só a pintura: rodas, vidros e sombra não aparecem
      const near = d < LOD_NEAR + b.sphere.radius;
      b.shadow.visible = near;
      for (const s of b.sets) s.detail.visible = near;
    }
  },
};
