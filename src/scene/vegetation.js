// Vegetação: árvores de várias espécies e arbustos.
// - Copa feita de "cartões" com textura de folhas desenhada em canvas (com transparência),
//   em volta de um miolo escuro; normais "esféricas" (luz suave, copa arredondada) e
//   sombreamento de oclusão nas cores dos vértices (mais escuro embaixo e por dentro).
// - Tronco e galhos com textura de casca (Poly Haven).
// - Vento no shader (a árvore balança inteira e as folhas tremulam).
// - Nível de detalhe: perto do foco, modelo detalhado e com sombra; longe, simplificado.
//
// Eixos locais dos modelos: x = direita, y = frente, z = cima, origem no chão.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { seeded } from './world.js';
import { texture } from './textures.js';

const V = THREE.Vector3;
const TAU = Math.PI * 2;

/** Relógio do vento (uniform compartilhado por todos os materiais de vegetação). */
export const windTime = { value: 0 };

// ------------------------------------------------------------------ texturas em canvas
function canvasTexture(w, h, draw, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function leafShape(g, x, y, len, wid, ang, fill, vein) {
  g.save();
  g.translate(x, y);
  g.rotate(ang);
  g.beginPath();
  g.moveTo(0, -len / 2);
  g.quadraticCurveTo(wid, -len * 0.1, 0, len / 2);
  g.quadraticCurveTo(-wid, -len * 0.1, 0, -len / 2);
  g.fillStyle = fill;
  g.fill();
  if (vein) {
    g.strokeStyle = vein;
    g.lineWidth = 0.8;
    g.beginPath(); g.moveTo(0, -len / 2); g.lineTo(0, len / 2 - 1); g.stroke();
  }
  g.restore();
}

// tufo de folhas: disco irregular, denso no meio, folhas soltas na borda
function drawCluster(g, S, rnd, { n, len, hue, sat, light, petals = 0 }) {
  const c = S / 2;
  const lobes = [rnd(), rnd(), rnd(), rnd()].map((v) => v * TAU);
  const edge = (a) => 0.78 + 0.1 * Math.sin(a * 3 + lobes[0]) + 0.08 * Math.sin(a * 5 + lobes[1]) + 0.05 * Math.sin(a * 7 + lobes[2]);
  // galhinhos
  g.strokeStyle = 'rgba(70,52,36,0.9)';
  for (let k = 0; k < 7; k++) {
    const a = rnd() * TAU, r = c * 0.75 * edge(a);
    g.lineWidth = 1.5 + rnd() * 1.5;
    g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r); g.stroke();
  }
  for (let k = 0; k < n; k++) {
    const a = rnd() * TAU;
    const rr = Math.pow(rnd(), 0.65) * edge(a);
    if (rr > 0.97) continue;
    const x = c + Math.cos(a) * rr * c, y = c + Math.sin(a) * rr * c;
    // luz vinda de cima/esquerda e borda mais clara (folhas mais expostas)
    const lit = (-(x - c) - (y - c)) / S * 10 + rr * 6;
    const isPetal = rnd() < petals;
    const L = isPetal ? 82 + rnd() * 16 : light[0] + rnd() * (light[1] - light[0]) + lit;
    const H = isPetal ? 0 : hue[0] + rnd() * (hue[1] - hue[0]);
    const Sat = isPetal ? 0 : sat[0] + rnd() * (sat[1] - sat[0]);
    const l = (isPetal ? len * 0.55 : len) * (0.7 + rnd() * 0.6);
    leafShape(g, x, y, l, l * (isPetal ? 0.5 : 0.32), rnd() * TAU,
      `hsl(${H},${Sat}%,${Math.max(6, Math.min(97, L))}%)`, isPetal ? null : `hsla(${H},${Sat}%,${L + 12}%,0.6)`);
  }
}

