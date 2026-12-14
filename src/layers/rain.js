// Chuva: quando o céu fecha (muita nuvem) cai chuva. Aqui ficam as gotas: riscos finos numa caixa que acompanha
// a câmera, caindo a ~9 m/s e inclinados pelo vento (o mesmo vento que leva as nuvens). O risco tem o comprimento
// que a gota percorre enquanto o olho/câmera "expõe" (~1/30 s). A quantidade de gotas segue a força da chuva.
// O resto da chuva (chão molhado e mais escuro, poças refletindo, água com respingos, ar mais fechado) está em
// atmosphere.js e usa o mesmo atmo.uRain; esta camada liga e desliga tudo isso junto.

import * as THREE from 'three';
import { atmo } from './atmosphere.js';

const N = 12000, BOX = 70; // gotas, lado da caixa (m)
export const rainFx = { on: false };
let mesh = null;

function build() {
  const pos = new Float32Array(N * 2 * 3), seed = new Float32Array(N * 2 * 4);
  for (let i = 0; i < N; i++) {
    const s = [Math.random(), Math.random(), Math.random(), Math.random()];
    for (let e = 0; e < 2; e++) {
      pos[(i * 2 + e) * 3] = e;               // 0 = cabeça da gota, 1 = cauda do risco
      seed.set(s, (i * 2 + e) * 4);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: atmo.uTime, uRain: atmo.uRain, uWind: atmo.uWind, uSkyAmb: atmo.uSkyAmb, uSunTint: atmo.uSunTint, uCam: { value: new THREE.Vector3() } },
    transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime, uRain; uniform vec2 uWind; uniform vec3 uCam;
      varying float vA;
      void main() {
        const float BOX = ${BOX.toFixed(1)};
        vec3 vel = vec3(uWind.x * 0.7, -(8.0 + aSeed.w * 2.5), uWind.y * 0.7);
        vec3 p = aSeed.xyz * BOX + vel * uTime;
        p = mod(p - uCam + BOX * 0.5, BOX) + uCam - BOX * 0.5;   // caixa centrada na câmera
        p -= vel * (0.033 * position.x);                          // cauda: o caminho num quadro de exposição
        float d = distance(p, uCam);
        float keep = step(fract(aSeed.w * 7.13 + aSeed.x * 3.7), uRain);  // mais chuva = mais gotas
        vA = keep * smoothstep(1.5, 5.0, d) * (1.0 - smoothstep(BOX * 0.3, BOX * 0.5, d)) * (0.5 + 0.5 * uRain);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        if (keep < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // fora da tela
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyAmb, uSunTint;
      varying float vA;
      void main() {
        // a gota é água clara: mostra a luz do céu (cinza nublado), com um pouco do sol que sobra
        vec3 col = uSkyAmb * 1.9 + uSunTint * 0.12;
        gl_FragColor = vec4(col, vA * 0.32);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.LineSegments(geo, mat);
  m.frustumCulled = false; m.renderOrder = 10;
  m.userData.noInspect = true; // o inspetor (debug/inspect.js) não clica na chuva
  return m;
}

export const rainLayer = {
  id: 'rain', group: 'Céu e ar', name: 'Chuva', desc: 'quando o céu fecha, chove: gotas inclinadas pelo vento, chão molhado e mais escuro com reflexo, respingos na água e o ar mais fechado',
  enable: (ctx) => { rainFx.on = true; mesh = build(); ctx.scene.add(mesh); },
  disable: (ctx) => {
    rainFx.on = false; atmo.uRain.value = 0;
    if (mesh) { ctx.scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose(); mesh = null; }
  },
  update: (ctx) => {
    if (!mesh) return;
    mesh.visible = atmo.uRain.value > 0.003;
    mesh.material.uniforms.uCam.value.copy(ctx.camera.position);
  },
};
