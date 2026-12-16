// Camada "Iluminação pública": desenha os postes e os fios que o worker do mundo calculou para cada bloco detalhado
// (engine/lighting.js: onde há poste, de que tipo, e por onde passa fio). Aqui é só desenho:
//  - uma malha instanciada por tipo de poste e por bloco (poste de rede com luminária, com transformador, coluna de
//    iluminação, lanterna de topo, torre de transmissão, poste simples);
//  - os fios do bloco numa malha de linhas só, cada vão em catenária (parábola com a flecha do vão);
//  - à noite, o vidro da luminária acende, com um halo em volta e uma poça de luz no chão embaixo dela.
// As malhas ficam num grupo desta camada, não no grupo do bloco (o mundo descarta geometria e material de tudo que
// está no bloco, e os postes dividem os dois entre todos os blocos).

import * as THREE from 'three';
import { GB, hexLin } from '../life/common.js';
import { POST, WIRE, OFF } from '../engine/lighting.js';
import { tag } from '../debug/inspect.js';
import { atmo, SL_MAX, SLP } from './atmosphere.js';

// por poste: [x, y, z, ax, az, tipo, H, nx, nz]; por fio: [x0, y0, z0, x1, y1, z1, tipo, H, ax0, az0, ax1, az1, v0, v1]
const PS = 9, WS = 14;
const COLUMN_H = 10, TOWER_H = 30; // altura em que a coluna e a torre são modeladas (a instância escala para a H dela)
// torre: [altura, meia largura] de cada cruzeta e a altura do cabo para-raios, para H = TOWER_H
const ARMS = [[20.5, 4.6], [24.5, 5.4], [28.5, 4.2]], PEAK = 31.5, DROP = 1.3;
// condutores do poste de rede: [afastamento do eixo para o lado da rua, altura, flecha (fração do vão)]. Com
// cruzeta, a média tensão fica lado a lado; na estrutura vertical (calçada estreita), empilhada do lado da rua.
// O condutor k de uma ponta vai ao condutor k da outra.
const STREET = [[-0.75, 8.95, 0.016], [0, 8.95, 0.016], [0.75, 8.95, 0.016], [0.22, 7.2, 0.02], [0.22, 5.7, 0.03]];
const VERT = [[0.24, 8.95, 0.016], [0.24, 8.55, 0.016], [0.24, 8.15, 0.016], [0.22, 7.2, 0.02], [0.22, 5.7, 0.03]];
// no afastador (calçada sem lugar nem para a vertical): o mesmo empilhamento mais para fora, sobre a beira da pista.
// Um por nível da estrutura (OFF do motor): o avanço do afastador leva o suporte de 0,2 m ao afastamento do nível
const OUT = OFF.slice(2).map((o) => o[0] - OFF[1][0]);
const LISTS = [STREET, VERT, ...OUT.map((d) => VERT.map((c) => [c[0] + d, c[1], c[2]]))];
// onde fica o vidro da luminária em cada tipo: [avanço no braço, altura], e o raio da poça de luz (x a altura)
const HEAD = { [POST.POLE]: [2.5, 7.8], [POST.POLE_TR]: [2.5, 7.8], [POST.POLE_V]: [2.5, 7.8], [POST.POLE_A]: [2.5, 7.8], [POST.POLE_A2]: [2.5, 7.8], [POST.POLE_A3]: [2.5, 7.8], [POST.POLE_LAMP]: [2.5, 7.8], [POST.COLUMN]: [1.9, 9.86], [POST.TOP]: [0, 4.35] };
const POOL = 1.5, WARM = [1.0, 0.8, 0.52];
// LUZ DE VERDADE dos postes (atmosphere.js, uSLP): os SL_MAX acesos mais perto da câmera, até SL_NEAR, iluminam
// chão, paredes e carros só para baixo; nesses, a poça pintada no chão some (senão a luz conta duas vezes)


