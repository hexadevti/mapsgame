// Atmosfera física: o céu é calculado por espalhamento da luz do sol no ar (Rayleigh = azul, aerossóis/Mie =
// névoa clara e brilho em volta do sol, ozônio). O resultado vai para uma tabela (textura) usada pelo céu e
// pela perspectiva atmosférica de todos os materiais; a cor da luz do sol e da luz do céu saem da mesma conta.
// Nuvens com luz do sol filtrada, luz do céu e borda prateada; cirros no alto; sombra das nuvens no chão.
//
// A extensão dos shaders é instalada uma vez em todos os materiais padrão; as camadas só mudam uniforms,
// então ligar/desligar não recompila nada.

import * as THREE from 'three';
import { LW, LH, lum, buildSky, BR, BME, HR, HM } from './sky-lut.js';

const lin = (hex) => new THREE.Color(hex); // Color já guarda em linear

// ------------------------------------------------------------ modelo físico: ver sky-lut.js
const FILL = 2.5;            // luz do céu + luz rebatida pela cidade (o céu sozinho deixaria a sombra preta demais)


export const atmo = {
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uTime: { value: 0 },
  uCloudCover: { value: 0.42 },
  uCloudOff: { value: new THREE.Vector2() }, // deslocamento das nuvens pelo vento (m)
  uCloudEvo: { value: 0 },      // fase da mudança de forma das nuvens
  uWind: { value: new THREE.Vector2() },     // vento (m/s, x/z)
  uOvercast: { value: 0 },      // céu fechado: 0 = nuvens soltas, 1 = encoberto (luz do sol bloqueada, céu cinza)
  uRain: { value: 0 },          // força da chuva (0 a 1)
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
  uReflect: { value: 0 },       // reflexos em vidro e água (0 = desligados)
  uNight: { value: 0 },         // 0 = dia, 1 = noite fechada (estrelas, sem lua)
  uLamp: { value: 0 },          // janelas: 0 de dia, sobe no pôr do sol
  uWin: { value: 0 },           // camada "Janelas à noite"
  uPaint: { value: 1 },         // brilho da lataria (painel de trânsito)
  // luzes dos veículos mais perto da câmera (life.js, VehView.lights), só à noite: até VL_MAX luzes, cada uma com
  // posição e alcance (uVP), direção do facho e o tipo dele — 1 + meia distância entre os faróis = farol, −(1 + meia distância entre as lanternas) traseira, 0 sem facho (uVD), cor do facho (uVC) e a seta (uVO: cor e, em w, o deslocamento da lâmpada dela para o lado, ao longo de rt; 0 = apagada)
  uVN: { value: 0 },
  uVP: { value: new Float32Array(120 * 4) }, uVD: { value: new Float32Array(120 * 4) },
  uVC: { value: new Float32Array(120 * 3) }, uVO: { value: new Float32Array(120 * 4) },
  // seta lateral acesa do veículo da luz i (só nas luzes da frente): xyz = posição da lâmpada; w = força relativa,
  // com o sinal dizendo para que lado ela aponta (> 0 = +rt, < 0 = −rt); 0 = apagada
  uVS: { value: new Float32Array(120 * 4) },
  // postes acesos mais perto da câmera (lighting.js): até SL_MAX, xyz = vidro da luminária; a luz só desce
  uSLN: { value: 0 }, uSLP: { value: new Float32Array(32 * 3) }, uSLC: { value: new THREE.Vector3() },
};
export const SL_MAX = 32;
export const VL_MAX = 120;
// postes (layers/lighting.js): força e distância, do painel de trânsito
export const SLP = { I: 100, near: 260 };
{
  const t = new THREE.DataTexture(new Uint16Array(LW * LH * 4), LW, LH, THREE.RGBAFormat, THREE.HalfFloatType);
  t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  atmo.uSkyLUT.value = t;
}

const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec2 uCloudOff;
uniform float uCloudEvo, uRain;
uniform float uTime, uCloudCover, uCloudY, uCloudShadow, uAtmoFog, uFogBase, uFogFar, uSkyOn, uReflect, uNight, uLamp, uWin, uPaint;
uniform vec3 uHorizon, uZenith, uSunTint, uSkyAmb;
uniform sampler2D uSkyLUT;

float aHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
// hash dos nós da grade: coordenadas inteiras dobradas em 289 e multiplicadores pequenos, para que o mesmo nó dê
// exatamente o mesmo valor visto de células vizinhas mesmo longe da origem (senão o ruído racha em emendas retas)
float aHashL(vec2 i) { i = mod(i, 289.0); vec3 p3 = fract(i.xyx * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float aNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(aHashL(i), aHashL(i + vec2(1, 0)), u.x), mix(aHashL(i + vec2(0, 1)), aHashL(i + vec2(1, 1)), u.x), u.y);
}
float aFbm(vec2 p) {
  float s = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { s += a * aNoise(p); p = m * p; a *= 0.5; }
  return s;
}
// densidade das nuvens na camada horizontal (coordenadas do mundo, m); o vento leva o campo (uCloudOff) e a
// torção (domain warp) muda devagar com o tempo (uCloudEvo): as nuvens se deslocam e mudam de forma
float aCloud(vec2 xz) {
  if (uCloudCover <= 0.0) return 0.0; // camada "Nuvens" desligada: nem o ruído é calculado
  vec2 p = (xz - uCloudOff) / 2600.0;
  vec2 w = vec2(aNoise(p * 0.6 + 3.1 + uCloudEvo), aNoise(p * 0.6 + 7.7 - uCloudEvo * 0.8)) - 0.5;
  float c = 1.0 - uCloudCover;
  // o mesmo fbm de aFbm, oitava a oitava, parando quando o resultado já está decidido: o que falta somar é
  // < 2a (ruído em [0,1]); abaixo do limiar mesmo com tudo → 0, acima do topo → 1. Mesmo resultado, bem
  // menos ruído com pouca nuvem (céu limpo para quase todo pixel em 1-2 oitavas)
  vec2 q = p + w * 0.9;
  float n = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) {
    n += a * aNoise(q); q = m * q; a *= 0.5;
    if (n + 2.0 * a < c) return 0.0;
    if (n >= c + 0.2) return 1.0;
  }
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
  c = mix(c, uHorizon, (1.0 - exp(-dist * uRain / 3500.0)) * 0.85);  // chuva: cortina cinza que fecha a distância
  return mix(c, sky, smoothstep(uFogFar * 0.55, uFogFar, dist)); // borda do mundo some no céu
}
// o que um raio refletido enxerga: céu daquela direção com nuvens; para baixo (e rente ao horizonte), a cidade
vec3 aReflEnv(vec3 ro, vec3 rd) {
  vec3 hz = aSky(vec3(rd.x, 0.0, rd.z));
  vec3 gnd = mix((uSkyAmb + uSunTint * max(uSunDir.y, 0.0)) * vec3(0.24, 0.23, 0.21), hz, 0.3);
  if (rd.y <= 0.0) return gnd;
  vec3 col = aSky(rd);
  if (uSkyOn > 0.5 && ro.y < uCloudY) {
    float t = (uCloudY - ro.y) / max(rd.y, 0.02);
    float d = aCloud(ro.xz + rd.xz * t);
    vec3 cc = mix(uSunTint * 0.8 + uSkyAmb * (1.1 - 0.45 * d), hz, 1.0 - exp(-t / 28000.0));
    col = mix(col, cc, d * 0.92 * smoothstep(0.02, 0.08, rd.y));
  }
  return mix(gnd, col, smoothstep(0.0, 0.12, rd.y));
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
  #if NUM_DIR_LIGHT_SHADOWS > 2
  // luz 2 = só os veículos (refeita todo quadro, mesma caixa da luz 1): soma com a sombra fixa sem escurecer duas vezes
  vec3 cv = vDirectionalShadowCoord[ 2 ].xyz / vDirectionalShadowCoord[ 2 ].w;
  vec2 ev = min( cv.xy, 1.0 - cv.xy );
  float wv = smoothstep( 0.0, 0.08, min( ev.x, ev.y ) );
  if ( wv > 0.0 && cv.z <= 1.0 && cv.z >= 0.0 ) {
    DirectionalLightShadow s2 = directionalLightShadows[ 2 ];
    r = min( r, mix( 1.0, getShadow( directionalShadowMap[ 2 ], s2.shadowMapSize, s2.shadowIntensity, s2.shadowBias, s2.shadowRadius, vDirectionalShadowCoord[ 2 ] ), wv ) );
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
// FARÓIS, LANTERNAS, FREIO E SETAS dos veículos: o farol é um facho baixo (aberto ±20° para os lados, do chão a
// ~5 m até um pouco acima do eixo — ilumina o asfalto adiante e só a parte de baixo das paredes); lanterna, freio
// e seta, facho aberto e difuso de alcance curto. Queda com o quadrado da distância e janela suave até o alcance.
#if defined( RE_Direct )
if ( uVN > 0 || uSLN > 0 ) {
  vec3 vlN = inverseTransformDirection( geometryNormal, viewMatrix ), vlE = vec3( 0.0 );
  // POSTES: a luminária só joga luz para baixo — cheia até ~45° da vertical e borda bem suave até ~87° (nada no horizonte
  // nem para cima); queda com o quadrado da distância, alcance de 30 m
  for ( int i = 0; i < 32; i++ ) {
    if ( i >= uSLN ) break;
    vec3 d = uSLP[ i ] - vAtmoWP;
    float d2 = dot( d, d );
    if ( d2 >= 900.0 || d.y <= 0.0 ) continue;
    float il = inversesqrt( max( d2, 1e-4 ) );
    float ndl = dot( vlN, d * il ); if ( ndl <= 0.0 ) continue;
    float cv = d.y * il;
    float w = 1.0 - d2 / 900.0;
    vlE += uSLC * ( smoothstep( 0.05, 0.7, cv ) * ndl * w * w / max( d2, 4.0 ) );
  }
  for ( int i = 0; i < 120; i++ ) {
    if ( i >= uVN ) break;
    vec3 d = uVP[ i ].xyz - vAtmoWP; float d2 = dot( d, d ), r2 = uVP[ i ].w * uVP[ i ].w;
    // SETA LATERAL: lâmpada pequena no flanco, facho aberto para o lado de fora, fraco e de alcance curto (6 m)
    vec4 sv = uVS[ i ];
    if ( sv.w != 0.0 ) {
      vec3 ds = sv.xyz - vAtmoWP; float s2 = dot( ds, ds );
      if ( s2 < 36.0 ) {
        float nl = dot( vlN, ds * inversesqrt( max( s2, 1e-4 ) ) );
        vec3 sf = uVD[ i ].xyz, srt = normalize( cross( sf, vec3( 0.0, 1.0, 0.0 ) ) ), so = srt * sign( sv.w );
        vec3 sq = -ds; float qo = dot( sq, so );
        if ( nl > 0.0 && qo > 0.05 * sqrt( s2 ) ) {
          float v = sq.y / qo, h = dot( sq, sf ) / qo;
          float ps = v < -0.25 ? pow( 0.25 / -v, 1.5 ) : 1.0;
          float ws = 1.0 - s2 / 36.0;
          vlE += uVO[ i ].rgb * ( abs( sv.w ) * ( 1.0 - smoothstep( 0.7, 2.2, abs( h ) ) ) * ps * smoothstep( -4.0, -1.2, v ) * ( 1.0 - smoothstep( 0.1, 0.7, v ) ) * nl * ws * ws / max( s2, 2.0 ) );
        }
      }
    }
    if ( d2 >= r2 ) continue;
    vec3 l = d * inversesqrt( max( d2, 1e-4 ) );
    float ndl = dot( vlN, l ); if ( ndl <= 0.0 ) continue;
    vec3 e = vec3( 0.0 );
    float tp = uVD[ i ].w;
    if ( abs( tp ) > 0.5 ) {
      vec3 f = uVD[ i ].xyz, rt = normalize( cross( f, vec3( 0.0, 1.0, 0.0 ) ) ), up = cross( rt, f );
      vec3 q = -d;                                                   // da lâmpada até o ponto
      float qf = dot( q, f );
      if ( qf > 0.05 * sqrt( d2 ) ) {
        float v = dot( q, up ) / qf;                                 // tangente do ângulo para cima
        // SETA: o mesmo facho da lanterna (aberto e difuso), na direção desta luz, saindo só da lâmpada da seta que
        // pisca (uVO.w = deslocamento dela para o lado, ao longo de rt; 0 = apagada)
        if ( uVO[ i ].w != 0.0 ) {
          float hs = ( dot( q, rt ) - uVO[ i ].w ) / qf;
          float ps = v < -0.25 ? pow( 0.25 / -v, 1.5 ) : 1.0;
          e += uVO[ i ].rgb * ( 1.0 - smoothstep( 0.7, 2.2, abs( hs ) ) ) * ps * smoothstep( -4.0, -1.2, v ) * ( 1.0 - smoothstep( 0.1, 0.7, v ) );
        }
        if ( tp > 0.5 ) {
          // FAROL (facho baixo, regra ECE R112): um facho por farol (tp − 1 = meia distância
          // entre eles), cada um abre pouco — ~±9° de força cheia, some a ~±21°. LONGE: corte de cima ~1% abaixo da linha do
          // farol (o regulamento mira 25 cm abaixo a 25 m), sem luz acima da linha do farol (o corte vai de ~1,1° abaixo a ~0,6° acima, macio); de frente até ~3,5° abaixo do
          // eixo, força cheia; mais para baixo cai com (0,06/|v|)^2,5 e o chão fica quase igual de 1,5 m a ~12 m.
          // PERTO (campo próximo: a uns poucos metros o facho ainda não se formou — o refletor inteiro brilha e
          // espalha): a 1 m o facho cobre ~1 m de altura, do chão até ~35 cm acima do farol, e vai se fechando no
          // facho de longe até ~3 m
          // dois faróis, cada um com o seu facho saindo da própria lente (em ±(tp − 1) ao longo de rt): ângulo,
          // distância, queda e o lado que a superfície encara contados de cada farol — perto, duas manchas separadas,
          // cada uma nascendo do seu farol; longe, os dois se sobrepõem num facho só
          float hw = tp - 1.0;
          for ( int sl = 0; sl < 2; sl++ ) {
            vec3 qs = q - rt * ( sl == 0 ? hw : -hw );
            float qfs = dot( qs, f ), ds2 = dot( qs, qs );
            if ( qfs <= 0.05 * sqrt( ds2 ) || ds2 >= r2 ) continue;
            float nls = dot( vlN, -qs * inversesqrt( max( ds2, 1e-4 ) ) ); if ( nls <= 0.0 ) continue;
            float vs = dot( qs, up ) / qfs;
            // bordas macias perto: além do ângulo, uma faixa de ~0,2 m de penumbra (o refletor não é um ponto) — de
            // perto a borda em metros não fica fina como um recorte; longe o termo some e vale o ângulo
            float iqf = 1.0 / qfs, e0 = max( 0.16 - 0.05 * iqf, 0.06 ), e1 = 0.38 + 0.25 * iqf;
            float hl = 1.0 - smoothstep( e0, e1, abs( dot( qs, rt ) ) * iqf );
            float nf = 1.0 - smoothstep( 1.0, 3.0, qfs ), iq = iqf * iqf;
            float pv = vs < -0.06 ? pow( 0.06 / -vs, 2.5 ) : 1.0;
            pv = mix( pv, max( pv, 0.12 ), nf );
            float top = 1.0 - smoothstep( -0.02 + 0.3 * iq - 0.04 * iqf, 0.01 + 0.45 * iq + 0.06 * iqf, vs );
            float ws = 1.0 - ds2 / r2;
            vlE += uVC[ i ] * ( 0.5 * hl * pv * smoothstep( -1.6, -0.75, vs ) * top * nls * ws * ws / max( ds2, 2.0 ) );
          }
        } else {
          float h = max( abs( dot( q, rt ) ) - ( -tp - 1.0 ), 0.0 ) / qf;
          // traseira (lanterna e freio): o mesmo jeito de facho, virado para trás e bem mais aberto e difuso — sai da
          // largura das duas lanternas (−tp − 1 = meia distância entre elas) e abre ~±60° para os lados, do chão logo
          // atrás do para-choque até um pouco acima da lente, sem borda marcada
          float pv = v < -0.25 ? pow( 0.25 / -v, 1.5 ) : 1.0;
          e += uVC[ i ] * ( 1.0 - smoothstep( 0.7, 2.2, abs( h ) ) ) * pv * smoothstep( -4.0, -1.2, v ) * ( 1.0 - smoothstep( 0.1, 0.7, v ) );
        }
      }
    }
    float w = 1.0 - d2 / r2;
    vlE += e * ( ndl * w * w / max( d2, 2.0 ) );                     // sem ponto estourado colado na lâmpada
  }
  reflectedLight.directDiffuse += vlE * BRDF_Lambert( material.diffuseColor );
}
#endif

` + LB.slice(dirB);

// ------------------------------------------------------------ reflexos (vidro das janelas e água)
// Para cada ponto de vidro ou água sai um raio refletido (vista espelhada na normal) que consulta o céu físico,
// as nuvens e o disco do sol; a parte refletida segue Fresnel (pouco de frente, muito em ângulo rasante) e o
// brilho do sol só aparece onde o ponto está de fato ao sol (mapa de sombra + sombra das nuvens).
// Janelas (só à noite): grade por andar/vão que vem da malha (engine/worker.js), na medida de cada parede; cada vidro tem uma inclinação mínima própria,
// por isso o reflexo "quebra" de janela em janela. À noite parte delas acende.
// Água: reconhecida pela cor pintada; ondulação leve na normal.
const REFLECT = /* glsl */ `
#ifdef A_PAINT
// LATARIA dos veículos (life.js, parked.js): verniz brilhante por cima da cor — reflete o céu, as nuvens e o chão
// pela regra de Fresnel (pouco de frente, quase espelho em ângulo rasante), mais o brilho do sol (só onde bate
// sol) e, à noite, o ponto de luz dos postes mais perto. A_PAINT = força (lataria 1, vidro e acabamento menos).
{
  vec3 pV = vAtmoWP - cameraPosition; pV /= max(length(pV), 1e-3);
  vec3 pN = normalize(inverseTransformDirection(normal, viewMatrix));
  vec3 R = reflect(pV, pN);
  float kp = float(A_PAINT), pm = step(0.75, kp);   // pm: lataria (verniz forte, quase espelho); o resto, verniz leve
  kp *= uPaint;
  #ifdef A_PAINT_K
  kp *= vPaintK;   // caixa de roda e assoalho: sem verniz (life.js, paintMask)
  #endif
  float f0 = mix(0.16, 0.34, pm), fres = f0 + (1.0 - f0) * pow(1.0 - clamp(dot(-pV, pN), 0.0, 1.0), mix(4.0, 3.0, pm));
  float lit = step(0.0, dot(pN, uSunDir)) * aCloudShadow();
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  if (lit > 0.0 && receiveShadow) lit *= aSunShadow();
  #endif
  float sd = max(dot(R, uSunDir), 0.0);
  vec3 spec = uSunTint * lit * (pow(sd, 1500.0) * 60.0 + pow(sd, 120.0) * 1.5 + pow(sd, 12.0) * 0.12);
  for (int i = 0; i < 8; i++) {
    if (i >= uSLN) break;
    vec3 dl = uSLP[i] - vAtmoWP; float l2 = dot(dl, dl);
    if (l2 > 900.0) continue;
    float sl = max(dot(R, dl * inversesqrt(l2)), 0.0);
    spec += uSLC * (pow(sl, 600.0) * 6.0 + pow(sl, 40.0) * 0.15) / max(l2, 4.0);
  }
  gl_FragColor.rgb = mix(gl_FragColor.rgb, aReflEnv(vAtmoWP, R), min(fres * kp, 0.97)) + spec * (0.5 + 0.5 * fres) * kp * (1.0 + pm);
}
#endif
#ifdef A_WINDOWS
// camada "Arquitetura procedural": vArc = [largura da janela no vão, base, topo (frações do andar), código].
// De dia o vidro, a moldura, a porta e a linha de laje são pintados aqui, na mesma grade vWin das luzes da noite.
if (vArc.x > 0.0) {
  vec3 dN = normalize(inverseTransformDirection(normal, viewMatrix));
  if (abs(dN.y) < 0.4) {
    vec2 uv = vWin.xy, fw = fwidth(uv), cell = floor(uv), fr = uv - cell;
    float lod = clamp(max(fw.x, fw.y) * 3.0 - 0.2, 0.0, 1.0);
    float cf = floor(vArc.w), tone = fract(vArc.w);
    float bSlab = mod(cf, 2.0), bSplit = mod(floor(cf * 0.5), 2.0), bFrame = mod(floor(cf * 0.25), 2.0), bDoor = step(7.5, cf);
    vec2 lo = vec2(0.5 - vArc.x * 0.5, vArc.y), hi = vec2(0.5 + vArc.x * 0.5, vArc.z);
    vec3 lgt = gl_FragColor.rgb / max(diffuseColor.rgb, vec3(0.04));
    float nr = 1.0 - lod;
    // linha de laje entre andares
    if (bSlab > 0.5 && vWin.y > 1.0) gl_FragColor.rgb *= 1.0 - 0.2 * nr * smoothstep(0.93 - fw.y, 0.93 + fw.y, fr.y);
    // moldura clara em volta do vão
    if (bFrame > 0.5) {
      vec2 fd = vec2(0.035, 0.045);
      vec2 mf = smoothstep(lo - fd - fw, lo - fd + fw, fr) * (1.0 - smoothstep(hi + fd - fw, hi + fd + fw, fr));
      gl_FragColor.rgb = mix(gl_FragColor.rgb, lgt * vec3(0.80, 0.79, 0.76), mf.x * mf.y * nr);
    }
    vec2 m2 = smoothstep(lo - fw, lo + fw, fr) * (1.0 - smoothstep(hi - fw, hi + fw, fr));
    float win = mix(m2.x * m2.y, (hi.x - lo.x) * (hi.y - max(lo.y, 0.0)), lod);
    if (win > 0.0) {
      vec2 id = cell + vWin.z * vec2(57.0, 113.0) + floor(dN.xz * 4.0 + 0.5) * 31.0;
      float h1 = aHash(id), h2 = aHash(id + 13.1);
      vec3 gcol;
      if (bDoor > 0.5) {
        vec3 hue = 0.5 + 0.5 * cos(6.2832 * (aHash(vec2(vWin.z * 91.0, cell.x)) + vec3(0.0, 0.33, 0.67)));
        gcol = lgt * (tone < 0.5 ? mix(vec3(0.16, 0.11, 0.08), hue * 0.45, 0.6) : vec3(tone * 0.8));
        if (tone >= 0.5) gcol *= 1.0 - 0.12 * nr * step(0.5, fract(fr.y * 9.0)); // porta de enrolar
      } else {
        vec3 dV = normalize(vAtmoWP - cameraPosition);
        float fres = pow(1.0 - clamp(dot(-dV, dN), 0.0, 1.0), 4.0);
        gcol = lgt * mix(vec3(0.040, 0.052, 0.072), vec3(0.26, 0.37, 0.50), tone) * (0.75 + 0.5 * mix(h1, 0.5, lod));
        gcol += lgt * vec3(0.30, 0.38, 0.48) * fres * 0.5;
        gcol = mix(gcol, lgt * vec3(0.72, 0.70, 0.64), step(0.86, h2) * nr * 0.55); // cortina / persiana
        if (bSplit > 0.5) {
          float mu = 1.0 - smoothstep(0.012, 0.012 + fw.x, abs(fr.x - 0.5));
          mu = max(mu, 1.0 - smoothstep(0.014, 0.014 + fw.y, abs(fr.y - mix(lo.y, hi.y, 0.62))));
          gcol = mix(gcol, lgt * vec3(0.80, 0.79, 0.76), mu * nr);
        }
      }
      gl_FragColor.rgb = mix(gl_FragColor.rgb, gcol, win);
    }
  }
}
#endif
#if defined( A_WINDOWS ) || defined( A_WATER )
if (uReflect > 0.0 || uLamp * uWin > 0.0) {
  vec3 aV = vAtmoWP - cameraPosition; float aD = length(aV); aV /= max(aD, 1e-3);
  vec3 aN = normalize(inverseTransformDirection(normal, viewMatrix));
  #ifdef A_WINDOWS
  // vWin = [vão, andar, semente do prédio, tipo] vindo da malha: a grade fecha certinho em cada parede
  float aw = uLamp * uWin;
  if (aw > 0.0 && vWin.w > 0.5 && vWin.y > 0.0 && abs(aN.y) < 0.35) {
    vec2 uv = vWin.xy, fw = fwidth(uv), cell = floor(uv), fr = uv - cell;
    float lod = clamp(max(fw.x, fw.y) * 3.0 - 0.2, 0.0, 1.0);   // longe: média da fachada, sem serrilhado
    float office = step(1.5, vWin.w);                           // torre: faixas largas de vidro; casa/prédio baixo: janelas menores
    vec2 lo = mix(vec2(0.22, 0.32), vec2(0.07, 0.26), office), hi = mix(vec2(0.78, 0.84), vec2(0.93, 0.88), office);
    if (vArc.x > 0.0) { lo = vec2(0.5 - vArc.x * 0.5, vArc.y); hi = vec2(0.5 + vArc.x * 0.5, vArc.z); }
    vec2 m2 = smoothstep(lo - fw, lo + fw, fr) * (1.0 - smoothstep(hi - fw, hi + fw, fr));
    float win = mix(m2.x * m2.y, (hi.x - lo.x) * (hi.y - lo.y), lod);
    if (win > 0.0) {
      vec2 id = cell + vWin.z * vec2(57.0, 113.0) + floor(aN.xz * 4.0 + 0.5) * 31.0;
      float h1 = aHash(id), h2 = aHash(id + 31.7), h3 = aHash(id + 71.3);
      vec3 n2 = normalize(aN + (vec3(h1, h2, h3) - 0.5) * 0.05 * (1.0 - lod));
      vec3 R = reflect(aV, n2);
      float fres = 0.12 + 0.88 * pow(1.0 - clamp(dot(-aV, n2), 0.0, 1.0), 5.0);
      float lit = step(0.0, dot(aN, uSunDir)) * aCloudShadow();
      #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      if (lit > 0.0 && receiveShadow) lit *= aSunShadow();
      #endif
      float sd = max(dot(R, uSunDir), 0.0);
      vec3 spec = aReflEnv(vAtmoWP, R) + uSunTint * lit * (pow(sd, 2500.0) * 60.0 + pow(sd, 90.0) * 1.2);
      vec3 body = gl_FragColor.rgb * 0.35;                       // vidro apagado
      // cada prédio tem a sua parcela de janelas acesas; casas com luz quente, torres misturam luz fria
      float share = mix(0.18, 0.5, fract(vWin.z * 7.31)) * mix(1.0, 0.75, office);
      float on = mix(step(h2, share), share, lod);
      vec3 lamp = mix(vec3(1.0, 0.74, 0.40), vec3(0.85, 0.92, 1.0), office * step(0.5, h3));
      // a luz perde força com a distância (e a média da fachada distante não passa da janela de perto)
      float glow = mix(0.12, 1.0, exp(-aD / 900.0)) * mix(1.0, 0.6, lod);
      body += lamp * (0.35 + 0.65 * h1) * on * 0.9 * glow;
      gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(body, spec, fres), win * aw);
    }
  }
  #endif
  #ifdef A_WATER
  {
    #ifdef A_WATER_FLAT
    float wm = step(0.5, aN.y);
    #else
    float wm = (1.0 - smoothstep(0.035, 0.10, distance(aAlbedo, vec3(0.2918, 0.5271, 0.7682)))) * step(0.5, aN.y);
    #endif
    if (wm > 0.0) {
      vec2 p = vAtmoWP.xz;
      vec2 g = vec2(aNoise(p * 0.35 + uTime * 0.6) - aNoise(p * 0.35 + vec2(1.7, 0.0) - uTime * 0.5),
                    aNoise(p.yx * 0.31 - uTime * 0.55) - aNoise(p.yx * 0.31 + vec2(0.0, 1.9) + uTime * 0.45));
      g += uRain * (vec2(aNoise(p * 2.7 + uTime * 3.0), aNoise(p.yx * 2.9 - uTime * 3.3)) - 0.5) * 1.4; // respingos da chuva
      float near = 1.0 / (1.0 + aD * 0.004);                     // longe as ondas viram só um brilho mais largo
      vec3 n2 = normalize(vec3(g.x * 0.14 * near, 1.0, g.y * 0.14 * near));
      vec3 R = reflect(aV, n2); R.y = abs(R.y);
      float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(-aV, n2), 0.0, 1.0), 5.0);
      float lit = aCloudShadow();
      #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      if (receiveShadow) lit *= aSunShadow();
      #endif
      float sd = max(dot(R, uSunDir), 0.0);
      vec3 spec = aReflEnv(vAtmoWP, R) + uSunTint * lit * (pow(sd, mix(300.0, 1400.0, near)) * 30.0 + pow(sd, 40.0) * 0.5);
      vec3 deep = gl_FragColor.rgb * vec3(0.30, 0.42, 0.45);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(deep, spec, fres), wm * uReflect);
    } else if (uRain > 0.0 && aN.y > 0.6) {
      vec2 p = vAtmoWP.xz;
      float film = uRain * mix(0.35, 1.0, smoothstep(0.35, 0.75, aNoise(p * 0.08)));  // poças onde junta mais água
      vec3 n2 = normalize(vec3((vec2(aNoise(p * 1.3 + uTime * 2.0), aNoise(p.yx * 1.4 - uTime * 2.2)) - 0.5) * 0.06, 1.0).xzy);
      vec3 R = reflect(aV, n2); R.y = abs(R.y);
      float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(-aV, n2), 0.0, 1.0), 5.0);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, aReflEnv(vAtmoWP, R), fres * film * 0.8 * uReflect);
    }
  }
  #endif
}
#endif
`;

// Lado da mata fechada (manta das copas): nas faces íngremes da borda, a sombra sob as copas escurece a base e
// troncos escuros sobem da borda de baixo e somem na folhagem, continuando os troncos 3D de baixo.
// Normal da face pela derivada da posição (a manta é facetada); vCanH = altura sobre o chão (m).
// Gramado: o chão verde (pintado pela foto ou pela cor do mapa) ganha textura procedural em coordenadas do mundo:
// manchas grandes entre verde viçoso e mais seco, touceiras de ~2 m, o grão das folhas de perto e, espalhados,
// pontinhos de trevo/flor. Reconhecido pela cor (verde dominante) em faces quase horizontais; cada escala some
// quando fica menor que o pixel (fwidth), para não cintilar longe.
const GRASS = `
#ifdef A_GRASS
{
  vec3 c = diffuseColor.rgb;
  float gm = smoothstep(0.10, 0.22, (c.g - max(c.r, c.b)) / max(c.g, 1e-3));
  vec3 gn = normalize(cross(dFdx(vAtmoWP), dFdy(vAtmoWP)));
  gm *= smoothstep(0.75, 0.9, abs(gn.y));
  if (gm > 0.0) {
    vec2 p = vAtmoWP.xz; float px = length(fwidth(p));
    float big = aNoise(p * 0.03) * 0.55 + aNoise(p * 0.09 + 31.0) * 0.45;
    vec3 g = mix(c * vec3(0.74, 0.92, 0.74), c * vec3(1.08, 1.03, 0.80), smoothstep(0.5, 0.85, big));
    g *= 1.0 + (big - 0.5) * 0.18;
    // escalas menores só onde ainda aparecem (longe o pixel já é maior que elas): o ruído não é calculado à toa
#ifndef A_LITE
    float fM = 1.0 - smoothstep(0.5, 2.5, px), fF = 1.0 - smoothstep(0.06, 0.35, px), fL = 1.0 - smoothstep(0.015, 0.06, px);
    if (fM > 0.0) {
      float mid = aNoise(p * 0.5 + 17.0) * 0.65 + aNoise(p * 1.3 + 3.0) * 0.35;
      g *= 1.0 + (mid - 0.5) * 0.42 * fM;
      if (fF > 0.0) {
        float fine = aNoise(p * 4.0) * 0.5 + aNoise(vec2(p.x * 9.0, p.y * 7.0) + 5.0) * 0.5;
        g *= 1.0 + (fine - 0.5) * 0.45 * fF;
        if (fL > 0.0) {
          float bl = aNoise(vec2(p.x * 26.0, p.y * 19.0) + 3.0) * 0.6 + aNoise(vec2(p.x * 47.0, p.y * 38.0)) * 0.4;   // folhas: salpicado claro/escuro bem de perto
          g *= 1.0 + (bl - 0.5) * 0.55 * fL;
        }
        vec2 fc = floor(p * 2.0); float fh = aHashL(fc + 7.0), fs = aHashL(fc + 19.0);
        float spot = step(0.975, fh) * (1.0 - smoothstep(0.10, 0.16, length(fract(p * 2.0) - 0.5 - (fs - 0.5) * 0.5))) * fF;
        g = mix(g, fs > 0.55 ? vec3(0.95, 0.93, 0.85) : vec3(0.95, 0.78, 0.18), spot * 0.85);
      }
    }
#endif
    // à noite o gramado fica escuro: a luz ambiente (céu + luz rebatida pela cidade) entra cheia na face virada para
    // cima e o verde claro dele saltava mais que o asfalto e as paredes. O poste e o farol continuam iluminando
    g *= 1.0 - 0.65 * uNight;
    diffuseColor.rgb = mix(c, g, gm);
  }
}
#endif`;

