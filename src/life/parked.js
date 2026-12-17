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
import { VTYPES, CAR_COL, LOD_NEAR, hexLin, tab, SH_W, SH_L } from './common.js';
const PARK_FAR = 900; // m: além disso os carros estacionados não são desenhados
import { vehicleGeo, paintMask, shadowMat, shadowDay, vehCaster, PARK_LAYER, LampShadows, SH_WHEEL_K, SH_WHEEL_C } from './life.js';
import { tag } from '../debug/inspect.js';

// fração das vagas ocupadas por hora (0–23 h): comércio e serviço enchem no horário comercial
const FILL = [0.10, 0.08, 0.07, 0.07, 0.08, 0.12, 0.22, 0.42, 0.66, 0.82, 0.90, 0.94, 0.92, 0.92, 0.94, 0.92, 0.86, 0.76, 0.64, 0.52, 0.40, 0.28, 0.18, 0.13];
const NT = 5;      // tipos que estacionam: os 5 primeiros de VTYPES (hatch, sedã, SUV, picape, van)
const STRIDE = 8;  // [x, y, z, rumo, nx, nz, tipo, ordem]

let st = null;
// carros que o usuário tirou da vaga para dirigir (MODO DIRIGIR): não voltam a ser desenhados ali, nem se o bloco for remontado
const taken = new Set();
let takeVer = 0;   // muda quando um carro sai da vaga: a colisão do modo dirigir livre é refeita
const takeKey = (x, z) => Math.round(x * 4) + ',' + Math.round(z * 4);
const ZERO = new Float32Array(16);

function setup(ctx) {
  const group = new THREE.Group(); ctx.scene.add(group);
  const matPaint = new THREE.MeshLambertMaterial({ vertexColors: true }), matDetail = new THREE.MeshLambertMaterial({ vertexColors: true });
  matPaint.defines = { A_PAINT: '1.25' }; matDetail.defines = { A_PAINT: '0.5' };   // verniz da lataria (atmosphere.js)
  const ATMO = THREE.Material.prototype.onBeforeCompile;   // caixas de roda e assoalho sem verniz (life.js, paintMask)
  for (const m of [matPaint, matDetail]) { m.onBeforeCompile = (sh, r) => { ATMO.call(m, sh, r); paintMask(sh); }; m.customProgramCacheKey = () => 'parked-' + m.defines.A_PAINT; }
  const matShadow = shadowMat(), matShadowW = shadowMat(SH_WHEEL_K, SH_WHEEL_C);
  const colW = CAR_COL.reduce((s, c) => s + c[1], 0), cols = CAR_COL.map((c) => hexLin(c[0]));
  return {
    lampSh: new LampShadows(group),
    group, matPaint, matDetail, matShadow, matShadowW, cols, colW, built: new Map(), hour: -1,
    types: VTYPES.slice(0, NT).map((t) => { const geo = vehicleGeo(t.id); return { ...t, geo, proxy: proxyGeo(geo[0]) }; }),
    matProxy: new THREE.MeshBasicMaterial(),
    plane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  };
}