const POST_FAR = 600, TOWER_FAR = 2500; // m da borda do bloco: além disso some o poste (a luz fica) / a torre e os fios
let st = null, wiresOn = true; // wiresOn: a subcamada "Rede elétrica aérea" (pode ser ligada antes de a camada existir)

function geo(gb) {
  const a = gb.arrays(), g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.p, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.n, 3));
  g.setAttribute('color', new THREE.BufferAttribute(a.c, 3));
  return g;
}

// modelos: +x = para onde aponta o braço (a rua), y = para cima, z = ao longo da rua. [corpo, vidro]
function models() {
  const concrete = hexLin('#aaa69c'), wood = hexLin('#6f6557'), steel = hexLin('#6d7276'), dark = hexLin('#2e3033'), lens = [1, 1, 1], trafo = hexLin('#7f858a'), lattice = hexLin('#9aa0a4');
  const M = {};
  const pole = (lamp, tr, net = true, vertical = false, out = 0) => { // out: avanço do afastador
    const b = new GB(), l = new GB();
    b.box(0, 4.5, 0, 0.13, 4.5, 0.13, concrete);
    if (net && vertical) {
      if (out) for (const y of [9.05, 8.05]) b.box(0.13 + out / 2, y, 0, out / 2, 0.03, 0.03, steel); // braços do afastador
      b.box(0.15 + out, 8.55, 0, 0.02, 0.55, 0.05, steel);                         // suporte vertical do lado da rua
      for (const y of [8.95, 8.55, 8.15]) b.box(0.22 + out, y - 0.05, 0, 0.07, 0.04, 0.04, dark); // isoladores empilhados
      if (out) b.box(0.13 + out / 2, 7.2, 0, out / 2, 0.025, 0.025, steel);       // braço da baixa tensão
      b.box(0.2 + out, 7.2, 0, 0.07, 0.22, 0.03, dark);                           // armação da baixa tensão
    } else if (net) {
      b.box(0, 8.78, 0, 1.0, 0.06, 0.06, wood);                                   // cruzeta da média tensão
      for (const x of [-0.75, 0, 0.75]) b.box(x, 8.9, 0, 0.04, 0.07, 0.04, dark); // isoladores
      b.box(0.2, 7.2, 0, 0.07, 0.22, 0.03, dark);                                 // armação da baixa tensão
    }
    if (tr) { b.box(-0.47, 7.05, 0, 0.3, 0.45, 0.3, trafo); b.box(-0.47, 7.6, 0, 0.1, 0.1, 0.1, dark); }
    if (lamp) {
      b.box(1.28, 7.9, 0, 1.15, 0.035, 0.035, steel);
      b.box(2.5, 7.87, 0, 0.32, 0.06, 0.16, dark);
      l.box(2.5, 7.8, 0, 0.26, 0.015, 0.12, lens);
    }
    return [geo(b), lamp ? geo(l) : null];
  };
  M[POST.POLE] = pole(true, false); M[POST.POLE_TR] = pole(true, true); M[POST.BARE] = pole(false, false);
  M[POST.POLE_V] = pole(true, false, true, true);
  [POST.POLE_A, POST.POLE_A2, POST.POLE_A3].forEach((t, i) => { M[t] = pole(true, false, true, true, OUT[i]); });
  M[POST.POLE_LAMP] = pole(true, false, false);
  M.plain = M[POST.POLE_LAMP][0]; // com a rede aérea desligada: o mesmo poste só com a luminária (sem cruzeta, isoladores e transformador)
  { // coluna de iluminação (rede enterrada): aço, braço curto
    const b = new GB(), l = new GB();
    b.box(0, 5, 0, 0.09, 5, 0.09, steel); b.box(0, 0.5, 0, 0.14, 0.5, 0.14, steel);
    b.box(0.95, 9.96, 0, 0.95, 0.04, 0.04, steel);
    b.box(1.9, 9.93, 0, 0.34, 0.06, 0.17, dark);
    l.box(1.9, 9.86, 0, 0.28, 0.015, 0.13, lens);
    M[POST.COLUMN] = [geo(b), geo(l)];
  }
  { // lanterna de topo (calçadão, praça, parque)
    const b = new GB(), l = new GB();
    b.box(0, 2.1, 0, 0.06, 2.1, 0.06, dark); b.box(0, 0.35, 0, 0.1, 0.35, 0.1, dark);
    b.box(0, 4.56, 0, 0.24, 0.035, 0.24, dark);
    l.box(0, 4.36, 0, 0.17, 0.16, 0.17, lens);
    M[POST.TOP] = [geo(b), geo(l)];
  }
  { // torre de transmissão treliçada: 4 montantes que fecham para o topo, travessas e 3 cruzetas (ao longo de x)
    const b = new GB(), B0 = 3.2, T0 = 0.55, HB = 29;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const dx = (T0 - B0) * sx, dz = (T0 - B0) * sz, L = Math.hypot(dx, HB, dz), ay = [dx / L, HB / L, dz / L];
      b.box((B0 + T0) / 2 * sx, HB / 2, (B0 + T0) / 2 * sz, 0.13, L / 2, 0.13, lattice, [1, 0, 0], ay, [0, 0, 1]);
    }
    for (const y of [5, 11, 17]) {
      const w = B0 + (T0 - B0) * (y / HB);
      for (const s of [-1, 1]) { b.box(0, y, w * s, w, 0.07, 0.07, lattice); b.box(w * s, y, 0, 0.07, 0.07, w, lattice); }
    }
    for (const [y, w] of ARMS) { b.box(0, y, 0, w, 0.1, 0.22, lattice); for (const s of [-1, 1]) b.box(w * s, y - DROP / 2, 0, 0.05, DROP / 2, 0.05, dark); }
    b.box(0, (HB + PEAK) / 2, 0, 0.1, (PEAK - HB) / 2, 0.1, lattice);
    M[POST.TOWER] = [geo(b), null];
  }
  return M;
}

