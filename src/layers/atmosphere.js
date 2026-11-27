// Atmosfera física: o céu é calculado por espalhamento da luz do sol no ar (Rayleigh = azul, aerossóis/Mie =
// névoa clara e brilho em volta do sol, ozônio). O resultado vai para uma tabela (textura) usada pelo céu e
// pela perspectiva atmosférica de todos os materiais; a cor da luz do sol e da luz do céu saem da mesma conta.
// Nuvens com luz do sol filtrada, luz do céu e borda prateada; cirros no alto; sombra das nuvens no chão.
//
// A extensão dos shaders é instalada uma vez em todos os materiais padrão; as camadas só mudam uniforms,
// então ligar/desligar não recompila nada.

import * as THREE from 'three';

const lin = (hex) => new THREE.Color(hex); // Color já guarda em linear

// ------------------------------------------------------------ modelo físico (unidades: metros)
const R0 = 6360e3, RA = 6460e3, HR = 8000, HM = 1200, HAZE = 6; // HAZE: aerossóis de cidade (névoa leve)
const BR = [5.802e-6, 13.558e-6, 33.1e-6], BMS = 3.996e-6 * HAZE, BME = 4.4e-6 * HAZE, BO = [0.65e-6, 1.881e-6, 0.085e-6];
const MSK = 1.6, SKY_GAIN = 1.5; // espalhamento múltiplo (aproximado, isotrópico) e exposição do céu
const LW = 128, LH = 48;     // tabela do céu: azimute × elevação (só acima do horizonte, mais linhas perto dele)
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const FILL = 2.5;            // luz do céu + luz rebatida pela cidade (o céu sozinho deixaria a sombra preta demais)

// profundidade óptica [Rayleigh, Mie, ozônio] de p até o topo na direção s; false se o chão tapa
function depthToTop(px, py, pz, sx, sy, sz, out) {
  const r2 = px * px + py * py + pz * pz, b = px * sx + py * sy + pz * sz;
  if (b < 0 && b * b - (r2 - R0 * R0) > 0) return false;
  const t = -b + Math.sqrt(Math.max(0, b * b - (r2 - RA * RA)));
  out[0] = out[1] = out[2] = 0;
  const n = 8;
  for (let i = 0; i < n; i++) {
    const t0 = t * (i / n) ** 2, t1 = t * ((i + 1) / n) ** 2, tt = (t0 + t1) / 2, ds = t1 - t0;
    const h = Math.hypot(px + sx * tt, py + sy * tt, pz + sz * tt) - R0;
    out[0] += Math.exp(-h / HR) * ds; out[1] += Math.exp(-h / HM) * ds; out[2] += Math.max(0, 1 - Math.abs(h - 25000) / 15000) * ds;
  }
  return true;
}

