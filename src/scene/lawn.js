// Gramados: onde o OSM marca parque/praça/jardim/gramado/mata e onde a foto de satélite
// mostra grama aberta (verde claro e liso), fora de ruas, calçadas e prédios.
// - Malha em grade de 2 m logo acima do terreno, com textura de grama tingida pela cor
//   da foto (gramado seco fica amarelado, sob as árvores fica mais escuro) e borda esfumada.
// - Tufos de grama 3D (cartões cruzados) só em volta da câmera, quando ela está perto do chão.

import * as THREE from 'three';
import { satSample } from './satellite.js';
import { lawnTexture, grassBladeTexture, windMaterial } from './vegetation.js';

const CELL = 2;        // m
const LIFT = 0.1;      // m acima do terreno, fora da área com chão montado
const TEX_SIZE = 3.5;  // m cobertos por uma repetição da textura
const TUFT_R = 45;     // m: raio dos tufos em volta da câmera
const TUFTS_PER_CELL = 6;
const MAX_TUFTS = 30000;
const REF = [78, 105, 47]; // cor média (sRGB) da textura de grama

/** 1 = grama (parque, praça, jardim, gramado), 2 = mata/arbustos, 0 = não é área verde. */
function greenKind(t) {
  if (!t) return 0;
  if (t.natural === 'wood' || t.natural === 'scrub' || t.landuse === 'forest') return 2;
  if (t.leisure === 'pitch') return !t.surface || /grass|turf/.test(t.surface) ? 1 : 0;
  if (t.leisure || t.landuse || t.natural) return 1;
  return 0;
}