function glowTex() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.14)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// halo da luminária: como o do farol, mas só para baixo — de lado, só a metade de baixo do brilho (a de cima
// some); de baixo, olhando para o vidro, o brilho inteiro e mais forte; de cima, nada (o vidro olha para o chão)
function haloMat(tex) {
  const m = new THREE.PointsMaterial({ map: tex, color: new THREE.Color(...WARM), size: 3.6, sizeAttenuation: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  const base = THREE.Material.prototype.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    base.call(m, sh, r);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vFc;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvFc = dot( normalize( ( viewMatrix * vec4( 0.0, -1.0, 0.0, 0.0 ) ).xyz ), normalize( -mvPosition.xyz ) );');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFc;')
      .replace('#include <map_particle_fragment>', `#include <map_particle_fragment>
  float fcp = max( vFc, 0.0 );
  diffuseColor.a *= mix( smoothstep( 0.44, 0.6, gl_PointCoord.y ), 1.0, fcp * fcp ) * clamp( 0.5 + 0.5 * vFc / 0.6, 0.0, 1.0 ) * ( 1.0 + fcp );`);
  };
  return m;
}

function setup(ctx) {
  const group = new THREE.Group(); ctx.scene.add(group);
  const tex = glowTex();
  return {
    group, built: new Map(), lamp: -1, models: models(),
    matBody: new THREE.MeshLambertMaterial({ vertexColors: true }),
    matLens: new THREE.MeshBasicMaterial({ color: 0x8d8f8c }),
    // a linha do WebGL tem sempre 1 pixel, que de longe é bem mais largo que um cabo de 1-2 cm: a transparência
    // faz o papel da espessura (fio fino = cobre só parte do pixel)
    matWire: new THREE.LineBasicMaterial({ color: 0x24262a, transparent: true, opacity: 0.38, depthWrite: false }),
    matPool: new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(...WARM), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }),
    matHalo: haloMat(tex),
    plane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  };
}