// Asfalto (malha das ruas realistas): a pista vem numa cor só por vértice; asfalto de verdade não é liso. Em coordenadas
// do mundo: desgaste/idade em manchas grandes (claro = velho e oxidado, escuro = recapeado), remendos de borda reta
// (recortes de reparo, mais escuros), manchas de óleo e sujeira de ~1 m e, de perto, o salpicado do agregado (pedrinhas
// claras e escuras). Reconhecido pela cor (cinza neutro, nem claro como a faixa pintada nem escuro demais) em faces
// quase horizontais; cada escala some quando fica menor que o pixel (fwidth).
const ASPHALT = `
#ifdef A_ASPHALT
{
  vec3 c = diffuseColor.rgb;
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float am = (1.0 - smoothstep(0.02, 0.05, mx - mn)) * smoothstep(0.04, 0.08, mx) * (1.0 - smoothstep(0.32, 0.42, mx));
  vec3 an = normalize(cross(dFdx(vAtmoWP), dFdy(vAtmoWP)));
  am *= smoothstep(0.75, 0.9, abs(an.y));
  if (am > 0.0) {
    vec2 p = vAtmoWP.xz; float px = length(fwidth(p));
    float big = aNoise(p * 0.045 + 11.0) * 0.6 + aNoise(p * 0.13 + 47.0) * 0.4;
    float k = 1.0 + (big - 0.5) * 0.30;
#ifndef A_LITE
    float fM = 1.0 - smoothstep(0.4, 2.0, px), fF = 1.0 - smoothstep(0.03, 0.12, px);
    if (fM > 0.0) {
      // remendos: em células de ~5 m, alguns retângulos de reparo, bordas nítidas (AA pelo fwidth)
      vec2 cs = vec2(5.0, 3.5), ci = floor(p / cs), cf = fract(p / cs);
      float h = aHashL(ci + 3.0), hs = aHashL(ci + 9.0);
      vec2 hw = mix(vec2(0.18), vec2(0.42), vec2(hs, aHashL(ci + 13.0))), aa = fwidth(p / cs) + 1e-4;
      vec2 e = 1.0 - smoothstep(hw - aa, hw + aa, abs(cf - 0.5));
      float patchM = step(0.88, h) * e.x * e.y;
      k *= 1.0 - patchM * mix(0.10, 0.22, hs) * fM;
      float stain = smoothstep(0.62, 0.85, aNoise(p * 0.7 + 5.0) * 0.7 + aNoise(p * 2.1) * 0.3);
      k *= 1.0 - stain * 0.16 * fM;
      k *= 1.0 + (aNoise(p * 1.6 + 23.0) - 0.5) * 0.14 * fM;
      if (fF > 0.0) {
        float g1 = aHashL(floor(p * 28.0)), g2 = aNoise(p * 9.0 + 1.0);
        k *= 1.0 + ((g1 - 0.5) * 0.30 + (g2 - 0.5) * 0.12) * fF;
      }
    }
#endif
    diffuseColor.rgb = mix(c, c * k, am);
  }
}
#endif`;