// tabela do céu para um observador na altitude hc (m) com o sol na direção s; radiância para sol de intensidade 1
function buildSky(s, hc) {
  const data = new Float32Array(LW * LH * 4);
  const oy = R0 + Math.max(0, hc), ods = [0, 0, 0];
  const eSky = [0, 0, 0]; let wSum = 0;
  const N = 24, dv = 1 / (LH - 1), g = 0.8;
  for (let j = 0; j < LH; j++) {
    const v = j * dv, el = v * v * Math.PI / 2, ce = Math.cos(el), se = Math.sin(el);
    const lo = Math.max(0, v - dv / 2), hi = Math.min(1, v + dv / 2);
    const w = (hi * hi - lo * lo) * Math.PI / 2 * ce * se; // dω·cosθ (por coluna)
    for (let i = 0; i < LW; i++) {
      const az = ((i + 0.5) / LW - 0.5) * 2 * Math.PI;
      const dx = ce * Math.cos(az), dy = se, dz = ce * Math.sin(az);
      const b = oy * dy, tMax = -b + Math.sqrt(b * b - (oy * oy - RA * RA));
      const mu = dx * s.x + dy * s.y + dz * s.z;
      const phR = 3 / (16 * Math.PI) * (1 + mu * mu);
      const phM = 3 / (8 * Math.PI) * (1 - g * g) * (1 + mu * mu) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
      let vR = 0, vM = 0, vO = 0, L0 = 0, L1 = 0, L2 = 0;
      for (let k = 0; k < N; k++) {
        const t0 = tMax * (k / N) ** 2, t1 = tMax * ((k + 1) / N) ** 2, t = (t0 + t1) / 2, ds = t1 - t0;
        const px = dx * t, py = oy + dy * t, pz = dz * t;
        const h = Math.hypot(px, py, pz) - R0;
        const rR = Math.exp(-h / HR), rM = Math.exp(-h / HM), rO = Math.max(0, 1 - Math.abs(h - 25000) / 15000);
        const aR = vR + rR * ds / 2, aM = vM + rM * ds / 2, aO = vO + rO * ds / 2;
        vR += rR * ds; vM += rM * ds; vO += rO * ds;
        if (!depthToTop(px, py, pz, s.x, s.y, s.z, ods)) continue;
        const dR = aR + ods[0], m = BME * (aM + ods[1]), dO = aO + ods[2];
        // luz que chega direto do sol (com a fase de cada partícula) + luz que já espalhou antes (isotrópica)
        const iso = MSK / (4 * Math.PI), ms = Math.exp(-(BR[1] * ods[0] + BME * ods[1]));
        const scR = rR * phR, scM = BMS * rM * phM, isoR = rR * iso * ms, isoM = BMS * rM * iso * ms;
        L0 += Math.exp(-(BR[0] * dR + m + BO[0] * dO)) * (BR[0] * scR + scM) * ds + Math.exp(-(BR[0] * aR + BME * aM)) * (BR[0] * isoR + isoM) * ds;
        L1 += Math.exp(-(BR[1] * dR + m + BO[1] * dO)) * (BR[1] * scR + scM) * ds + Math.exp(-(BR[1] * aR + BME * aM)) * (BR[1] * isoR + isoM) * ds;
        L2 += Math.exp(-(BR[2] * dR + m + BO[2] * dO)) * (BR[2] * scR + scM) * ds + Math.exp(-(BR[2] * aR + BME * aM)) * (BR[2] * isoR + isoM) * ds;
      }
      const o = (j * LW + i) * 4;
      L0 *= SKY_GAIN; L1 *= SKY_GAIN; L2 *= SKY_GAIN;
      data[o] = L0; data[o + 1] = L1; data[o + 2] = L2; data[o + 3] = 1;
      eSky[0] += L0 * w; eSky[1] += L1 * w; eSky[2] += L2 * w; wSum += w;
    }
  }
  for (let c = 0; c < 3; c++) eSky[c] *= Math.PI / wSum; // irradiância do céu num plano horizontal
  const od = [0, 0, 0];
  const lit = depthToTop(0, oy, 0, s.x, s.y, s.z, od);
  const T = [0, 1, 2].map((c) => (lit ? Math.exp(-(BR[c] * od[0] + BME * od[1] + BO[c] * od[2])) : 0));
  return { data, eSky, T };
}

export const atmo = {
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uTime: { value: 0 },
  uCloudCover: { value: 0.42 },
  uCloudY: { value: 1500 },
  uCloudShadow: { value: 0 },   // força da sombra das nuvens (0 = desligada)
  uAtmoFog: { value: 0 },       // 1 = perspectiva atmosférica, 0 = neblina simples
  uFogBase: { value: 0 },       // chão perto da câmera
  uFogFar: { value: 12000 },
  uSkyOn: { value: 0 },
  uHorizon: { value: lin('#dde7ef') },
  uZenith: { value: lin('#7aa6d6') },
  uSkyLUT: { value: null },
  uSunTint: { value: new THREE.Vector3(1, 1, 1) },        // radiância de uma superfície branca ao sol
  uSkyAmb: { value: new THREE.Vector3(0.4, 0.45, 0.55) }, // idem, só com a luz do céu
};
{
  const t = new THREE.DataTexture(new Uint16Array(LW * LH * 4), LW, LH, THREE.RGBAFormat, THREE.HalfFloatType);
  t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  atmo.uSkyLUT.value = t;
}

