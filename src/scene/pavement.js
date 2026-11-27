// Pisos das calçadas: cada lote (LOT_LEN m de frente, por lado da rua) tem o seu piso, como nas
// cidades brasileiras, onde cada dono faz a sua calçada. Algumas ruas são inteiras de um piso só
// (calçada padronizada pela prefeitura). Tudo desenhado no shader, alinhado com a rua:
//   0 placas de concreto (a textura fotográfica)   1 pedra portuguesa (ondas preto e branco)
//   2 ladrilho hidráulico 25 cm (vermelho, cinza, amarelo)   3 bloco intertravado (fiada ou espinha de peixe)
//   4 placas de granito/pedra   5 cimentado (moldado no local)
// Detalhes: faixa de grama junto ao meio-fio, piso tátil direcional, caixas de registro, sujeira e
// desgaste; nas rampas de carro concreto ranhurado, nas de pedestre piso tátil de alerta.
//
// Atributos (streets.js): aSt = (direção da rua, ponto do eixo da rua), aSf = (R: distância ao
// meio-fio, W: distância ao alinhamento (< 0 dentro da calçada), rampa (> 0 carro, < 0 pedestre), semente da rua).
import * as THREE from 'three';
import { textureMean } from './textures.js';

const LOT_LEN = '10.0'; // igual a streets.js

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
uniform vec3 uPaveMean;
float pvH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float pvN(vec2 p) { // ruído de valor
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(pvH(i), pvH(i + vec2(1.0, 0.0)), f.x), mix(pvH(i + vec2(0.0, 1.0)), pvH(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 pvLin(vec3 c) { return pow(c, vec3(2.2)); }
// juntas de uma grade (período em m, largura w em m), suavizadas e apagadas de longe (sem serrilhado)
float pvJoint(vec2 q, vec2 per, float w) {
  vec2 d = abs(fract(q / per + 0.5) - 0.5) * per;
  vec2 fw = max(fwidth(q), vec2(1e-4));
  vec2 m = 1.0 - smoothstep(vec2(w * 0.5), vec2(w * 0.5) + fw, d);
  float fade = 1.0 - smoothstep(0.12, 0.4, max(fw.x, fw.y) / min(per.x, per.y));
  return max(m.x, m.y) * fade;
}
// some o detalhe fino (variação por peça) quando a peça fica menor que o pixel
float pvFine(vec2 q, float size) { return 1.0 - smoothstep(0.12, 0.45, max(fwidth(q.x), fwidth(q.y)) / size); }
float pvBox(vec2 p, vec2 a, vec2 b) { return step(a.x, p.x) * step(p.x, b.x) * step(a.y, p.y) * step(p.y, b.y); }`;

const FRAG_MAP = `
vec3 pvTex = uPaveMean;
#ifdef USE_MAP
  pvTex = texture2D(map, vMapUv).rgb;
  vec3 pvBase = diffuseColor.rgb * pvTex;
  float pvGrain = dot(pvTex, vec3(0.333)) / max(1e-3, dot(uPaveMean, vec3(0.333)));
#else
  vec3 pvBase = diffuseColor.rgb;
  float pvGrain = 1.0;
#endif
{
  vec2 dir = vSt.xy; float dl = length(dir); dir = dl > 1e-3 ? dir / dl : vec2(1.0, 0.0);
  vec2 nr = vec2(-dir.y, dir.x);
  float side = dot(vPXY - vSt.zw, nr) >= 0.0 ? 1.0 : -1.0;
  float seed = vSf.w, R = max(vSf.x, 0.0), Wd = vSf.y, drop = vSf.z;
  float width = R - Wd;           // largura da calçada
  float s = dot(vPXY, dir);       // ao longo da rua
  float L = ${LOT_LEN};
  float off = fract(seed * 7.3 + side * 0.37) * L;
  float lot = floor((s + off) / L);
  float ls = s + off - lot * L;   // posição dentro do lote (0..L)
  vec2 q = vec2(s, R);            // coordenadas da calçada: ao longo, a partir do meio-fio
  float hS = pvH(vec2(seed * 53.1, side * 3.7));
  float hL = pvH(vec2(lot * 1.37 + seed * 91.0, side * 5.1 + seed));
  float hL2 = pvH(vec2(lot * 2.11 - seed * 17.0, side * 9.3 + 1.0));
  float pick = hS < 0.3 ? fract(hS * 13.7) : hL; // 30% das ruas: piso padronizado na rua toda
  float soft = mix(1.0, pvGrain, 0.3);           // só um pouco do grão da foto nos pisos desenhados
  vec3 col;
  if (pick < 0.24) {
    // placas de concreto (textura), cor de cada lote um pouco diferente
    col = pvBase * mix(vec3(1.0), vec3(0.93, 0.95, 1.0), hL2) * (0.9 + 0.18 * hL);
  } else if (pick < 0.38) {
    // pedra portuguesa: pedrinhas de ~7 cm, desenho de ondas preto e branco
    vec2 g = q / 0.075;
    vec2 id = floor(g);
    float wv = hL2 < 0.5 ? sin(R * 2.4 + 1.4 * sin(s * 0.55 + seed * 20.0)) : sin(s * 1.6) * sin(R * 2.2 + 0.7);
    float dark = smoothstep(0.3 - 0.05 - fwidth(wv), 0.3 + 0.05 + fwidth(wv), wv);
    vec3 st = mix(pvLin(vec3(0.84, 0.82, 0.78)), pvLin(vec3(0.16, 0.16, 0.17)), dark);
    st *= mix(1.0, 0.82 + 0.36 * pvH(id + lot), pvFine(q, 0.075));
    col = st * soft * (1.0 - 0.45 * pvJoint(q + vec2(0.0, 0.5 * 0.075 * mod(id.x, 2.0)), vec2(0.075), 0.014));
  } else if (pick < 0.53) {
    // ladrilho hidráulico 25 cm, com relevo (gomos em losango)
    float k = floor(hL2 * 4.0);
    vec3 tc = k < 1.0 ? vec3(0.58, 0.29, 0.22) : k < 2.0 ? vec3(0.55, 0.55, 0.53) : k < 3.0 ? vec3(0.78, 0.62, 0.36) : vec3(0.36, 0.36, 0.37);
    vec2 p = fract(q / 0.25) - 0.5;
    float rib = 1.0 - smoothstep(0.015, 0.03, abs(abs(p.x) + abs(p.y) - 0.3));
    rib = max(rib, 1.0 - smoothstep(0.015, 0.03, abs(length(p) - 0.12)));
    col = pvLin(tc) * soft * (1.0 - 0.22 * rib * pvFine(q, 0.25)) * (1.0 - 0.45 * pvJoint(q, vec2(0.25), 0.006));
  } else if (pick < 0.70) {
    // bloco intertravado 20 x 10 cm: fiada corrida ou espinha de peixe
    vec2 g;
    if (hL2 < 0.55) { g = vec2(q.x / 0.2, q.y / 0.1); g.x += 0.5 * mod(floor(g.y), 2.0); }
    else { // espinha de peixe (45°)
      vec2 r = vec2(q.x + q.y, q.x - q.y) * 0.7071;
      float b = mod(floor(r.x / 0.2) + floor(r.y / 0.2), 2.0);
      g = b < 0.5 ? vec2(r.x / 0.2, r.y / 0.1) : vec2(r.y / 0.2, r.x / 0.1);
    }
    vec2 id = floor(g);
    float k = floor(hL * 7.0);
    vec3 bc = mod(k, 3.0) < 1.0 ? vec3(0.50, 0.50, 0.48) : mod(k, 3.0) < 2.0 ? vec3(0.55, 0.30, 0.22) : vec3(0.62, 0.56, 0.45);
    float var = pvH(id + seed * 7.0);
    bc *= mix(1.0, 0.86 + 0.28 * var, pvFine(q, 0.1));
    vec2 jq = vec2(fract(g.x), fract(g.y));
    float jt = (1.0 - smoothstep(0.0, 0.06, min(min(jq.x, 1.0 - jq.x) * 2.0, min(jq.y, 1.0 - jq.y)))) * pvFine(q, 0.1);
    col = pvLin(bc) * soft * (1.0 - 0.4 * jt);
  } else if (pick < 0.80) {
    // placas de granito/pedra 60 x 40 cm, salpicado
    vec3 gc = hL2 < 0.6 ? vec3(0.66, 0.65, 0.62) : vec3(0.68, 0.58, 0.54);
    float sp = mix(1.0, 0.8 + 0.4 * pvH(floor(vPXY * 45.0)), pvFine(q, 0.03));
    vec2 id = floor(q / vec2(0.6, 0.4));
    col = pvLin(gc) * sp * (0.94 + 0.12 * pvH(id)) * (1.0 - 0.4 * pvJoint(q, vec2(0.6, 0.4), 0.008));
  } else {
    // cimentado: concreto moldado no local, manchado, com juntas de dilatação a cada ~2 m
    col = pvBase * pvLin(vec3(0.92)) * (0.85 + 0.25 * pvN(vPXY * 0.8)) * (1.0 - 0.35 * pvJoint(vec2(s, 0.0), vec2(2.0, 1e3), 0.015));
  }
  // faixa de grama junto ao meio-fio (calçada larga)
  if (width > 2.5 && hL2 > 0.72 && R > 0.2 && R < 0.95 && abs(drop) < 0.02 && ls > 0.6 && ls < L - 0.6) {
    float gn = pvN(vPXY * 6.0) * 0.5 + pvN(vPXY * 1.5) * 0.5;
    col = pvLin(vec3(0.30, 0.42, 0.17)) * (0.75 + 0.5 * gn);
  }
  // piso tátil direcional (ruas inteiras, calçada larga): faixa amarela de 40 cm com frisos
  float tc = width * 0.55;
  if (hS > 0.82 && width > 2.2 && abs(R - tc) < 0.2) {
    float rb = 1.0 - smoothstep(0.012, 0.025, abs(fract((R - tc) / 0.08) - 0.5) * 0.08);
    col = pvLin(vec3(0.86, 0.68, 0.12)) * (1.0 - 0.25 * rb * pvFine(q, 0.08));
  }
  // caixa de registro (água) perto do alinhamento
  if (hL > 0.6 && hL < 0.85 && width > 1.5) {
    float bx = pvBox(vec2(ls, R), vec2(1.2, width - 0.7), vec2(1.6, width - 0.3));
    float bi = pvBox(vec2(ls, R), vec2(1.24, width - 0.66), vec2(1.56, width - 0.34));
    col = mix(col, pvLin(vec3(0.55, 0.54, 0.5)), bx);
    col = mix(col, pvLin(vec3(0.22, 0.21, 0.2)), bi);
  }
  // sujeira/desgaste: manchas largas e o canto junto ao meio-fio e ao muro um pouco mais escuros
  col *= 0.86 + 0.14 * pvN(vPXY * 0.35 + seed * 10.0);
  col *= mix(0.9, 1.0, smoothstep(0.0, 0.35, R)) * mix(0.92, 1.0, smoothstep(0.0, 0.3, -Wd));
  // rampas
  if (drop > 0.02) { // carro: concreto ranhurado (frisos paralelos ao meio-fio, antiderrapante)
    float gr = 1.0 - smoothstep(0.01, 0.02, abs(fract(R / 0.07) - 0.5) * 0.07);
    vec3 rc = pvBase * pvLin(vec3(0.9)) * (1.0 - 0.3 * gr * pvFine(q, 0.07));
    col = mix(col, rc, smoothstep(0.1, 0.5, drop) * (1.0 - smoothstep(1.2, 1.5, R)));
  } else if (drop < -0.02) { // pedestre: concreto e piso tátil de alerta (bolinhas) no pé da rampa
    vec3 rc = pvBase * pvLin(vec3(0.95));
    vec2 dq = fract(q / 0.05) - 0.5;
    float dot1 = 1.0 - smoothstep(0.22, 0.3, length(dq));
    vec3 ac = pvLin(vec3(0.78, 0.25, 0.16)) * (1.0 - 0.25 * dot1 * pvFine(q, 0.05));
    rc = R > 0.15 && R < 0.55 ? ac : rc;
    col = mix(col, rc, smoothstep(0.1, 0.5, -drop) * (1.0 - smoothstep(1.3, 1.6, R)));
  }
  diffuseColor.rgb = col;
}`;

/** Aplica os pisos variados num material de calçada (texturedMaterial('sidewalk', …)). */
export function pavedMaterial(m) {
  const mean = textureMean('sidewalk');
  const uMean = { value: new THREE.Color(mean.r, mean.g, mean.b) };
  m.normalScale.set(0.3, 0.3); // a foto tem juntas próprias: no relevo só um toque
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPaveMean = uMean;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', VERT_HEAD).replace('#include <begin_vertex>', VERT_BODY);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', FRAG_HEAD).replace('#include <map_fragment>', FRAG_MAP);
  };
  m.customProgramCacheKey = () => 'pave-v1';
  return m;
}