// escala do modelo de cada poste: coluna e torre são modeladas numa altura e esticadas para a H do poste
const scaleOf = (type, H) => (type === POST.COLUMN ? H / COLUMN_H : type === POST.TOWER ? H / TOWER_H : 1);

// fios de um vão: de (x0, y0, z0) a (x1, y1, z1), y = chão no pé de cada apoio
function span(out, W, o) {
  const x0 = W[o], y0 = W[o + 1], z0 = W[o + 2], x1 = W[o + 3], y1 = W[o + 4], z1 = W[o + 5], kind = W[o + 6], H = W[o + 7];
  const L = Math.hypot(x1 - x0, z1 - z0);
  if (!(L > 0.5)) return;
  const px = -(z1 - z0) / L, pz = (x1 - x0) / L; // afastamento lateral: perpendicular ao vão
  // condutores: [afastamento e altura na ponta 0, idem na ponta 1, flecha]; o afastamento vai no braço do poste
  // de cada ponta (fio de rua: o poste da esquina aponta para a rua dele) ou, sem braço, perpendicular ao vão
  const cond = [];
  let n = 5, a0x = px, a0z = pz, a1x = px, a1z = pz;
  if (kind === WIRE.STREET) {
    if (W[o + 8] || W[o + 9]) { a0x = W[o + 8]; a0z = W[o + 9]; }
    if (W[o + 10] || W[o + 11]) { a1x = W[o + 10]; a1z = W[o + 11]; }
    const la = LISTS[W[o + 12]], lb = LISTS[W[o + 13]];
    la.forEach((c, k) => cond.push([c[0], c[1], lb[k][0], lb[k][1], c[2]]));
  } else if (kind === WIRE.MINOR) for (const c of STREET.slice(0, 3)) cond.push([c[0], c[1] + H - 9, c[0], c[1] + H - 9, c[2]]);
  else {
    const s = H / TOWER_H, sag = kind === WIRE.HV ? 0.03 : 0;
    cond.push([0, PEAK * s, 0, PEAK * s, sag * 0.7]);
    for (const [y, w] of ARMS) for (const e of [-1, 1]) cond.push([w * s * e, (y - DROP) * s, w * s * e, (y - DROP) * s, sag]);
    n = sag ? 8 : 1;
  }
  for (const [o0, h0, o1, h1, sag] of cond) {
    const ax = x0 + a0x * o0, az = z0 + a0z * o0, bx = x1 + a1x * o1, bz = z1 + a1z * o1, f = 4 * Math.min(sag * L, Math.min(h0, h1) * 0.45); // a flecha nunca leva o fio ao chão (vão longo, sem torre mapeada)
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      out.push(ax + (bx - ax) * t0, y0 + (y1 - y0) * t0 + h0 + (h1 - h0) * t0 - f * t0 * (1 - t0), az + (bz - az) * t0,
        ax + (bx - ax) * t1, y0 + (y1 - y0) * t1 + h0 + (h1 - h0) * t1 - f * t1 * (1 - t1), az + (bz - az) * t1);
    }
  }
}