const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform float uTime, uCloudCover, uCloudY, uCloudShadow, uAtmoFog, uFogBase, uFogFar, uSkyOn;
uniform vec3 uHorizon, uZenith, uSunTint, uSkyAmb;
uniform sampler2D uSkyLUT;

float aHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float aNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(aHash(i), aHash(i + vec2(1, 0)), u.x), mix(aHash(i + vec2(0, 1)), aHash(i + vec2(1, 1)), u.x), u.y);
}
float aFbm(vec2 p) {
  float s = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { s += a * aNoise(p); p = m * p; a *= 0.5; }
  return s;
}
// densidade das nuvens na camada horizontal (coordenadas do mundo, m); vento ~10 m/s; forma torcida (domain warp)
float aCloud(vec2 xz) {
  vec2 p = xz / 2600.0 + vec2(uTime * 0.0040, uTime * 0.0016);
  vec2 w = vec2(aNoise(p * 0.6 + 3.1), aNoise(p * 0.6 + 7.7)) - 0.5;
  float n = aFbm(p + w * 0.9);
  float c = 1.0 - uCloudCover;
  return smoothstep(c, c + 0.2, n);
}
vec3 aSkyLUT(vec3 rd) {
  float el = asin(clamp(rd.y, 0.0, 1.0));
  float v = sqrt(el / 1.5707963) * ${f((LH - 1) / LH)} + ${f(0.5 / LH)};
  return texture2D(uSkyLUT, vec2(atan(rd.z, rd.x) * 0.15915494 + 0.5, v)).rgb;
}
// cor do céu numa direção (linear), sem nuvens nem disco do sol; abaixo do horizonte = névoa do horizonte
vec3 aSky(vec3 rd) {
  if (uSkyOn < 0.5) return mix(uHorizon, uZenith, smoothstep(0.0, 0.5, rd.y));
  return aSkyLUT(rd) * mix(1.0, 0.82, smoothstep(0.0, -0.25, rd.y));
}
// profundidade óptica de um raio que sai da altura h com inclinação k, numa camada de escala H
float aOD(float h, float k, float d, float H) {
  float kk = k / H;
  return exp(-h / H) * (abs(kk) > 1e-8 ? (1.0 - exp(-d * kk)) / kk : d);
}
// perspectiva atmosférica física: o objeto perde cor (azul primeiro) e ganha a luz do céu daquela direção
vec3 aAerial(vec3 col, vec3 ro, vec3 rd, float dist) {
  const vec3 BRv = vec3(${BR.map(f).join(', ')});
  const float BMv = ${f(BME)};
  float h = max(ro.y - uFogBase, 0.0);
  vec3 T = exp(-(BRv * aOD(h, rd.y, dist, ${f(HR)}) + BMv * aOD(h, rd.y, dist, ${f(HM)})));
  vec3 Tinf = rd.y > 1e-4 ? exp(-(BRv * exp(-h / ${f(HR)}) * ${f(HR)} + BMv * exp(-h / ${f(HM)}) * ${f(HM)}) / rd.y) : vec3(0.0);
  vec3 sky = aSky(rd);
  vec3 c = col * T + sky * clamp((1.0 - T) / max(1.0 - Tinf, vec3(1e-3)), 0.0, 1.0);
  return mix(c, sky, smoothstep(uFogFar * 0.55, uFogFar, dist)); // borda do mundo some no céu
}
`;

// ------------------------------------------------------------ sombra do sol em duas cascatas
// Luz direcional 0 = sol (ilumina; mapa de sombra da área grande). Luz 1 = só mapa de sombra fino em volta
// da câmera (intensidade 0). Cada ponto usa o mapa fino quando está dentro dele, com transição na borda.
const SUN_SHADOW = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
float aSunShadow() {
  DirectionalLightShadow s0 = directionalLightShadows[ 0 ];
  float far = getShadow( directionalShadowMap[ 0 ], s0.shadowMapSize, s0.shadowIntensity, s0.shadowBias, s0.shadowRadius, vDirectionalShadowCoord[ 0 ] );
  float r = far;
  #if NUM_DIR_LIGHT_SHADOWS > 1
  vec3 c = vDirectionalShadowCoord[ 1 ].xyz / vDirectionalShadowCoord[ 1 ].w;
  vec2 e = min( c.xy, 1.0 - c.xy );
  float w = smoothstep( 0.0, 0.08, min( e.x, e.y ) );
  if ( w > 0.0 && c.z <= 1.0 && c.z >= 0.0 ) {
    DirectionalLightShadow s1 = directionalLightShadows[ 1 ];
    float nearS = getShadow( directionalShadowMap[ 1 ], s1.shadowMapSize, s1.shadowIntensity, s1.shadowBias, s1.shadowRadius, vDirectionalShadowCoord[ 1 ] );
    r = mix( far, nearS, w );
  }
  #endif
  return r;
}
#endif
`;
const LB = THREE.ShaderChunk.lights_fragment_begin;
const dirA = LB.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
const dirB = LB.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )');
if (dirA < 0 || dirB < dirA) throw new Error('lights_fragment_begin mudou nesta versão do three');
const LIGHTS_BEGIN = LB.slice(0, dirA) + /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )
  getDirectionalLightInfo( directionalLights[ 0 ], directLight );
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  if ( directLight.visible && receiveShadow ) directLight.color *= aSunShadow();
  #endif
  directLight.color *= aCloudShadow();
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#endif

