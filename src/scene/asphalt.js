// Pisos da pista, desenhados no shader e alinhados com a via (como pavement.js faz nas calçadas).
// O tipo vem da tag `surface` do OSM (world.js/classify → w.surface):
//   0 asfalto   1 concreto (placas)   2 paralelepípedo   3 bloquete sextavado   4 terra/cascalho
// O asfalto varia por via (semente): novo e escuro ou gasto e acinzentado, com remendos retangulares,
// trincas (couro de jacaré e longitudinais), recapeamento de meia pista, manchas de óleo no meio das
// faixas, trilha das rodas e tampas de poço de visita / caixas de inspeção.
//
// Atributos (streets.js, malha da pista): aSt = (direção da via, ponto do eixo),
// aSf = (livre, meia largura da pista, tipo de piso, semente da via).
import * as THREE from 'three';
import { textureMean } from './textures.js';

const VERT_HEAD = `#include <common>
attribute vec4 aSt;
attribute vec4 aSf;
varying vec2 vPXY;
varying vec4 vSt;
varying vec4 vSf;`;
const VERT_BODY = `#include <begin_vertex>
vPXY = position.xy; vSt = aSt; vSf = aSf;`;

const FRAG_HEAD = `#include <common>
varying vec2 vPXY;
varying vec4 vSt;
varying vec4 vSf;
uniform vec3 uAsphMean;
float asH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float asN(vec2 p) { // ruído de valor
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(asH(i), asH(i + vec2(1.0, 0.0)), f.x), mix(asH(i + vec2(0.0, 1.0)), asH(i + vec2(1.0, 1.0)), f.x), f.y);
}
float asFbm(vec2 p) { return asN(p) * 0.5 + asN(p * 2.03 + 7.1) * 0.3 + asN(p * 4.1 + 3.3) * 0.2; }
vec3 asLin(vec3 c) { return pow(c, vec3(2.2)); }
// detalhe de tamanho "size" (m) some quando fica menor que o pixel (px = tamanho do pixel em m)
float asFine(float px, float size) { return 1.0 - smoothstep(0.3, 1.0, px / size); }
// retângulo [a, b] com borda suavizada no tamanho do pixel
float asRect(vec2 p, vec2 a, vec2 b, float px) {
  vec2 lo = smoothstep(a - px, a + px, p), hi = 1.0 - smoothstep(b - px, b + px, p);
  return lo.x * lo.y * hi.x * hi.y;
}
// juntas de uma grade (período per, largura w), apagadas de longe
float asJoint(vec2 q, vec2 per, float w, float px) {
  vec2 d = abs(fract(q / per + 0.5) - 0.5) * per;
  vec2 m = 1.0 - smoothstep(vec2(w * 0.5), vec2(w * 0.5 + px), d);
  return max(m.x, m.y) * (1.0 - smoothstep(0.25, 0.8, px / min(per.x, per.y)));
}`;