function build(c) {
  const P = c.lights, W = c.wires, x0 = c.box.x0, z0 = c.box.z0, g = new THREE.Group(), lit = [];
  const n = P ? P.length / PS : 0, by = new Map();
  let yMid = 0;
  for (let i = 0; i < n; i++) {
    const t = P[i * PS + 5]; let l = by.get(t); if (!l) by.set(t, (l = [])); l.push(i);
    yMid += P[i * PS + 1] / n;
  }
  if (!n && W) yMid = W[1];
  for (const [type, ids] of by) {
    const m = st.models[type];
    if (!m) continue;
    const body = new THREE.InstancedMesh(m[0], st.matBody, ids.length), M = body.instanceMatrix.array;
    ids.forEach((i, k) => {
      const o = i * PS, ax = P[o + 3], az = P[o + 4], s = scaleOf(type, P[o + 6]), q = k * 16;
      M[q] = ax * s; M[q + 1] = 0; M[q + 2] = az * s; M[q + 3] = 0;
      M[q + 4] = 0; M[q + 5] = s; M[q + 6] = 0; M[q + 7] = 0;
      M[q + 8] = -az * s; M[q + 9] = 0; M[q + 10] = ax * s; M[q + 11] = 0;
      M[q + 12] = x0 + P[o]; M[q + 13] = P[o + 1] - 0.15; M[q + 14] = z0 + P[o + 2]; M[q + 15] = 1; // o pé entra um pouco no chão (ladeira)
      if (HEAD[type]) lit.push(i);
    });
    body.castShadow = body.receiveShadow = true;
    body.userData.tower = type === POST.TOWER || type === POST.BARE; // apoio só de rede: some com ela
    if (type === POST.POLE || type === POST.POLE_TR || type >= POST.POLE_V && type !== POST.POLE_LAMP) body.userData.net = m[0];
    tag(body, type === POST.TOWER || type === POST.BARE ? 'light:tower' : 'light:post');
    g.add(body);
    if (m[1]) { const lens = new THREE.InstancedMesh(m[1], st.matLens, ids.length); lens.instanceMatrix = body.instanceMatrix; tag(lens, 'light:lens'); g.add(lens); }
  }
  let pool = null, halo = null;
  if (lit.length) {
    // poça de luz: um disco deitado no chão (na inclinação dele) embaixo do vidro; halo: um ponto no vidro
    pool = new THREE.InstancedMesh(st.plane, st.matPool, lit.length);
    const M = pool.instanceMatrix.array, hp = new Float32Array(lit.length * 3);
    lit.forEach((i, k) => {
      const o = i * PS, type = P[o + 5], s = scaleOf(type, P[o + 6]), hd = HEAD[type], ax = P[o + 3], az = P[o + 4];
      const x = x0 + P[o] + ax * hd[0] * s, z = z0 + P[o + 2] + az * hd[0] * s, hh = hd[1] * s, d = 2 * POOL * hh;
      const nx = P[o + 7], nz = P[o + 8], ny = Math.sqrt(Math.max(0.01, 1 - nx * nx - nz * nz));
      // base no plano do chão: u = (1, ·, 0) e v = n x u, as duas sem componente fora do plano
      let ux = 1, uy = -nx / ny, uz = 0; const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul;
      const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux, q = k * 16;
      const y = P[o + 1] - (ax * hd[0] * s * nx + az * hd[0] * s * nz) / ny + 0.1; // o chão segue a ladeira até embaixo do vidro
      M[q] = ux * d; M[q + 1] = uy * d; M[q + 2] = uz * d; M[q + 3] = 0;
      M[q + 4] = nx; M[q + 5] = ny; M[q + 6] = nz; M[q + 7] = 0;
      M[q + 8] = -vx * d; M[q + 9] = -vy * d; M[q + 10] = -vz * d; M[q + 11] = 0;
      M[q + 12] = x; M[q + 13] = y; M[q + 14] = z; M[q + 15] = 1;
      hp[k * 3] = x; hp[k * 3 + 1] = P[o + 1] + hh - 0.1; hp[k * 3 + 2] = z;
    });
    pool.userData.m0 = M.slice(); pool.userData.hp = hp; pool.userData.off = new Set();
    pool.renderOrder = 3;
    const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.BufferAttribute(hp, 3));
    halo = new THREE.Points(hg, st.matHalo); halo.renderOrder = 4;
    tag(pool, 'light:pool'); tag(halo, 'light:halo');
    g.add(pool, halo);
  }
  let wires = null;
  if (W) {
    const out = [];
    for (let o = 0; o < W.length; o += WS) span(out, W, o);
    if (out.length) {
      for (let i = 0; i < out.length; i += 3) { out[i] += x0; out[i + 2] += z0; }
      const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
      wires = new THREE.LineSegments(wg, st.matWire);
      wires.frustumCulled = false; // um vão de transmissão passa longe da borda do bloco; o bloco já some inteiro quando sai da vista
      tag(wires, 'light:wires');
      g.add(wires);
    }
  }
  // o bloco inteiro some de uma vez quando sai da vista (a folga cobre torre e fio que passam da borda)
  const sphere = new THREE.Sphere(new THREE.Vector3(x0 + c.box.S / 2, yMid, z0 + c.box.S / 2), c.box.S * 1.6);
  // malha instanciada: a esfera vai na própria malha (o recorte do three olha ela); a geometria do modelo é de
  // todos os blocos e não pode levar a esfera de um só. Halo e fios têm geometria própria.
  for (const m of g.children) { if (m.isInstancedMesh) m.boundingSphere = sphere; else if (m.geometry) m.geometry.boundingSphere = sphere; m.matrixAutoUpdate = false; }
  g.userData.chunk = c.key;
  st.group.add(g);
  return { lights: P, wiresSrc: W, g, pool, halo, wires, y: yMid, own: [halo?.geometry, wires?.geometry].filter(Boolean) };
}