` + LB.slice(dirB);

// ------------------------------------------------------------ extensão dos materiais padrão
const baseHook = THREE.Material.prototype.onBeforeCompile;
THREE.Material.prototype.onBeforeCompile = function (shader, renderer) {
  baseHook.call(this, shader, renderer);
  if (!shader.fragmentShader.includes('#include <fog_fragment>') || !shader.vertexShader.includes('#include <fog_vertex>')) return;
  Object.assign(shader.uniforms, atmo);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vAtmoWP;')
    .replace('#include <fog_vertex>', `#include <fog_vertex>
#ifdef USE_INSTANCING
  vAtmoWP = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vAtmoWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vAtmoWP;\n${GLSL}
float aCloudShadow() {
  if (uCloudShadow <= 0.0) return 1.0;
  float t = (uCloudY - vAtmoWP.y) / max(uSunDir.y, 0.1);
  return 1.0 - uCloudShadow * aCloud(vAtmoWP.xz + uSunDir.xz * t);
}`)
    // sombra do sol em cascata (perto: mapa fino; longe: mapa grosso) + sombra das nuvens (só a luz do sol)
    .replace('#include <shadowmap_pars_fragment>', '#include <shadowmap_pars_fragment>\n' + SUN_SHADOW)
    .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN)
    // neblina antes do tone mapping, na mesma cor do céu daquela direção
    .replace('#include <tonemapping_fragment>', `#ifdef USE_FOG
{
  vec3 rd = vAtmoWP - cameraPosition; float dist = length(rd); rd /= max(dist, 1e-3);
  if (uAtmoFog > 0.5) gl_FragColor.rgb = aAerial(gl_FragColor.rgb, cameraPosition, rd, dist);
  else gl_FragColor.rgb = mix(gl_FragColor.rgb, uHorizon, smoothstep(fogNear, fogFar, dist));
}
#endif
#include <tonemapping_fragment>`)
    .replace('#include <fog_fragment>', '');
};