const CANOPY_SIDE = `
#ifdef A_CANOPY
{
  vec3 cn = normalize(cross(dFdx(vAtmoWP), dFdy(vAtmoWP)));
  float side = 1.0 - smoothstep(0.35, 0.8, abs(cn.y));
  if (side > 0.0) {
    // ao longo da face: o eixo horizontal dominante (estável; a normal por derivada tem ruído por pixel)
    float al = abs(cn.x) > abs(cn.z) ? vAtmoWP.z : vAtmoWP.x, h = vCanH, cam = length(vAtmoWP - cameraPosition);
    float low = 1.0 - smoothstep(3.0, 16.0, h);
    diffuseColor.rgb *= mix(1.0, 0.45, side) * mix(1.0, 0.18, side * pow(low, 0.5));
    float cell = floor(al / 1.5), r1 = aHashL(vec2(cell, 3.7)), r2 = aHashL(vec2(cell, 9.1));
    float cx = (cell + 0.3 + 0.4 * r1) * 1.5, w = 0.24 + 0.24 * r2, aa = fwidth(al) + 1e-3;
    float top = 8.0 + 5.0 * r2;
    float wt = w * (1.0 - 0.55 * smoothstep(2.0, top, h));
    float tr = step(0.08, r1) * (1.0 - smoothstep(wt - aa, wt + aa, abs(al - cx))) * (1.0 - smoothstep(top - 1.5, top, h));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.018, 0.012, 0.008), side * tr * (1.0 - smoothstep(180.0, 420.0, cam)));
  }
}
#endif`;