// os postes acesos mais perto da câmera viram luz do shader; a poça deles some (instância com escala 0)
const SL_D = new Float32Array(SL_MAX), SL_B = new Array(SL_MAX), SL_K = new Int32Array(SL_MAX);
function nearLights(cam, lamp, world) {
  let n = 0;
  if (lamp > 0) for (const [c, b] of st.built) {
    if (!b.pool || !world.visible.has(c)) continue;
    const hp = b.pool.userData.hp;
    for (let k = 0; k < hp.length / 3; k++) {
      const dx = hp[k * 3] - cam.x, dy = hp[k * 3 + 1] - cam.y, dz = hp[k * 3 + 2] - cam.z, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > SLP.near * SLP.near || (n === SL_MAX && d2 >= SL_D[n - 1])) continue;
      let j = n < SL_MAX ? n++ : SL_MAX - 1;
      while (j > 0 && SL_D[j - 1] > d2) { SL_D[j] = SL_D[j - 1]; SL_B[j] = SL_B[j - 1]; SL_K[j] = SL_K[j - 1]; j--; }
      SL_D[j] = d2; SL_B[j] = b; SL_K[j] = k;
    }
  }
  const SP = atmo.uSLP.value, want = new Map();
  for (let i = 0; i < n; i++) {
    const hp = SL_B[i].pool.userData.hp, k = SL_K[i];
    SP[i * 3] = hp[k * 3]; SP[i * 3 + 1] = hp[k * 3 + 1] - 0.05; SP[i * 3 + 2] = hp[k * 3 + 2];
    let s = want.get(SL_B[i]); if (!s) want.set(SL_B[i], (s = new Set())); s.add(k);
    SL_B[i] = null;
  }
  atmo.uSLN.value = n;
  atmo.uSLC.value.set(WARM[0], WARM[1], WARM[2]).multiplyScalar(SLP.I * lamp);
  for (const b of st.built.values()) {
    if (!b.pool) continue;
    const u = b.pool.userData, off = u.off, w = want.get(b), M = b.pool.instanceMatrix.array;
    let ch = false;
    for (const k of off) if (!w || !w.has(k)) { for (let i = 0; i < 16; i++) M[k * 16 + i] = u.m0[k * 16 + i]; off.delete(k); ch = true; }
    if (w) for (const k of w) if (!off.has(k)) { for (let i = 0; i < 16; i++) M[k * 16 + i] = 0; off.add(k); ch = true; }
    if (ch) b.pool.instanceMatrix.needsUpdate = true;
  }
}

function drop(b) {
  st.group.remove(b.g);
  for (const m of b.g.children) if (m.isInstancedMesh) m.dispose(); // só os atributos por instância: os modelos são de todos
  for (const g of b.own) g.dispose();
}