// SOMBRA DOS ESTACIONADOS: em vez da malha inteira (milhares de triângulos por carro — ~1,7 M na vista), duas caixas:
// o bloco de baixo (da altura do assoalho até 60% da altura) e a cabine (o que passa disso, na largura e no
// comprimento dela). 24 triângulos por carro: entram no mapa dos veículos (app.js, sunVeh, refeito todo quadro) sem
// custo, e quem sai da vaga leva a sombra junto. Só a sombra vê essas caixas (camada PARK_LAYER, fora da câmera).
function proxyGeo(g) {
  const P = g.attributes.position.array; let y0 = Infinity, y1 = -Infinity;
  for (let i = 1; i < P.length; i += 3) { y0 = Math.min(y0, P[i]); y1 = Math.max(y1, P[i]); }
  const yb = y0 + 0.6 * (y1 - y0), lo = [Infinity, -Infinity, Infinity, -Infinity], hi = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) {
    const b = P[i + 1] > yb ? hi : lo;
    b[0] = Math.min(b[0], P[i]); b[1] = Math.max(b[1], P[i]); b[2] = Math.min(b[2], P[i + 2]); b[3] = Math.max(b[3], P[i + 2]);
  }
  const out = [], box = (x0, x1, ya, yb2, z0, z1) => {
    const v = (i) => [i & 1 ? x1 : x0, i & 2 ? yb2 : ya, i & 4 ? z1 : z0];
    for (const [a, b, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) out.push(...v(a), ...v(b), ...v(c), ...v(a), ...v(c), ...v(d));
  };
  box(lo[0], lo[1], y0, yb, lo[2], lo[3]);
  if (hi[0] < hi[1]) box(hi[0], hi[1], yb, y1, hi[2], hi[3]);
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
  return geo;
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
  const sh = new Float32Array(n * 16), rank = new Float32Array(n), pos = new Int32Array(n);
  order.forEach((i, k) => {
    pos[i] = k;
    const o = i * STRIDE, T = st.types[P[o + 6]] || st.types[0];
    pose(sh, k * 16, x0 + P[o], P[o + 1] + 0.05, z0 + P[o + 2], P[o + 3], P[o + 4], P[o + 5], T.W * SH_W, T.L * SH_L);
    rank[k] = P[o + 7];
    if (taken.size && taken.has(takeKey(x0 + P[o], z0 + P[o + 2]))) sh.set(ZERO, k * 16);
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
      if (taken.size && taken.has(takeKey(x0 + P[o], z0 + P[o + 2]))) M.set(ZERO, k * 16);
    });
    paint.instanceColor = new THREE.InstancedBufferAttribute(C, 3);
    detail.instanceMatrix = paint.instanceMatrix;
    paint.receiveShadow = detail.receiveShadow = true;
    const proxy = new THREE.InstancedMesh(T.proxy, st.matProxy, ids.length);   // sombra do sol: as duas caixas (proxyGeo)
    proxy.instanceMatrix = paint.instanceMatrix; vehCaster(proxy, null, PARK_LAYER);
    tag(paint, 'parked'); tag(detail, 'parked');
    g.add(paint, detail, proxy);
    let wsh = null;   // sombra de cada roda: a matriz do próprio carro (life.js, wheelShadowGeo)
    if (T.geo.wsh) { wsh = new THREE.InstancedMesh(T.geo.wsh, st.matShadowW, ids.length); wsh.instanceMatrix = paint.instanceMatrix; wsh.renderOrder = 2; tag(wsh, 'parked:shadow'); g.add(wsh); }
    sets.push({ paint, detail, wsh, proxy, rank: r, ids, ti });
  }
  // o bloco inteiro some de uma vez quando sai da vista
  const sphere = new THREE.Sphere(new THREE.Vector3(x0 + c.box.S / 2, P[1], z0 + c.box.S / 2), c.box.S);
  for (const m of g.children) { m.boundingSphere = sphere; m.matrixAutoUpdate = false; }
  g.userData.chunk = c.key;
  st.group.add(g);
  return { src: P, g, sets, shadow, shRank: rank, pos, sphere, fill: -1, x0, z0 };
}

const below = (rank, v) => { let a = 0, b = rank.length; while (a < b) { const m = (a + b) >> 1; if (rank[m] < v) a = m + 1; else b = m; } return a; };

function drop(b) {
  st.group.remove(b.g);
  for (const m of b.g.children) m.dispose(); // só os atributos por instância: geometria e material são de todos
}

/** MODO DIRIGIR: o carro estacionado (desenhado agora) que o raio (origem o, direção d: THREE.Vector3) acerta primeiro;
 *  null se nenhum. t = distância ao longo do raio, para comparar com os veículos da simulação */