// ------------------------------------------------------------ extensão dos materiais padrão
// qualidade leve (camada "Qualidade leve", vale desde o carregamento da página): o gramado fica só com as manchas grandes
export const atmoOpts = { lite: false };
const baseHook = THREE.Material.prototype.onBeforeCompile;
THREE.Material.prototype.onBeforeCompile = function (shader, renderer) {
  baseHook.call(this, shader, renderer);
  if (!shader.fragmentShader.includes('#include <fog_fragment>') || !shader.vertexShader.includes('#include <fog_vertex>')) return;
  Object.assign(shader.uniforms, atmo);
  if (atmoOpts.lite) shader.fragmentShader = '#define A_LITE\n' + shader.fragmentShader;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vAtmoWP;\n#ifdef A_WINDOWS\nattribute vec4 aWin;\nvarying vec4 vWin;\nattribute vec4 aArc;\nvarying vec4 vArc;\n#endif\n#ifdef A_CANOPY\nattribute float aCanH;\nvarying float vCanH;\n#endif')
    .replace('#include <fog_vertex>', `#include <fog_vertex>
#ifdef A_WINDOWS
  vWin = aWin;
  vArc = aArc;
#endif
#ifdef A_CANOPY
  vCanH = aCanH;
#endif
#ifdef USE_INSTANCING
  vAtmoWP = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vAtmoWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vAtmoWP;\nuniform int uVN;\nuniform vec4 uVP[120], uVD[120];\nuniform vec3 uVC[120];\nuniform vec4 uVO[120], uVS[120];\nuniform int uSLN;\nuniform vec3 uSLP[32];\nuniform vec3 uSLC;\n#ifdef A_WINDOWS\nvarying vec4 vWin;\nvarying vec4 vArc;\n#endif\n#ifdef A_CANOPY\nvarying float vCanH;\n#endif\n${GLSL}
float aCloudShadow() {
  if (uCloudShadow <= 0.0) return 1.0;
  float t = (uCloudY - vAtmoWP.y) / max(uSunDir.y, 0.1);
  return 1.0 - uCloudShadow * aCloud(vAtmoWP.xz + uSunDir.xz * t);
}`)
    // sombra do sol em cascata (perto: mapa fino; longe: mapa grosso) + sombra das nuvens (só a luz do sol)
    .replace('#include <shadowmap_pars_fragment>', '#include <shadowmap_pars_fragment>\n' + SUN_SHADOW)
    .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN)
    .replace('#include <color_fragment>', '#include <color_fragment>\n#ifdef A_WATER\n  vec3 aAlbedo = diffuseColor.rgb;\n#endif\n' + GRASS + ASPHALT + CANOPY_SIDE + '\n  diffuseColor.rgb *= 1.0 - 0.3 * uRain;')
    // neblina antes do tone mapping, na mesma cor do céu daquela direção
    .replace('#include <tonemapping_fragment>', `${REFLECT}
#ifdef USE_FOG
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
    if (uNight > 0.0 && rd.y > 0.0) {
      vec3 q = rd * 220.0, c = floor(q);
      float h = fract(sin(dot(c, vec3(127.1, 311.7, 74.7))) * 43758.5453);
      float d = length(q - c - 0.2 - 0.6 * fract(vec3(h * 17.0, h * 91.0, h * 53.0)));
      col += vec3(0.85, 0.92, 1.0) * step(0.985, h) * smoothstep(0.3, 0.0, d) * fract(h * 311.0) * 1.6 * uNight * smoothstep(0.0, 0.25, rd.y);
    }
    // disco do sol (~0,5°) com escurecimento da borda (à noite uSunTint ≈ 0: some)
    float disk = smoothstep(0.99990, 0.99994, sd);
    if (disk > 0.0) {
      float r = clamp((1.0 - sd) / (1.0 - 0.99990), 0.0, 1.0);
      col += uSunTint * 40.0 * disk * (1.0 - 0.55 * (1.0 - sqrt(1.0 - r)));
    }
    if (rd.y > 0.0 && cameraPosition.y < uCloudY && uCloudCover > 0.0) {
      vec3 hz = aSkyLUT(vec3(rd.x, 0.0, rd.z));
      // cirros: véu alto e fibroso, mais fino que as nuvens baixas
      {
        float t = (uCloudY + 6500.0 - cameraPosition.y) / max(rd.y, 0.02);
        vec2 p = (cameraPosition.xz + rd.xz * t - uCloudOff * 1.6) * mat2(0.8, -0.6, 0.6, 0.8); // vento mais forte no alto
        vec2 q = vec2(p.x / 7000.0, p.y / 4200.0) + uCloudEvo * 0.05;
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
// A escala é fixa (o sol de referência das 10 h fica com a claridade do projeto); ao longo do dia o sol baixa,
// avermelha e some pela conta física. A "pupila" (adapt) abre quando escurece, como o olho ou a câmera fariam.
// À noite entram só o céu noturno e o clarão da cidade (sem lua: a noite é escura).
const NIGHT_SKY = [0.00022, 0.00036, 0.0008], CITY = [0.0016, 0.0015, 0.0014];
let skyState = null;
function applyPhysicalSky(ctx, force) {
  const { sunDir, lightDir, camera, sun, hemi } = ctx;
  const alt = Math.round(Math.max(0, camera.position.y) / 400) * 400;
  const s = skyState, now = performance.now();
  const oc = atmo.uOvercast.value;
  if (!force && s.alt === alt && Math.abs(s.oc - oc) < 0.01 && (s.sun.dot(sunDir) > 0.999996 || now - s.at < 80)) return;
  // a tabela nova sai do worker do céu (a conta leva dezenas de ms): o quadro segue com a anterior até ela chegar.
  // Forçado (ligar a camada) ou sem worker: na hora.
  if (!force && s.busy) return;
  s.alt = alt; s.sun.copy(sunDir); s.at = now; s.oc = oc;
  const w = force ? null : skyWorker();
  if (!w) { finishSky(ctx, buildSky(sunDir, alt)); return; }
  s.busy = true; s.ctx = ctx;
  w.postMessage({ s: { x: sunDir.x, y: sunDir.y, z: sunDir.z }, hc: alt });
}
let skyW;
function skyWorker() {
  if (skyW !== undefined) return skyW;
  try {
    skyW = new Worker(new URL('./sky-worker.js', import.meta.url), { type: 'module' });
    skyW.onmessage = ({ data }) => { if (!skyState) return; skyState.busy = false; finishSky(skyState.ctx, data); };
    skyW.onerror = () => { skyW = null; if (skyState) skyState.busy = false; }; // sem worker: volta à conta na hora
  } catch { skyW = null; }
  return skyW;
}
function finishSky(ctx, { data, eSky, T }) {
  const { lightDir, sun, hemi } = ctx;
  const s = skyState, oc = atmo.uOvercast.value;
  const night = atmo.uNight.value;
  const Tl = T;                                                          // luz direta: só o sol (noite sem lua)
  for (let c = 0; c < 3; c++) eSky[c] += (NIGHT_SKY[c] * Math.PI + CITY[c]) * night;
  const E0 = lum(Tl) * Math.max(lightDir.y, 0) + lum(eSky);
  // a pupila abre no crepúsculo, mas não transforma a noite em dia: no escuro fechado ela abre pouco
  const k = s.k0 * Math.min(10 - 7 * night, Math.max(1, (s.Eref / Math.max(E0, 1e-6)) ** 0.55));
  const tex = atmo.uSkyLUT.value;
  // encoberto: o céu vira cinza (a nuvem espalha todas as cores igual) e mais escuro
  const grey = 0.85 * oc, dark = 1 - 0.45 * oc, hz = [0, 0, 0], v = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) v[c] = (data[i + c] + NIGHT_SKY[c] * night) * k;
    const L = lum(v);
    for (let c = 0; c < 3; c++) {
      const x = (v[c] + (L - v[c]) * grey) * dark;
      tex.image.data[i + c] = THREE.DataUtils.toHalfFloat(x);
      if (i < LW * 4) hz[c] += x / LW;
    }
    tex.image.data[i + 3] = THREE.DataUtils.toHalfFloat(1);
  }
  tex.needsUpdate = true;
  atmo.uHorizon.value = new THREE.Color().setRGB(hz[0], hz[1], hz[2], THREE.LinearSRGBColorSpace);
  const m = Math.max(...Tl, 1e-6);
  sun.color.setRGB(Tl[0] / m, Tl[1] / m, Tl[2] / m, THREE.LinearSRGBColorSpace);
  sun.intensity = k * m * (1 - 0.97 * oc);
  // céu azul + luz rebatida pela cidade (quase neutra): só parte do azul sobra na sombra
  const eL = lum(eSky), E = eSky.map((c) => (c * 0.45 + eL * 0.55) * k * FILL * (1 - 0.1 * oc)), lE0 = Math.max(lum(E), 1e-6);
  for (let c = 0; c < 3; c++) E[c] += (lE0 - E[c]) * 0.8 * oc;   // luz da nuvem: difusa e sem cor
  const lE = Math.max(lum(E), 1e-6);
  hemi.intensity = lE;
  hemi.color.setRGB(E[0] / lE, E[1] / lE, E[2] / lE, THREE.LinearSRGBColorSpace);
  // chão devolve sol + céu com albedo baixo, puxado para o tom da luz do sol
  const sunH = Math.max(lightDir.y, 0) * k, G = [0, 1, 2].map((c) => (Tl[c] * sunH + eSky[c] * k) * 0.22 / lE);
  hemi.groundColor.setRGB(G[0], G[1], G[2], THREE.LinearSRGBColorSpace);
  atmo.uSunTint.value.set(Tl[0], Tl[1], Tl[2]).multiplyScalar((k / Math.PI) * (1 - 0.7 * oc)); // nuvem de chuva: base escura
  atmo.uSkyAmb.value.set(E[0], E[1], E[2]).multiplyScalar(1 / Math.PI);
}

export const skyLayer = {
  id: 'sky', group: 'Céu e ar', name: 'Céu físico', desc: 'céu calculado pela luz do sol espalhada no ar: azul no alto, claro no horizonte, brilho em volta do sol; nuvens iluminadas e cirros; a cor do sol e da luz do céu seguem a mesma conta',
  enable: (ctx) => {
    const { sun, hemi } = ctx;
    // referência: sol a 52° (meio da manhã) ao nível do chão = claridade original da cena
    const ref = buildSky(new THREE.Vector3(Math.cos(52 * Math.PI / 180), Math.sin(52 * Math.PI / 180), 0), 0);
    skyState = {
      alt: -1, sun: new THREE.Vector3(), at: 0, oc: 0,
      k0: sun.intensity / Math.max(lum(ref.T), 1e-4), Eref: lum(ref.T) * Math.sin(52 * Math.PI / 180) + lum(ref.eSky),
      saved: { sc: sun.color.clone(), si: sun.intensity, hc: hemi.color.clone(), hg: hemi.groundColor.clone(), hi: hemi.intensity },
    };
    atmo.uSkyOn.value = 1;
    applyPhysicalSky(ctx, true);
  },
  update: (ctx) => { if (skyState) applyPhysicalSky(ctx, false); },
  disable: (ctx) => {
    atmo.uSkyOn.value = 0; atmo.uHorizon.value = lin('#dde7ef'); atmo.uZenith.value = lin('#7aa6d6');
    atmo.uSunTint.value.set(1, 1, 1); atmo.uSkyAmb.value.set(0.4, 0.45, 0.55);
    if (!skyState) return;
    const { sun, hemi } = ctx, v = skyState.saved;
    sun.color.copy(v.sc); sun.intensity = v.si; hemi.color.copy(v.hc); hemi.groundColor.copy(v.hg); hemi.intensity = v.hi;
    skyState = null;
  },
};
export const fogLayer = {
  id: 'aerial', group: 'Céu e ar', name: 'Perspectiva atmosférica', desc: 'o ar entre você e o objeto apaga as cores (o azul some primeiro) e acrescenta a cor do céu; mais densa perto do chão',
  enable: () => { atmo.uAtmoFog.value = 1; },
  disable: () => { atmo.uAtmoFog.value = 0; },
};
export const cloudShadowLayer = {
  id: 'cloudShadow', group: 'Céu e ar', parent: 'clouds', name: 'Sombra das nuvens', desc: 'manchas de sombra que passam pela cidade, alinhadas com as nuvens do céu',
  enable: () => { atmo.uCloudShadow.value = 0.6; },
  disable: () => { atmo.uCloudShadow.value = 0; },
};
export const reflectLayer = {
  id: 'reflect', group: 'Terreno e água', name: 'Reflexos na água', desc: 'a água reflete o céu, as nuvens e o sol por um raio espelhado em cada ponto; o brilho do sol respeita as sombras',
  enable: () => { atmo.uReflect.value = 1; },
  disable: () => { atmo.uReflect.value = 0; },
};
export const windowsLayer = {
  id: 'windows', group: 'Prédios', name: 'Janelas à noite', desc: 'do pôr do sol em diante aparecem as janelas dos prédios, na medida de cada parede e de cada andar; parte delas acesa',
  enable: () => { atmo.uWin.value = 1; },
  disable: () => { atmo.uWin.value = 0; },
};