export const lightingLayer = {
  id: 'lighting', group: 'Sinalização e iluminação', name: 'Iluminação pública', default: true,
  desc: 'postes de luz nas ruas, acesos à noite: as luminárias mapeadas (Overture/OpenStreetMap) e, onde o mapa não tem, uma a cada ~35 m pela norma de iluminação viária. Onde a rede é aérea (Brasil, Japão, parte dos EUA…) o poste leva os fios; onde é enterrada (Europa), só a luminária',
  enable(ctx) { st ??= setup(ctx); st.group.visible = true; ctx.world.setOption('lighting', true); },
  disable(ctx) {
    ctx.world.setOption('lighting', false);
    if (!st) return;
    for (const b of st.built.values()) drop(b);
    st.built.clear(); st.group.visible = false; atmo.uSLN.value = 0;
  },
  update(ctx) {
    if (!st) { atmo.uSLN.value = 0; return; }
    const world = ctx.world, sunY = ctx.sunDir ? ctx.sunDir.y : 1;
    for (const [c, b] of st.built) {
      if (world.chunks.get(c.key) === c && c.lights === b.lights && c.wires === b.wiresSrc) continue;
      drop(b); st.built.delete(c); // bloco descartado ou refeito
    }
    for (const c of world.visible) if ((c.lights || c.wires) && !st.built.has(c)) st.built.set(c, build(c));
    // acende no crepúsculo, junto com as janelas
    const t = Math.min(1, Math.max(0, (0.02 - sunY) / 0.12)), lamp = t * t * (3 - 2 * t);
    if (lamp !== st.lamp) {
      st.lamp = lamp;
      st.matLens.color.setRGB(0.27 + (1.0 - 0.27) * lamp, 0.28 + (0.93 - 0.28) * lamp, 0.27 + (0.74 - 0.27) * lamp);
      st.matPool.opacity = 0.5 * lamp; st.matHalo.opacity = lamp;
    }
    const lampOn = lamp > 0.01, cam = ctx.camera.position;
    nearLights(cam, lampOn ? lamp : 0, world);
    for (const [c, b] of st.built) {
      b.g.visible = world.visible.has(c);
      if (!b.g.visible) continue;
      // longe (> POST_FAR da borda do bloco) o poste tem menos de um pixel de largura: some o poste, os fios e a
      // sombra dele; a poça de luz e o brilho da lâmpada ficam (de noite a cidade inteira acesa)
      const bx = c.box, dx = Math.max(bx.x0 - cam.x, 0, cam.x - (bx.x0 + bx.S)), dz = Math.max(bx.z0 - cam.z, 0, cam.z - (bx.z0 + bx.S));
      const dist = Math.hypot(dx, dz, Math.max(0, cam.y - b.y)), near = dist < POST_FAR, far = dist < TOWER_FAR;
      // só mexe nas malhas do bloco quando algo mudou (lâmpada acendeu/apagou, rede ligada/desligada, perto/longe)
      if (b.lampOn === lampOn && b.wiresOn === wiresOn && b.near === near && b.far === far) continue;
      b.lampOn = lampOn; b.wiresOn = wiresOn; b.near = near; b.far = far;
      if (b.pool) b.pool.visible = b.halo.visible = lampOn;
      if (b.wires) b.wires.visible = wiresOn && far; // os fios de transmissão aparecem de longe, junto com as torres
      for (const m of b.g.children) {
        if (m === b.pool || m === b.halo || m === b.wires) continue;
        m.visible = m.userData.tower ? wiresOn && far : near;
        if (m.userData.net) m.geometry = wiresOn ? m.userData.net : st.models.plain;
      }
    }
  },
};

export const powerLayer = {
  id: 'lighting-wires', group: 'Sinalização e iluminação', parent: 'lighting', name: 'Rede elétrica aérea', default: true,
  desc: 'os fios entre os postes (onde a distribuição é aérea) e as linhas de transmissão com as torres, que vêm do mapa (Overture/OpenStreetMap)',
  enable() { wiresOn = true; },
  disable() { wiresOn = false; },
};