let TEX = null;
function textures() {
  if (TEX) return TEX;
  const rnd = seeded(777);
  TEX = {
    leaf: canvasTexture(256, 256, (g, S) => drawCluster(g, S, rnd, { n: 420, len: 24, hue: [78, 112], sat: [38, 62], light: [16, 40] })),
    blossom: canvasTexture(256, 256, (g, S) => drawCluster(g, S, rnd, { n: 520, len: 22, hue: [80, 100], sat: [20, 40], light: [40, 60], petals: 0.85 })),
    needle: canvasTexture(256, 256, (g, S) => {
      // ramos de agulhas (pinheiros, ciprestes)
      const c = S / 2;
      for (let k = 0; k < 26; k++) {
        const a = rnd() * TAU, r = c * (0.55 + rnd() * 0.4);
        const x0 = c + Math.cos(a) * r * 0.15, y0 = c + Math.sin(a) * r * 0.15;
        const x1 = c + Math.cos(a) * r, y1 = c + Math.sin(a) * r;
        g.strokeStyle = 'rgba(60,46,34,0.9)'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        for (let t = 0; t < 1; t += 0.035) {
          const px = x0 + (x1 - x0) * t, py = y0 + (y1 - y0) * t;
          for (const sgn of [-1, 1]) {
            const b = a + sgn * (0.7 + rnd() * 0.4), l = 7 + rnd() * 8;
            g.strokeStyle = `hsl(${100 + rnd() * 22},${28 + rnd() * 18}%,${16 + rnd() * 20}%)`;
            g.lineWidth = 1.6;
            g.beginPath(); g.moveTo(px, py); g.lineTo(px + Math.cos(b) * l, py + Math.sin(b) * l); g.stroke();
          }
        }
      }
    }),
    frond: canvasTexture(256, 128, (g, W, H) => {
      // folha de palmeira: nervura central (u = 0 base, u = 1 ponta) e folíolos para os dois lados
      const m = H / 2;
      g.strokeStyle = '#8a7a4a'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(0, m); g.lineTo(W, m); g.stroke();
      for (let x = 6; x < W - 2; x += 3.2) {
        const t = x / W, L = (m - 4) * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.15)), 0.5) * (0.85 + rnd() * 0.15);
        for (const sgn of [-1, 1]) {
          const ang = 0.55 + rnd() * 0.15;
          g.strokeStyle = `hsl(${82 + rnd() * 20},${40 + rnd() * 15}%,${22 + rnd() * 16 + t * 6}%)`;
          g.lineWidth = 2.6;
          g.beginPath(); g.moveTo(x, m);
          g.quadraticCurveTo(x + L * 0.35 * Math.cos(ang), m + sgn * L * 0.6, x + L * Math.cos(ang) * 0.9, m + sgn * L);
          g.stroke();
        }
      }
    }),
  };
  for (const t of Object.values(TEX)) t.generateMipmaps = true;
  return TEX;
}

/** Folhas de grama para os tufos (base embaixo). */
export function grassBladeTexture() {
  const rnd = seeded(4242);
  return canvasTexture(128, 128, (g, S) => {
    for (let k = 0; k < 46; k++) {
      const x0 = S / 2 + (rnd() - 0.5) * S * 0.5, h = S * (0.45 + rnd() * 0.5);
      const lean = (rnd() - 0.5) * S * 0.5, w = 2.4 + rnd() * 2.2;
      const grd = g.createLinearGradient(0, S, 0, S - h);
      const hue = 78 + rnd() * 30, sat = 40 + rnd() * 20, l = 22 + rnd() * 14;
      grd.addColorStop(0, `hsl(${hue},${sat}%,${l * 0.6}%)`);
      grd.addColorStop(1, `hsl(${hue - 8},${sat}%,${l + 16}%)`);
      g.fillStyle = grd;
      g.beginPath();
      g.moveTo(x0 - w, S);
      g.quadraticCurveTo(x0 + lean * 0.3, S - h * 0.6, x0 + lean, S - h);
      g.quadraticCurveTo(x0 + lean * 0.3 + w * 0.6, S - h * 0.6, x0 + w, S);
      g.fill();
    }
  });
}