// ------------------------------------------------------------ cúpula do céu
export function makeSkyMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: atmo,
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vDir;\n${GLSL}
float aHG(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
void main() {
  vec3 rd = normalize(vDir);
  vec3 col = aSky(rd);
  if (uSkyOn > 0.5) {
    float sd = dot(rd, uSunDir);
    // disco do sol (~0,5°) com escurecimento da borda
    float disk = smoothstep(0.99990, 0.99994, sd);
    if (disk > 0.0) {
      float r = clamp((1.0 - sd) / (1.0 - 0.99990), 0.0, 1.0);
      col += uSunTint * 40.0 * disk * (1.0 - 0.55 * (1.0 - sqrt(1.0 - r)));
    }
    if (rd.y > 0.0 && cameraPosition.y < uCloudY) {
      vec3 hz = aSkyLUT(vec3(rd.x, 0.0, rd.z));
      // cirros: véu alto e fibroso, mais fino que as nuvens baixas
      {
        float t = (uCloudY + 6500.0 - cameraPosition.y) / max(rd.y, 0.02);
        vec2 p = (cameraPosition.xz + rd.xz * t) * mat2(0.8, -0.6, 0.6, 0.8);
        vec2 q = vec2(p.x / 7000.0, p.y / 4200.0) + vec2(uTime * 0.0012, 0.0);
        q += (vec2(aFbm(q * 0.5 + 5.3), aFbm(q * 0.5 + 1.7)) - 0.5) * 1.6;
        float n = aFbm(q * mat2(0.6, 0.8, -0.8, 0.6) + 9.1);
        float ci = smoothstep(0.56, 0.9, n) * 0.32 * exp(-t / 60000.0);
        vec3 cc = uSunTint * (0.55 + 1.4 * aHG(sd, 0.7)) + uSkyAmb * 0.5;
        col = mix(col, mix(cc, hz, 1.0 - exp(-t / 40000.0)), ci);
      }
      float t = (uCloudY - cameraPosition.y) / max(rd.y, 0.015);
      vec2 p = cameraPosition.xz + rd.xz * t;
      float d = aCloud(p);
      if (d > 0.001) {
        // luz do sol que atravessa a nuvem (Beer + "powder"), luz do céu por cima, borda prateada contra o sol
        vec2 s2 = normalize(uSunDir.xz + 1e-4);
        float od = aCloud(p + s2 * 160.0) * 1.6 + aCloud(p + s2 * 480.0) * 1.2 + d * 0.8;
        float beer = exp(-od), powder = 1.0 - exp(-d * 5.0);
        float ph = mix(aHG(sd, 0.6), aHG(sd, -0.25), 0.4) * 12.566371;
        vec3 cc = uSunTint * beer * (0.55 + 0.45 * powder) * (0.6 + 0.5 * ph) + uSkyAmb * (1.1 - 0.45 * d);
        cc = mix(cc, hz, 1.0 - exp(-t / 28000.0));                // nuvens longe ficam na cor do horizonte
        col = mix(col, cc, d * 0.97 * smoothstep(0.0, 0.06, rd.y));
      }
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}

// ------------------------------------------------------------ camadas
// O céu físico também acerta a cor das luzes: sol filtrado pelo ar e luz azulada do céu, na mesma conta.
let skyState = null;
function applyPhysicalSky(ctx, force) {
  const { sunDir, camera, sun, hemi } = ctx;
  const alt = Math.round(Math.max(0, camera.position.y) / 400) * 400;
  const s = skyState;
  if (!force && s.alt === alt && s.sun.equals(sunDir)) return;
  s.alt = alt; s.sun.copy(sunDir);
  const { data, eSky, T } = buildSky(sunDir, alt);
  const k = s.sunE / Math.max(lum(T), 1e-4);         // sol na mesma claridade de antes, cor física
  const tex = atmo.uSkyLUT.value;
  for (let i = 0; i < data.length; i++) tex.image.data[i] = THREE.DataUtils.toHalfFloat(i % 4 === 3 ? 1 : data[i] * k);
  tex.needsUpdate = true;
  const hz = [0, 0, 0];
  for (let i = 0; i < LW; i++) for (let c = 0; c < 3; c++) hz[c] += data[i * 4 + c] * k / LW;
  atmo.uHorizon.value = new THREE.Color().setRGB(hz[0], hz[1], hz[2], THREE.LinearSRGBColorSpace);
  const m = Math.max(...T, 1e-4);
  sun.color.setRGB(T[0] / m, T[1] / m, T[2] / m, THREE.LinearSRGBColorSpace);
  sun.intensity = k * m;
  // céu azul + luz rebatida pela cidade (quase neutra): só parte do azul sobra na sombra
  const eL = lum(eSky), E = eSky.map((c) => (c * 0.45 + eL * 0.55) * k * FILL), lE = lum(E);
  hemi.intensity = lE;
  hemi.color.setRGB(E[0] / lE, E[1] / lE, E[2] / lE, THREE.LinearSRGBColorSpace);
  // chão devolve sol + céu com albedo baixo, puxado para o tom da luz do sol
  const sunH = Math.max(sunDir.y, 0) * k, G = [0, 1, 2].map((c) => (T[c] * sunH + eSky[c] * k) * 0.22 / lE);
  hemi.groundColor.setRGB(G[0], G[1], G[2], THREE.LinearSRGBColorSpace);
  atmo.uSunTint.value.set(T[0], T[1], T[2]).multiplyScalar(k / Math.PI);
  atmo.uSkyAmb.value.set(E[0], E[1], E[2]).multiplyScalar(1 / Math.PI);
}

export const skyLayer = {
  id: 'sky', group: 'Atmosfera', name: 'Céu físico', desc: 'céu calculado pela luz do sol espalhada no ar: azul no alto, claro no horizonte, brilho em volta do sol; nuvens iluminadas e cirros; a cor do sol e da luz do céu seguem a mesma conta',
  enable: (ctx) => {
    const { sun, hemi } = ctx;
    skyState = {
      alt: -1, sun: new THREE.Vector3(), sunE: sun.intensity,
      saved: { sc: sun.color.clone(), si: sun.intensity, hc: hemi.color.clone(), hg: hemi.groundColor.clone(), hi: hemi.intensity },
    };
    atmo.uSkyOn.value = 1;
    applyPhysicalSky(ctx, true);
  },
  update: (ctx) => { if (skyState) applyPhysicalSky(ctx, false); },
  disable: (ctx) => {
    atmo.uSkyOn.value = 0; atmo.uHorizon.value = lin('#dde7ef'); atmo.uZenith.value = lin('#7aa6d6');
    if (!skyState) return;
    const { sun, hemi } = ctx, v = skyState.saved;
    sun.color.copy(v.sc); sun.intensity = v.si; hemi.color.copy(v.hc); hemi.groundColor.copy(v.hg); hemi.intensity = v.hi;
    skyState = null;
  },
};
export const fogLayer = {
  id: 'aerial', group: 'Atmosfera', name: 'Perspectiva atmosférica', desc: 'o ar entre você e o objeto apaga as cores (o azul some primeiro) e acrescenta a cor do céu; mais densa perto do chão',
  enable: () => { atmo.uAtmoFog.value = 1; },
  disable: () => { atmo.uAtmoFog.value = 0; },
};
export const cloudShadowLayer = {
  id: 'cloudShadow', group: 'Atmosfera', name: 'Sombra das nuvens', desc: 'manchas de sombra que passam pela cidade, alinhadas com as nuvens do céu',
  enable: () => { atmo.uCloudShadow.value = 0.6; },
  disable: () => { atmo.uCloudShadow.value = 0; },
};