export function parkedPick(o, d) {
  if (!st || !st.group.visible) return null;
  let best = null, bt = Infinity;
  for (const b of st.built.values()) {
    if (!b.g.visible) continue;
    const P = b.src;
    for (const s of b.sets) {
      const T = st.types[s.ti], rr = T.L * 0.55 + 0.6;
      for (let k = 0; k < s.paint.count; k++) {
        const o8 = s.ids[k] * STRIDE, x = b.x0 + P[o8], y = P[o8 + 1], z = b.z0 + P[o8 + 2];
        const px = x - o.x, py = y + 0.8 - o.y, pz = z - o.z, t = px * d.x + py * d.y + pz * d.z;
        if (t <= 0 || t >= bt || Math.hypot(px - d.x * t, py - d.y * t, pz - d.z * t) >= rr + t * 0.004) continue;
        const key = takeKey(x, z); if (taken.has(key)) continue;
        const C = s.paint.instanceColor.array;
        bt = t; best = { t, x, y, z, yaw: P[o8 + 3], type: T.id, col: [C[k * 3], C[k * 3 + 1], C[k * 3 + 2]], key, b, s, k, i: s.ids[k] };
      }
    }
  }
  return best;
}
/** o carro escolhido acima saiu da vaga (virou um veículo da simulação): some dali */
export function parkedTake(p) {
  taken.add(p.key); takeVer++;
  p.s.paint.instanceMatrix.array.set(ZERO, p.k * 16); p.s.paint.instanceMatrix.needsUpdate = true;
  p.b.shadow.instanceMatrix.array.set(ZERO, p.b.pos[p.i] * 16); p.b.shadow.instanceMatrix.needsUpdate = true;
}

/** MODO DIRIGIR LIVRE: chave do que está estacionado agora (lotação da hora, carros que saíram); '' com a camada desligada */
export function parkedObsKey() { return st && st.group.visible && st.fill != null ? Math.round(st.fill * 50) + '|' + takeVer : ''; }
/** os carros desenhados agora no bloco c, para a colisão: [x, z (m do bloco), y, rumo, meio comprimento, meia largura] cada */
export function parkedBoxes(c) {
  const P = c.parked; if (!P || !parkedObsKey()) return null;
  const out = [], x0 = c.box.x0, z0 = c.box.z0;
  for (let o = 0; o < P.length; o += STRIDE) {
    if (P[o + 7] >= st.fill || (taken.size && taken.has(takeKey(x0 + P[o], z0 + P[o + 2])))) continue;
    const T = VTYPES[P[o + 6]] || VTYPES[0];
    out.push(P[o], P[o + 2], P[o + 1], P[o + 3], T.L / 2, T.W / 2);
  }
  return out.length ? new Float32Array(out) : null;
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
    st.fill = fill;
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
        for (const s of b.sets) { s.paint.count = s.detail.count = below(s.rank, fill); s.proxy.count = s.paint.count; if (s.wsh) s.wsh.count = s.paint.count; }
        b.shadow.count = below(b.shRank, fill);
      }
      // de longe só a pintura: rodas, vidros e sombra não aparecem
      const near = d < LOD_NEAR + b.sphere.radius;
      const day = shadowDay();
      b.shadow.visible = near && day;
      for (const s of b.sets) { s.detail.visible = s.proxy.visible = near; if (s.wsh) s.wsh.visible = near && day; }
    }
    const LS = st.lampSh;   // sombra na luz dos postes, à noite (life.js): só os de perto
    if (LS.begin()) for (const b of st.built.values()) {
      if (!b.g.visible) continue;
      for (const s of b.sets) { if (!s.proxy.visible) continue; const A = s.paint.instanceMatrix.array, g = st.types[s.ti].geo[0]; for (let k = 0; k < s.paint.count; k++) LS.add(A, k * 16, g); }
    }
    LS.end();
  },
};