/** Grama vista de perto (textura de chão que repete, sem emendas). */
export function lawnTexture() {
  const rnd = seeded(99);
  const t = canvasTexture(512, 512, (g, S) => {
    g.fillStyle = 'hsl(88,38%,30%)';
    g.fillRect(0, 0, S, S);
    const wrap = (fn) => { for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) fn(dx, dy); };
    // manchas grandes
    for (let k = 0; k < 40; k++) {
      const x = rnd() * S, y = rnd() * S, r = 30 + rnd() * 90;
      const col = rnd() < 0.5 ? `hsla(${70 + rnd() * 15},45%,${30 + rnd() * 12}%,0.25)` : `hsla(${95 + rnd() * 15},40%,${20 + rnd() * 8}%,0.25)`;
      wrap((dx, dy) => {
        const grd = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
        grd.addColorStop(0, col); grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd; g.fillRect(x + dx - r, y + dy - r, 2 * r, 2 * r);
      });
    }
    // folhinhas
    for (let k = 0; k < 26000; k++) {
      const x = rnd() * S, y = rnd() * S, a = -Math.PI / 2 + (rnd() - 0.5) * 1.6, l = 3 + rnd() * 6;
      g.strokeStyle = `hsl(${72 + rnd() * 38},${32 + rnd() * 28}%,${18 + rnd() * 28}%)`;
      g.lineWidth = 0.9 + rnd() * 0.8;
      wrap((dx, dy) => {
        if (x + dx < -10 || x + dx > S + 10 || y + dy < -10 || y + dy > S + 10) return;
        g.beginPath(); g.moveTo(x + dx, y + dy); g.lineTo(x + dx + Math.cos(a) * l, y + dy + Math.sin(a) * l); g.stroke();
      });
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

// ------------------------------------------------------------------ materiais (com vento)
/**
 * Injeta o vento no vertex shader. mode: 'tree' (balança pela altura), 'leaf' (+ tremular),
 * 'grass' (tufos baixos). soft: normais não invertem no verso (cartões de folha iluminados
 * igual dos dois lados). noTint: ignora a cor por instância (tronco não fica rosa no ipê).
 */
export function windMaterial(mat, { mode = 'tree', soft = false, noTint = false } = {}) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = windTime;
    const flutter = mode === 'leaf'
      ? 'sway += vec2(sin(uTime * 4.7 + transformed.x * 2.3 + ph * 3.0), cos(uTime * 4.1 + transformed.y * 2.1 + ph * 2.0)) * 0.035 * min(hh, 1.0);'
      : '';
    const swayExpr = mode === 'grass'
      ? 'vec2 sway = vec2(0.8, 0.6) * (sin(uTime * 1.7 + ph * 9.0) * 0.5 + 0.6) * transformed.z * 0.22;'
      : 'vec2 sway = vec2(0.8, 0.6) * gust * hh * hh * 0.0024;';
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <project_vertex>', `
      vec4 mvPosition = vec4( transformed, 1.0 );
      vec2 wp = vec2(0.0);
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
        wp = instanceMatrix[3].xy;
      #endif
      float ph = dot(wp, vec2(0.071, 0.053));
      float hh = max(transformed.z - 1.2, 0.0);
      float gust = sin(uTime * 0.8 + ph) * 0.6 + sin(uTime * 1.9 + ph * 1.7) * 0.3 + 0.35;
      ${swayExpr}
      ${flutter}
      mvPosition.xy += sway;
      mvPosition = modelViewMatrix * mvPosition;
      gl_Position = projectionMatrix * mvPosition;`);
    if (noTint) {
      sh.vertexShader = sh.vertexShader.replace('#include <color_vertex>',
        THREE.ShaderChunk.color_vertex.replace('vColor.rgb *= instanceColor.rgb;', ''));
    }
    if (soft) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
        THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
    }
  };
  mat.customProgramCacheKey = () => `veg-${mode}-${soft}-${noTint}`;
  return mat;
}

let MATS = null;
function materials() {
  if (MATS) return MATS;
  const tx = textures();
  const bark = texture('bark');
  // Standard (e não Lambert): recebe a luz do céu (environment), então a parte na sombra
  // fica verde-escura e não preta
  const leafMat = (map) => windMaterial(new THREE.MeshStandardMaterial({
    map, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.85, metalness: 0,
  }), { mode: 'leaf', soft: true });
  MATS = {
    wood: windMaterial(new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, vertexColors: true, roughness: 0.95 }), { noTint: true }),
    leaf: leafMat(tx.leaf),
    blossom: leafMat(tx.blossom),
    needle: leafMat(tx.needle),
    frond: leafMat(tx.frond),
  };
  return MATS;
}

// ------------------------------------------------------------------ construção de malhas
class Builder {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; this.col = []; this.idx = []; }
  get count() { return this.pos.length / 3; }
  vert(p, n, u, v, c) {
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.col.push(c[0], c[1], c[2]);
    return this.count - 1;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    return g;
  }
}

/** Tubo ao longo de pontos (tronco, galhos). UV em metros (casca repete na escala certa). */
function tube(B, pts, radii, seg, tint) {
  const base = B.count;
  let along = 0;
  const n1 = new V(), n2 = new V(), d = new V(), p = new V();
  for (let i = 0; i < pts.length; i++) {
    const t = (i < pts.length - 1 ? pts[i + 1].clone().sub(pts[i]) : pts[i].clone().sub(pts[i - 1])).normalize();
    n1.crossVectors(t, Math.abs(t.z) < 0.95 ? new V(0, 0, 1) : new V(1, 0, 0)).normalize();
    n2.crossVectors(t, n1);
    if (i > 0) along += pts[i].distanceTo(pts[i - 1]);
    const r = radii[i];
    const ao = Math.min(1, 0.7 + pts[i].z * 0.08);
    const circ = Math.max(0.5, TAU * r);
    for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * TAU;
      d.copy(n1).multiplyScalar(Math.cos(a)).addScaledVector(n2, Math.sin(a));
      p.copy(pts[i]).addScaledVector(d, r);
      B.vert(p, d, (k / seg) * circ, along, [tint[0] * ao, tint[1] * ao, tint[2] * ao]);
    }
  }
  for (let i = 0; i < pts.length - 1; i++) {
    for (let k = 0; k < seg; k++) {
      const a = base + i * (seg + 1) + k, b = a + seg + 1;
      B.idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
}

/** Galho reto de a até b (com uma leve curva para cima no meio). */
function branch(B, a, b, r0, r1, seg, tint) {
  const mid = a.clone().lerp(b, 0.5);
  mid.z += a.distanceTo(b) * 0.08;
  tube(B, [a, mid, b], [r0, (r0 + r1) / 2, r1], seg, tint);
}

/**
 * Copa: miolo (elipsoide) + cartões de folhas em volta.
 * cl = { c: centro, r: raios (V), n: nº de cartões, size }
 * crown = { c, r } elipsoide geral (para as normais suaves e a oclusão)
 */
function leaves(B, rnd, clusters, crown, { core = true, coreDetail = 1, droop = 0 } = {}) {
  const zMin = crown.c.z - crown.r.z, zMax = crown.c.z + crown.r.z;
  const shade = (p) => {
    const q = new V((p.x - crown.c.x) / crown.r.x, (p.y - crown.c.y) / crown.r.y, (p.z - crown.c.z) / crown.r.z);
    const rr = Math.min(1.2, q.length());
    const hz = Math.max(0, Math.min(1, (p.z - zMin) / (zMax - zMin)));
    const ao = 0.42 + 0.33 * rr + 0.32 * hz;
    return [ao, ao, ao];
  };
  const softNormal = (p) => {
    const n = new V((p.x - crown.c.x) / (crown.r.x * crown.r.x), (p.y - crown.c.y) / (crown.r.y * crown.r.y),
      (p.z - crown.c.z) / (crown.r.z * crown.r.z));
    if (n.lengthSq() < 1e-8) n.set(0, 0, 1);
    return n.normalize().multiplyScalar(0.8).add(new V(0, 0, 0.35)).normalize();
  };
  // miolo: dá volume e tapa o "céu" entre os cartões (usa o centro denso da textura)
  if (core) {
    for (const [ci, cl] of clusters.entries()) {
      // só o tufo principal tem miolo mais redondo; os outros, 20 triângulos (custo)
      if (ci > 0 && coreDetail < 0) break; // versão de longe: só um miolo
      const ico = new THREE.IcosahedronGeometry(1, ci === 0 ? Math.max(0, coreDetail) : 0); // já vem sem índice
      const P = ico.attributes.position;
      const base = B.count;
      for (let i = 0; i < P.count; i++) {
        const u = new V().fromBufferAttribute(P, i);
        const p = new V(cl.c.x + u.x * cl.r.x * 0.72, cl.c.y + u.y * cl.r.y * 0.72, cl.c.z + u.z * cl.r.z * 0.72);
        const s = shade(p);
        B.vert(p, softNormal(p), 0.5 + u.x * 0.26, 0.5 + u.y * 0.2 + u.z * 0.12, [s[0] * 0.62, s[1] * 0.62, s[2] * 0.62]);
      }
      for (let i = 0; i < P.count; i++) B.idx.push(base + i);
      ico.dispose();
    }
  }
  // cartões
  const nrm = new V(), t1 = new V(), t2 = new V(), q = new V(), rand = new V();
  for (const cl of clusters) {
    for (let k = 0; k < cl.n; k++) {
      // posição: dentro do elipsoide, puxada para a casca
      do { rand.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1); } while (rand.lengthSq() > 1 || rand.lengthSq() < 0.01);
      const len = rand.length();
      rand.multiplyScalar((0.45 + 0.55 * Math.cbrt(len)) / len);
      const c = new V(cl.c.x + rand.x * cl.r.x, cl.c.y + rand.y * cl.r.y, cl.c.z + rand.z * cl.r.z);
      // orientação: meio para fora, meio aleatória
      do { q.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1); } while (q.lengthSq() > 1 || q.lengthSq() < 0.01);
      nrm.copy(rand).normalize().multiplyScalar(0.9).add(q.normalize()).normalize();
      t1.crossVectors(nrm, Math.abs(nrm.z) < 0.9 ? new V(0, 0, 1) : new V(1, 0, 0)).normalize();
      t2.crossVectors(nrm, t1);
      const ang = rnd() * TAU, ca = Math.cos(ang), sa = Math.sin(ang);
      const a = t1.clone().multiplyScalar(ca).addScaledVector(t2, sa);
      const b = t1.clone().multiplyScalar(-sa).addScaledVector(t2, ca);
      const s = cl.size * (0.75 + rnd() * 0.5) / 2;
      const base = B.count;
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const p = c.clone().addScaledVector(a, (u - 0.5) * 2 * s).addScaledVector(b, (v - 0.5) * 2 * s);
        p.z -= droop * (u - 0.5) * (u - 0.5) * s; // pontas caídas (salgueiro, ipê)
        B.vert(p, softNormal(p), u, v, shade(p));
      }
      B.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
}

const BARK = [0.9, 0.84, 0.76];

// ------------------------------------------------------------------ espécies
// Cada uma devolve { wood: Builder, leaf: Builder, leafMat, radius (sombra no chão) }.
// lod = 1 (detalhada) ou 0 (simplificada: poucos cartões grandes).
const SPECIES = {
  // copa redonda (oiti, figueira, ficus...)
  broad(rnd, lod) {
    const W = new Builder(), L = new Builder();
    const th = 2.6 + rnd() * 0.8, lean = new V((rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.5, 0);
    const top = new V(lean.x, lean.y, th);
    tube(W, [new V(0, 0, 0), new V(lean.x * 0.2, lean.y * 0.2, 0.5), top], [0.24, 0.16, 0.13], lod ? 8 : 5, BARK);
    const crown = { c: new V(lean.x, lean.y, th + 2.5), r: new V(3.1, 3.1, 2.5) };
    const clusters = [{ c: crown.c.clone(), r: new V(2.3, 2.3, 1.9), n: lod ? 26 : 6, size: lod ? 1.9 : 3.0 }];
    const nb = 4 + Math.floor(rnd() * 2);
    for (let k = 0; k < nb; k++) {
      const a = (k / nb) * TAU + rnd() * 0.8, up = 0.5 + rnd() * 0.9;
      const dir = new V(Math.cos(a), Math.sin(a), up).normalize();
      const end = top.clone().addScaledVector(dir, 2.4 + rnd() * 0.8);
      if (lod) branch(W, top, end, 0.09, 0.04, 5, BARK);
      clusters.push({ c: end.clone().add(new V(0, 0, 0.4)), r: new V(1.6, 1.6, 1.3).multiplyScalar(0.85 + rnd() * 0.3), n: lod ? 16 : 3, size: lod ? 1.7 : 2.6 });
    }
    leaves(L, rnd, clusters, crown, { coreDetail: lod ? 1 : -1 });
    return { wood: W, leaf: L, leafMat: 'leaf', radius: 4.8 };
  },
  // copa larga e achatada, guarda-chuva (tipuana, sibipiruna, flamboyant)
  umbrella(rnd, lod) {
    const W = new Builder(), L = new Builder();
    const th = 2.3 + rnd() * 0.7;
    const top = new V((rnd() - 0.5) * 0.4, (rnd() - 0.5) * 0.4, th);
    tube(W, [new V(0, 0, 0), new V(0, 0, 0.5), top], [0.26, 0.18, 0.15], lod ? 8 : 5, BARK);
    const cz = th + 3.0;
    const crown = { c: new V(top.x, top.y, cz), r: new V(4.6, 4.6, 1.7) };
    const clusters = [{ c: new V(top.x, top.y, cz + 0.2), r: new V(2.6, 2.6, 1.2), n: lod ? 20 : 5, size: lod ? 1.9 : 3.2 }];
    const nb = 5 + Math.floor(rnd() * 2);
    for (let k = 0; k < nb; k++) {
      const a = (k / nb) * TAU + rnd() * 0.7;
      const reach = 2.8 + rnd() * 1.2;
      const end = new V(top.x + Math.cos(a) * reach, top.y + Math.sin(a) * reach, cz - 0.3 + rnd() * 0.6);
      if (lod) branch(W, top, end, 0.1, 0.04, 5, BARK);
      clusters.push({ c: end.clone().add(new V(0, 0, 0.3)), r: new V(1.9, 1.9, 0.95).multiplyScalar(0.85 + rnd() * 0.3), n: lod ? 15 : 3, size: lod ? 1.8 : 2.8 });
    }
    leaves(L, rnd, clusters, crown, { coreDetail: lod ? 1 : -1 });
    return { wood: W, leaf: L, leafMat: 'leaf', radius: 6.2 };
  },
  // cônica (pinheiro, cipreste, araucária jovem)
  conical(rnd, lod) {
    const W = new Builder(), L = new Builder();
    const H = 9 + rnd() * 3;
    tube(W, [new V(0, 0, 0), new V(0, 0, H * 0.5), new V(0, 0, H)], [0.2, 0.13, 0.04], lod ? 7 : 4, BARK);
    const levels = lod ? 9 : 4, clusters = [];
    for (let i = 0; i < levels; i++) {
      const t = i / (levels - 1), z = 1.8 + t * (H - 2.3), r = 2.3 * (1 - t) + 0.35;
      clusters.push({ c: new V(0, 0, z), r: new V(r, r, 0.9 + 0.5 * (1 - t)), n: lod ? Math.round(5 + 9 * (1 - t)) : 3, size: lod ? 1.5 : 2.4 });
    }
    const crown = { c: new V(0, 0, H * 0.5 + 0.8), r: new V(2.6, 2.6, H * 0.5) };
    leaves(L, rnd, clusters, crown, { coreDetail: 0 });
    return { wood: W, leaf: L, leafMat: 'needle', radius: 3.4 };
  },
  // palmeira: tronco levemente curvo e folhas arqueadas
  palm(rnd, lod) {
    const W = new Builder(), L = new Builder();
    const H = 7.5 + rnd() * 3, bend = new V(rnd() - 0.5, rnd() - 0.5, 0).multiplyScalar(1.4);
    const pts = [], radii = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      pts.push(new V(bend.x * t * t, bend.y * t * t, H * t));
      radii.push(0.24 - 0.06 * t + (i === 0 ? 0.08 : 0));
    }
    tube(W, pts, radii, lod ? 8 : 5, [0.85, 0.8, 0.72]);
    const top = pts[6];
    const nf = lod ? 13 : 8, seg = lod ? 6 : 3;
    const up = new V(0, 0, 1);
    for (let f = 0; f < nf; f++) {
      const a = (f / nf) * TAU + rnd() * 0.3;
      const len = 3.6 + rnd() * 0.9, wid = 1.25;
      let dir = new V(Math.cos(a), Math.sin(a), 0.9 - rnd() * 0.6).normalize();
      const side = new V().crossVectors(dir, up).normalize();
      let p = top.clone();
      const base = L.count;
      for (let s = 0; s <= seg; s++) {
        const t = s / seg;
        // folíolos em "V" (as duas metades levantam um pouco)
        const nrm = new V().crossVectors(side, dir).normalize().multiplyScalar(0.6).add(new V(0, 0, 0.5)).normalize();
        const ao = 0.65 + 0.35 * t;
        const lift = 0.18 * wid;
        L.vert(p.clone().addScaledVector(side, -wid / 2).add(new V(0, 0, lift)), nrm, t, 0, [ao, ao, ao]);
        L.vert(p.clone().addScaledVector(side, wid / 2).add(new V(0, 0, lift)), nrm, t, 1, [ao, ao, ao]);
        p = p.clone().addScaledVector(dir, len / seg);
        dir = dir.clone().add(new V(0, 0, -0.42 / seg * 3)).normalize(); // a folha cai com o peso
      }
      for (let s = 0; s < seg; s++) {
        const a0 = base + s * 2;
        L.idx.push(a0, a0 + 2, a0 + 1, a0 + 1, a0 + 2, a0 + 3);
      }
    }
    return { wood: W, leaf: L, leafMat: 'frond', radius: 3.6 };
  },
  // ipê florido (rosa/amarelo/branco pela cor da instância)
  ipe(rnd, lod) {
    const W = new Builder(), L = new Builder();
    const th = 3.2 + rnd() * 0.8;
    const top = new V((rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6, th);
    tube(W, [new V(0, 0, 0), new V(0, 0, 0.5), top], [0.2, 0.14, 0.11], lod ? 7 : 4, [0.75, 0.7, 0.64]);
    const crown = { c: new V(top.x, top.y, th + 2.2), r: new V(3.0, 3.0, 2.0) };
    const clusters = [];
    const nb = 5;
    for (let k = 0; k < nb; k++) {
      const a = (k / nb) * TAU + rnd() * 0.8;
      const end = top.clone().add(new V(Math.cos(a) * 2.2, Math.sin(a) * 2.2, 1.6 + rnd() * 1.2));
      if (lod) branch(W, top, end, 0.08, 0.035, 5, [0.75, 0.7, 0.64]);
      clusters.push({ c: end, r: new V(1.5, 1.5, 1.1), n: lod ? 15 : 3, size: lod ? 1.6 : 2.6 });
    }
    clusters.push({ c: crown.c.clone().add(new V(0, 0, 0.6)), r: new V(1.6, 1.6, 1.2), n: lod ? 12 : 3, size: lod ? 1.6 : 2.6 });
    leaves(L, rnd, clusters, crown, { core: false, droop: 0.3 });
    return { wood: W, leaf: L, leafMat: 'blossom', radius: 4 };
  },
  // arbusto (canteiros, praças)
  shrub(rnd, lod) {
    const W = new Builder(), L = new Builder();
    const crown = { c: new V(0, 0, 0.75), r: new V(1.1, 1.1, 0.8) };
    const clusters = [
      { c: new V(0, 0, 0.7), r: new V(0.95, 0.95, 0.7), n: lod ? 14 : 4, size: lod ? 0.9 : 1.4 },
      { c: new V(0.5, 0.3, 0.55), r: new V(0.6, 0.6, 0.5), n: lod ? 6 : 0, size: 0.8 },
    ];
    leaves(L, rnd, clusters, crown, { coreDetail: lod ? 1 : -1 });
    return { wood: W, leaf: L, leafMat: 'leaf', radius: 1.4 };
  },
};

export const SPECIES_SHADOW = { broad: 4.8, umbrella: 6.2, conical: 3.4, palm: 3.6, ipe: 4, shrub: 1.3 };
const VARIANTS = { broad: 3, umbrella: 3, conical: 2, palm: 2, ipe: 2, shrub: 2 };

const geoCache = new Map();
function speciesGeometry(kind, variant, lod) {
  const key = `${kind}/${variant}/${lod}`;
  if (geoCache.has(key)) return geoCache.get(key);
  // mesma semente nos dois níveis: a versão simplificada tem o mesmo porte/forma geral
  const sp = SPECIES[kind](seeded(1000 + variant * 97 + kind.length * 13), lod);
  const parts = [], mats = [];
  const M = materials();
  if (sp.wood.count) { parts.push(sp.wood.geometry()); mats.push(M.wood); }
  parts.push(sp.leaf.geometry()); mats.push(M[sp.leafMat]);
  const geo = mergeGeometries(parts, true);
  geo.computeBoundingSphere();
  const out = { geo, mats };
  geoCache.set(key, out);
  return out;
}

// ------------------------------------------------------------------ instâncias + nível de detalhe
const NEAR_R = 320;     // m: árvores detalhadas e com sombra em volta do foco
const RELOD_STEP = 30;  // m: refaz a divisão perto/longe quando o foco anda isso

/**
 * items: [{ x, y, z, rot, s, kind, color: THREE.Color }]
 * Devolve { group, update(time, fx, fy), dispose }.
 */
export function buildVegetation(items) {
  const group = new THREE.Group();
  group.name = 'vegetation';
  const buckets = new Map();
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), zAxis = new V(0, 0, 1), pos = new V(), scl = new V();
  for (const it of items) {
    const nv = VARIANTS[it.kind] ?? 1;
    const v = Math.abs(Math.floor(it.x * 7.13 + it.y * 3.71)) % nv;
    const key = `${it.kind}/${v}`;
    if (!buckets.has(key)) buckets.set(key, { kind: it.kind, v, items: [] });
    q.setFromAxisAngle(zAxis, it.rot);
    const sx = it.s * (it.sw ?? 1);
    m4.compose(pos.set(it.x, it.y, it.z), q, scl.set(sx, sx, it.s));
    buckets.get(key).items.push({ x: it.x, y: it.y, m: m4.toArray(new Float32Array(16)), c: it.color });
  }
  for (const b of buckets.values()) {
    const n = b.items.length;
    const mk = (lod) => {
      const { geo, mats } = speciesGeometry(b.kind, b.v, lod);
      const im = new THREE.InstancedMesh(geo, mats, n);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      im.frustumCulled = false;
      im.count = 0;
      group.add(im);
      return im;
    };
    b.near = mk(1);
    b.near.castShadow = true;
    b.far = mk(0);
    b.far.castShadow = false;
    b.far.userData.noShadow = true;
  }

  let lx = Infinity, ly = Infinity;
  const relod = (fx, fy) => {
    lx = fx; ly = fy;
    const R2 = NEAR_R * NEAR_R;
    for (const b of buckets.values()) {
      let n = 0, f = 0;
      const nm = b.near.instanceMatrix.array, fm = b.far.instanceMatrix.array;
      const nc = b.near.instanceColor.array, fc = b.far.instanceColor.array;
      for (const it of b.items) {
        if ((it.x - fx) ** 2 + (it.y - fy) ** 2 < R2) {
          nm.set(it.m, n * 16); nc[n * 3] = it.c.r; nc[n * 3 + 1] = it.c.g; nc[n * 3 + 2] = it.c.b; n++;
        } else {
          fm.set(it.m, f * 16); fc[f * 3] = it.c.r; fc[f * 3 + 1] = it.c.g; fc[f * 3 + 2] = it.c.b; f++;
        }
      }
      b.near.count = n; b.far.count = f;
      for (const im of [b.near, b.far]) { im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; }
    }
  };
  relod(0, 0);

  return {
    group,
    update(time, fx, fy) {
      windTime.value = time;
      if (Math.hypot(fx - lx, fy - ly) > RELOD_STEP) relod(fx, fy);
    },
    dispose() {
      // geometrias e materiais ficam em cache (reaproveitados ao remontar a vizinhança)
      for (const b of buckets.values()) { b.near.dispose(); b.far.dispose(); }
    },
  };
}