const FRAG_MAP = `
#ifdef USE_MAP
  vec3 asTex = texture2D(map, vMapUv).rgb;
  vec3 asBase = diffuseColor.rgb * asTex;
  float asGrain = dot(asTex, vec3(0.333)) / max(1e-3, dot(uAsphMean, vec3(0.333)));
#else
  vec3 asBase = diffuseColor.rgb;
  float asGrain = 1.0;
#endif
{
  vec2 dir = vSt.xy; float dl = length(dir); dir = dl > 1e-3 ? dir / dl : vec2(1.0, 0.0);
  vec2 nr = vec2(-dir.y, dir.x);
  float lat = dot(vPXY - vSt.zw, nr);   // distância lateral ao eixo (com sinal)
  float s = dot(vPXY, dir);             // ao longo da via
  float hw = clamp(vSf.y, 1.0, 20.0);
  float surf = floor(vSf.z + 0.5);
  float seed = vSf.w;
  vec2 q = vec2(s, lat);
  // derivadas calculadas fora dos "if" (fluxo uniforme)
  vec2 fwq = max(fwidth(q), vec2(1e-4));
  float px = max(fwq.x, fwq.y);
  float hS = asH(vec2(seed * 53.1, 7.7));
  float hS2 = asH(vec2(seed * 11.3, 2.9));
  float hS3 = asH(vec2(seed * 29.7, 4.1));
  // faixas de rolamento
  float lanes = max(1.0, floor(2.0 * hw / 3.2 + 0.5));
  float lw = 2.0 * hw / lanes;
  float lc = (fract((lat + hw) / lw) - 0.5) * lw;  // posição dentro da faixa (m, 0 = centro)
  // trincas: curva de nível de um ruído (rede) e uma trinca longitudinal sinuosa
  float cn = asN(vPXY * 1.3 + seed * 3.0) + 0.5 * asN(vPXY * 3.1 - seed * 5.0);
  float cnw = max(fwidth(cn), 1e-4);
  float crackNet = (1.0 - smoothstep(0.012, 0.012 + cnw, abs(cn - 0.75))) * (1.0 - smoothstep(0.03, 0.08, cnw));
  float lcr = lat - (0.4 + 0.12 * sin(s * 0.9 + seed * 40.0) + 0.05 * sin(s * 3.7 + seed));
  float crackLong = (1.0 - smoothstep(0.008, 0.008 + px, abs(lcr))) * (1.0 - smoothstep(0.02, 0.06, px));
  vec3 col;

  if (surf < 0.5 || surf > 4.5) {
    // ---- asfalto: idade da via (0 = novo e escuro, 1 = gasto e acinzentado)
    float age = hS;
    col = asBase * mix(0.72, 1.3, age);
    col = mix(col, vec3(dot(col, vec3(0.333))) * vec3(1.0, 1.0, 1.02), 0.3 * age);
    col *= 0.86 + 0.26 * asFbm(vPXY * 0.11 + seed * 13.0);           // manchas largas
    // recapeamento: trechos de ~45 m com uma das mãos (ou a pista toda) mais nova, com emenda
    if (hS2 < 0.4) {
      float blk = floor(s / 45.0 + seed * 3.0);
      float rb = asH(vec2(blk, seed * 7.0));
      if (rb < 0.55) {
        float sd = rb < 0.2 ? 1.0 : rb < 0.4 ? -1.0 : 0.0;           // 0 = pista toda
        float reg = sd == 0.0 ? 1.0 : smoothstep(-px, px, lat * sd);
        col = mix(col, asBase * 0.68, reg);
        float seam = sd == 0.0 ? 0.0 : 1.0 - smoothstep(0.02, 0.02 + px, abs(lat));
        col = mix(col, asBase * 0.5, seam * 0.8);
      }
    }
    // remendos retangulares (buraco tapado): mais comuns no asfalto velho
    vec2 cs = vec2(7.0, 2.6);
    vec2 cid = floor(q / cs), cf = q - cid * cs;
    float r1 = asH(cid + seed * 17.0), r2 = asH(cid * 1.7 + seed * 3.0), r3 = asH(cid * 2.3 + 5.0 + seed);
    if (r1 < mix(0.05, 0.3, age)) {
      vec2 a0 = vec2(0.3 + r2 * 2.0, 0.15 + r3 * 0.6);
      vec2 a1 = min(a0 + vec2(1.0 + r3 * 3.5, 0.7 + r2 * 1.1), cs - 0.15);
      float m = asRect(cf, a0, a1, px);
      float rim = asRect(cf, a0 - 0.07, a1 + 0.07, px) - m;
      vec3 pc = asBase * mix(0.55, 1.05, r2) * (0.92 + 0.16 * asN(vPXY * 2.0));
      col = mix(col, pc, m);
      col = mix(col, asBase * 0.45, rim * 0.7);                        // borda selada (piche)
    }
    // trincas: só no asfalto velho, em manchas
    float crk = smoothstep(0.4, 1.0, age);
    float region = smoothstep(0.55, 0.7, asFbm(vPXY * 0.07 + seed * 5.0));
    col *= 1.0 - 0.55 * crackNet * region * crk;
    col *= 1.0 - 0.5 * crackLong * step(0.5, hS3) * crk * smoothstep(0.4, 0.6, asN(vec2(s * 0.05, seed * 9.0)));
    // manchas de óleo no meio das faixas e trilha das rodas mais lisa
    float oil = (1.0 - smoothstep(0.2, 0.5, abs(lc))) * smoothstep(0.5, 0.8, asFbm(vec2(s * 0.5, lat * 1.5) + seed * 9.0));
    col *= 1.0 - 0.35 * oil;
    col *= 1.0 + 0.07 * (1.0 - smoothstep(0.12, 0.4, abs(abs(lc) - 0.85))) * (0.3 + age);
  } else if (surf < 1.5) {
    // ---- concreto: placas do tamanho da faixa, com juntas serradas
    vec2 slab = vec2(4.5, max(lw, 2.5));
    vec2 sq = vec2(s, lat + hw);
    vec2 sid = floor(sq / slab);
    col = asLin(vec3(0.66, 0.65, 0.62)) * mix(1.0, asGrain, 0.45);
    col *= (0.9 + 0.14 * asH(sid + seed)) * (0.88 + 0.16 * asFbm(vPXY * 0.3 + seed));
    col *= 1.0 - 0.4 * crackNet * smoothstep(0.6, 0.75, asFbm(vPXY * 0.07 + seed * 5.0)) * hS;
    col *= 1.0 - 0.6 * asJoint(sq, slab, 0.02, px);
    col *= 1.0 - 0.18 * (1.0 - smoothstep(0.15, 0.45, abs(abs(lc) - 0.85)));  // pneus escurecem
  } else if (surf < 2.5) {
    // ---- paralelepípedo de granito: fiadas atravessando a via, pedras irregulares
    float rowW = 0.15, L = 0.24;
    float row = floor(s / rowW), fs = fract(s / rowW);
    float lt = (lat + hw) / L + asH(vec2(row, 3.0 + seed)) * 3.0;
    float st = floor(lt), ft = fract(lt);
    float sh = asH(vec2(row, st) + seed);
    vec3 gc = mix(asLin(vec3(0.44, 0.43, 0.42)), asLin(vec3(0.58, 0.54, 0.48)), sh);
    gc *= 0.82 + 0.3 * asH(vec2(st * 1.3, row * 0.7));
    float e = min(min(ft, 1.0 - ft) * L, min(fs, 1.0 - fs) * rowW) + 0.012 * (asH(vec2(row, st) * 2.1) - 0.5);
    float stone = smoothstep(0.006, 0.026, e);
    vec3 jc = asLin(vec3(0.2, 0.18, 0.15));
    vec3 det = mix(jc, gc * (0.8 + 0.2 * stone), stone);
    vec3 avg = mix(asLin(vec3(0.5, 0.48, 0.45)), jc, 0.3);
    col = mix(avg, det, asFine(px, rowW)) * (0.88 + 0.2 * asFbm(vPXY * 0.2 + seed)) * mix(1.0, asGrain, 0.25);
  } else if (surf < 3.5) {
    // ---- bloquete sextavado de concreto
    vec2 hp = q / 0.14;
    vec2 rr = vec2(1.0, 1.7320508), hh = rr * 0.5;
    vec2 a = mod(hp, rr) - hh, b = mod(hp - hh, rr) - hh;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    vec2 id = floor((hp - gv) * 2.0 + 0.5);
    vec2 ag = abs(gv);
    float edge = 0.5 - max(dot(ag, normalize(rr)), ag.x);
    float joint = 1.0 - smoothstep(0.02, 0.07, edge);
    float k = floor(hS2 * 3.0);
    vec3 bc = k < 1.0 ? vec3(0.55, 0.55, 0.53) : k < 2.0 ? vec3(0.5, 0.47, 0.44) : vec3(0.6, 0.58, 0.54);
    vec3 det = asLin(bc) * (0.86 + 0.26 * asH(id + seed)) * (1.0 - 0.5 * joint);
    col = mix(asLin(bc) * 0.92, det, asFine(px, 0.14)) * (0.88 + 0.2 * asFbm(vPXY * 0.25 + seed)) * mix(1.0, asGrain, 0.25);
    col *= 1.0 - 0.15 * (1.0 - smoothstep(0.15, 0.45, abs(abs(lc) - 0.85)));
  } else {
    // ---- terra/cascalho: chão batido, pedriscos e sulcos dos pneus
    vec3 dc = mix(asLin(vec3(0.56, 0.44, 0.31)), asLin(vec3(0.62, 0.55, 0.45)), hS2);
    col = dc * (0.78 + 0.4 * asFbm(vPXY * 0.5 + seed));
    float pebble = step(0.86, asH(floor(vPXY * 30.0))) * asFine(px, 0.033);
    col = mix(col, asLin(vec3(0.72, 0.7, 0.66)), pebble * 0.6);
    col *= 1.0 - 0.2 * (1.0 - smoothstep(0.1, 0.35, abs(abs(lat) - 0.85))) * smoothstep(0.3, 0.6, asN(vec2(s * 0.2, seed)));
    col *= 1.0 - 0.25 * smoothstep(0.62, 0.8, asFbm(vPXY * 0.18 + 3.0));  // poças secas / barro
  }

  // tampas de poço de visita (redondas, ferro fundido) e caixas de inspeção (quadradas, junto à beira)
  if (surf < 1.5 || surf > 4.5) {
    float mcell = floor(s / 28.0);
    float mr = asH(vec2(mcell, seed * 31.0));
    float mlat = (asH(vec2(mcell * 3.1, seed)) - 0.5) * 2.0 * max(0.0, hw - 1.3);
    if (mr < 0.55) {
      vec2 dm = q - vec2((mcell + 0.3 + 0.4 * mr) * 28.0, mlat);
      float rd = length(dm);
      float cover = 1.0 - smoothstep(0.3, 0.3 + px, rd);
      float ring = (1.0 - smoothstep(0.36, 0.36 + px, rd)) - cover;           // aro de concreto
      float pat = step(0.5, fract(dm.x * 9.0)) * step(0.5, fract(dm.y * 9.0)) * asFine(px, 0.06);
      float rim = 1.0 - smoothstep(0.01, 0.01 + px, abs(rd - 0.26));
      vec3 iron = asLin(vec3(0.26, 0.25, 0.24)) * (0.85 + 0.25 * pat) * (1.0 - 0.4 * rim);
      col = mix(col, asLin(vec3(0.55, 0.54, 0.5)) * 0.8, ring);
      col = mix(col, iron, cover);
    } else if (mr < 0.75) {
      float sd = asH(vec2(mcell, seed * 5.0)) < 0.5 ? -1.0 : 1.0;
      vec2 c0 = vec2((mcell + 0.5) * 28.0, sd * (hw - 0.75));
      float bx = asRect(q, c0 - 0.33, c0 + 0.33, px);
      float bi = asRect(q, c0 - 0.27, c0 + 0.27, px);
      col = mix(col, asLin(vec3(0.5, 0.49, 0.46)), bx);
      col = mix(col, asLin(vec3(0.3, 0.29, 0.28)) * (0.9 + 0.2 * step(0.5, fract((q.x - c0.x) * 10.0)) * asFine(px, 0.05)), bi);
    }
  }
  diffuseColor.rgb = col;
}`;

/** Código do piso da via no OSM (tag surface) → tipo de piso do shader. */
export function surfaceCode(tags, cls) {
  const s = (tags.surface || '').toLowerCase();
  if (/^concrete/.test(s)) return 1;
  if (/sett|cobblestone|unhewn/.test(s)) return 2;
  if (/paving_stones|interlock|bricks|brick/.test(s)) return 3;
  if (/unpaved|dirt|gravel|ground|earth|compacted|sand|mud|grass|pebblestone|rock/.test(s)) return 4;
  if (!s && cls === 'track') return 4;
  return 0;
}

/** Aplica os pisos variados no material da pista (texturedMaterial('asphalt', …)). */
export function asphaltMaterial(m) {
  const mean = textureMean('asphalt');
  const uMean = { value: new THREE.Color(mean.r, mean.g, mean.b) };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uAsphMean = uMean;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', VERT_HEAD).replace('#include <begin_vertex>', VERT_BODY);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', FRAG_HEAD).replace('#include <map_fragment>', FRAG_MAP);
  };
  m.customProgramCacheKey = () => 'asphalt-v1';
  return m;
}