const hash = (a, b, c) => {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/**
 * @param world  mundo de buildWorld (+ world.buildings)
 * @param green  resposta Overpass de fetchGreen (ou null)
 * @param radius raio da área montada (m)
 */
export function buildLawn(world, green, radius) {
  const t0 = performance.now();
  const N = Math.floor((2 * radius) / CELL);
  const X0 = -radius;
  const cx = (i) => X0 + (i + 0.5) * CELL;

  // ---- 1. polígonos do OSM rasterizados (varredura por linhas, par/ímpar)
  const osm = new Uint8Array(N * N);
  for (const el of green?.elements ?? []) {
    const kind = greenKind(el.tags);
    if (!kind) continue;
    const lines = el.type === 'way' ? [el.geometry] : (el.members ?? []).map((m) => m.geometry);
    const edges = [];
    let y0 = Infinity, y1 = -Infinity;
    for (const geom of lines) {
      if (!geom || geom.length < 2) continue;
      const pts = geom.filter(Boolean).map((g) => world.toLocal(g.lon, g.lat));
      if (el.type === 'way') pts.push(pts[0]); // fecha o anel
      for (let k = 1; k < pts.length; k++) {
        edges.push(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]);
        y0 = Math.min(y0, pts[k][1]); y1 = Math.max(y1, pts[k][1]);
      }
    }
    if (!edges.length) continue;
    const j0 = Math.max(0, Math.floor((y0 - X0) / CELL)), j1 = Math.min(N - 1, Math.ceil((y1 - X0) / CELL));
    const xs = [];
    for (let j = j0; j <= j1; j++) {
      const y = cx(j);
      xs.length = 0;
      for (let e = 0; e < edges.length; e += 4) {
        const ay = edges[e + 1], by = edges[e + 3];
        if ((ay <= y) === (by <= y)) continue;
        const ax = edges[e], bx = edges[e + 2];
        xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - X0) / CELL - 0.5)), i1 = Math.min(N - 1, Math.floor((xs[k + 1] - X0) / CELL - 0.5));
        for (let i = i0; i <= i1; i++) osm[j * N + i] = Math.max(osm[j * N + i], kind);
      }
    }
  }

  // ---- 2. classificação de cada célula
  const mask = new Uint8Array(N * N);
  const blocked = (x, y) => {
    if (world.ground?.waterAt?.(x, y)) return true;
    if (world.buildings?.hit(x, y, 0.3)) return true;
    const c = world.ground?.classAt(x, y) ?? -1;
    if (c >= 0) return c > 0; // pista ou calçada
    const t = world.terrainAt(x, y) ?? 0;
    return !!world.surface.atGround(x, y, t);
  };
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const c = j * N + i, x = cx(i), y = cx(j);
      if (x * x + y * y > radius * radius) continue;
      const s = satSample(world, x, y);
      let g;
      if (!s) g = osm[c] > 0;
      else {
        const exg = 2 * s.g - s.r - s.b;
        g = osm[c]
          // dentro do parque: tudo menos piso (cinza claro). A sombra das copas na foto é escura e
          // azulada, mas embaixo dela também é gramado.
          ? !(exg < 6 && s.l > 95 && s.std < 22)
          : exg > 16 && s.g > s.r && s.l > 62 && s.l < 200 && s.std < 16; // gramado aberto
      }
      if (g && !blocked(x, y)) mask[c] = 1;
    }
  }
  // limpeza: tira pontinhos soltos e tapa buraquinhos
  const clean = new Uint8Array(mask);
  for (let j = 1; j < N - 1; j++) {
    for (let i = 1; i < N - 1; i++) {
      let n = 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) n += mask[(j + b) * N + i + a];
      const c = j * N + i;
      if (mask[c] && n < 4) clean[c] = 0;
      else if (!mask[c] && n >= 7 && !blocked(cx(i), cx(j))) clean[c] = 1;
    }
  }
  mask.set(clean);

  // ---- 3. malha
  const NV = N + 1;
  const vid = new Int32Array(NV * NV).fill(-1);
  const vz = new Float32Array(NV * NV);
  const vtint = new Float32Array(NV * NV * 3);
  const pos = [], col = [], uv = [], idx = [];
  const alphaAt = (vi, vj) => {
    let s = 0;
    for (const [a, b] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const i = vi + a, j = vj + b;
      if (i >= 0 && j >= 0 && i < N && j < N) s += mask[j * N + i];
    }
    return s / 4;
  };
  const toLin = (v) => Math.pow(v, 2.2);
  const vertex = (vi, vj) => {
    const k = vj * NV + vi;
    if (vid[k] >= 0) return vid[k];
    const x = X0 + vi * CELL, y = X0 + vj * CELL;
    const t = world.terrainAt(x, y) ?? 0;
    // em cima do chão das quadras (streets.js); fora da área montada, logo acima do terreno
    let z = world.ground?.zAt(x, y);
    if (z != null) z += 0.03;
    else {
      z = t + LIFT;
      const q = world.surface.atGround(x, y, t);
      if (q) z = Math.min(z, q.z - 0.06);
    }
    const s = satSample(world, x, y);
    let tint = [1, 1, 1];
    if (s) {
      tint = [s.r / REF[0], s.g / REF[1], s.b / REF[2]].map((v) => {
        const lin = toLin(Math.max(0.75, Math.min(1.5, v)));
        return (1 + (lin - 1) * 0.45) * 1.1;
      });
    }
    const a = alphaAt(vi, vj);
    vz[k] = z;
    vtint.set(tint, k * 3);
    pos.push(x, y, z);
    col.push(tint[0], tint[1], tint[2], a < 1 ? a * a * (3 - 2 * a) : 1);
    uv.push(x / TEX_SIZE, y / TEX_SIZE);
    vid[k] = pos.length / 3 - 1;
    return vid[k];
  };
  let cells = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      // a célula entra se ela ou uma vizinha é grama (a vizinha dá a borda esfumada)
      let any = 0;
      for (let b = -1; b <= 1 && !any; b++) for (let a = -1; a <= 1; a++) {
        const ii = i + a, jj = j + b;
        if (ii >= 0 && jj >= 0 && ii < N && jj < N && mask[jj * N + ii]) { any = 1; break; }
      }
      if (!any) continue;
      const v00 = vertex(i, j), v10 = vertex(i + 1, j), v01 = vertex(i, j + 1), v11 = vertex(i + 1, j + 1);
      idx.push(v00, v10, v11, v00, v11, v01);
      cells += mask[j * N + i];
    }
  }

  const group = new THREE.Group();
  group.name = 'lawn';
  let lawnMesh = null;
  if (idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      map: lawnTexture(), vertexColors: true, transparent: true, depthWrite: false, roughness: 0.95, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    lawnMesh = new THREE.Mesh(geo, mat);
    lawnMesh.frustumCulled = false;
    lawnMesh.renderOrder = 1;
    group.add(lawnMesh);
  }

  // ---- 4. tufos em volta da câmera
  const tuftGeo = (() => {
    const W = 0.55, H = 0.36, P = [], U = [], I = [];
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI, dx = (Math.cos(a) * W) / 2, dy = (Math.sin(a) * W) / 2, b = P.length / 3;
      P.push(-dx, -dy, 0, dx, dy, 0, dx, dy, H, -dx, -dy, H);
      U.push(0, 0, 1, 0, 1, 1, 0, 1);
      I.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(P.length).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0)), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    g.setIndex(I);
    return g;
  })();
  const tuftMat = windMaterial(new THREE.MeshStandardMaterial({
    map: grassBladeTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9, metalness: 0,
  }), { mode: 'grass', soft: true });
  const tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, MAX_TUFTS);
  tufts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  tufts.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TUFTS * 3), 3);
  tufts.count = 0;
  tufts.frustumCulled = false;
  tufts.userData.noShadow = true;
  group.add(tufts);

  const m4 = new THREE.Matrix4(), qt = new THREE.Quaternion(), zAxis = new THREE.Vector3(0, 0, 1);
  const p3 = new THREE.Vector3(), s3 = new THREE.Vector3();
  let tx = Infinity, ty = Infinity;
  const scatter = (ex, ey) => {
    tx = ex; ty = ey;
    let n = 0;
    const r = Math.ceil(TUFT_R / CELL);
    const ci = Math.floor((ex - X0) / CELL), cj = Math.floor((ey - X0) / CELL);
    const arr = tufts.instanceColor.array;
    for (let j = Math.max(1, cj - r); j <= Math.min(N - 2, cj + r) && n < MAX_TUFTS; j++) {
      for (let i = Math.max(1, ci - r); i <= Math.min(N - 2, ci + r) && n < MAX_TUFTS; i++) {
        if (!mask[j * N + i]) continue;
        const k00 = j * NV + i;
        for (let k = 0; k < TUFTS_PER_CELL && n < MAX_TUFTS; k++) {
          const fx = hash(i, j, k * 3), fy = hash(i, j, k * 3 + 1), fr = hash(i, j, k * 3 + 2);
          const x = X0 + (i + fx) * CELL, y = X0 + (j + fy) * CELL;
          const d = Math.hypot(x - ex, y - ey);
          if (d > TUFT_R) continue;
          const fade = Math.min(1, (TUFT_R - d) / (TUFT_R * 0.3));
          // altura: interpolação dos 4 cantos da célula
          const z = (vz[k00] * (1 - fx) + vz[k00 + 1] * fx) * (1 - fy) + (vz[k00 + NV] * (1 - fx) + vz[k00 + NV + 1] * fx) * fy;
          const sc = (0.7 + fr * 0.6) * fade;
          qt.setFromAxisAngle(zAxis, fr * 40);
          m4.compose(p3.set(x, y, z - 0.03), qt, s3.set(sc, sc, sc * (0.8 + fy * 0.5)));
          tufts.setMatrixAt(n, m4);
          const b = 0.85 + fx * 0.3;
          arr[n * 3] = vtint[k00 * 3] * b; arr[n * 3 + 1] = vtint[k00 * 3 + 1] * b; arr[n * 3 + 2] = vtint[k00 * 3 + 2] * b;
          n++;
        }
      }
    }
    tufts.count = n;
    tufts.instanceMatrix.needsUpdate = true;
    tufts.instanceColor.needsUpdate = true;
  };

  return {
    group,
    stats: { lawnCells: cells, ms: Math.round(performance.now() - t0) },
    /** Arbustos: alguns pontos dentro de parques, praças e matas (sem cair em caminhos). */
    shrubSpots(rnd) {
      const out = [];
      for (let j = 1; j < N - 1; j++) {
        for (let i = 1; i < N - 1; i++) {
          const c = j * N + i;
          if (!mask[c] || !osm[c]) continue;
          if (!(mask[c - 1] && mask[c + 1] && mask[c - N] && mask[c + N])) continue;
          if (rnd() < (osm[c] === 2 ? 0.07 : 0.022)) out.push({ x: cx(i) + (rnd() - 0.5) * CELL, y: cx(j) + (rnd() - 0.5) * CELL });
        }
      }
      return out;
    },
    /** Reposiciona os tufos em volta do olho da câmera (eye: Vector3 local) se ela estiver baixa. */
    update(eye) {
      if (!eye) return;
      const ground = world.terrainAt(eye.x, eye.y) ?? 0;
      if (eye.z - ground > 80) { tufts.count = 0; tx = Infinity; return; }
      if (Math.hypot(eye.x - tx, eye.y - ty) > 5) scatter(eye.x, eye.y);
    },
    dispose() {
      lawnMesh?.geometry.dispose();
      lawnMesh?.material.map.dispose();
      lawnMesh?.material.dispose();
      tuftGeo.dispose();
      tuftMat.map.dispose();
      tuftMat.dispose();
      tufts.dispose();
    },
  };
}
