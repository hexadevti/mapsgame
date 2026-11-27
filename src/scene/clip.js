// Recorte das áreas montadas: várias ficam na tela ao mesmo tempo (a atual e as já montadas em volta),
// cada uma desenhando só a parte que as de maior prioridade não cobrem — um mosaico de círculos, sem
// duplicar prédios nem o chão onde elas se sobrepõem. O recorte é feito no shader (discard), com
// uniforms próprios de cada área: uKeep (o próprio círculo) e uClip (círculos das áreas na frente).
import * as THREE from 'three';

export const MAX_CLIP = 12;

export function clipUniforms() {
  return {
    uClip: { value: Array.from({ length: MAX_CLIP }, () => new THREE.Vector3()) },
    uClipN: { value: 0 },
    uKeep: { value: new THREE.Vector3(0, 0, 1e9) },
  };
}

const owner = new WeakMap(); // material → uniforms da área dona
const original = new WeakMap(); // material → { obc, key } de antes do recorte

const VERT = `#include <begin_vertex>
{
  vec4 clipP = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    clipP = instanceMatrix * clipP;
  #endif
  #ifdef USE_BATCHING
    clipP = batchingMatrix * clipP;
  #endif
  vClipXY = (modelMatrix * clipP).xy;
}`;
const FRAG_HEAD = `#include <common>
varying vec2 vClipXY;
uniform vec3 uClip[${MAX_CLIP}];
uniform int uClipN;
uniform vec3 uKeep;`;
const FRAG_TEST = `{
  vec2 k = vClipXY - uKeep.xy;
  if (dot(k, k) > uKeep.z * uKeep.z) discard;
  for (int i = 0; i < ${MAX_CLIP}; i++) {
    if (i >= uClipN) break;
    vec2 d = vClipXY - uClip[i].xy;
    if (dot(d, d) < uClip[i].z * uClip[i].z) discard;
  }
}`;

function patch(m, U) {
  const o = original.get(m) ?? { obc: m.onBeforeCompile, key: m.customProgramCacheKey };
  original.set(m, o);
  owner.set(m, U);
  m.onBeforeCompile = function (sh, r) {
    o.obc?.call(this, sh, r);
    if (!sh.vertexShader.includes('#include <begin_vertex>') || !sh.fragmentShader.includes('#include <common>')) return;
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vClipXY;')
      .replace('#include <begin_vertex>', VERT);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', FRAG_HEAD)
      .replace(/void\s+main\s*\(\s*(void)?\s*\)\s*\{/, (s) => `${s}\n${FRAG_TEST}`);
  };
  const base = o.key;
  m.customProgramCacheKey = function () { return `clip|${base ? base.call(this) : ''}`; };
  m.needsUpdate = true;
}

/** Liga o recorte em todos os materiais da área (uma vez); material de outra área é clonado. */
export function applyClip(group, U) {
  group.traverse((obj) => {
    if (!obj.material) return;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    const out = list.map((m) => {
      const cur = owner.get(m);
      if (cur === U) return m;
      if (cur) { // compartilhado com outra área: cópia própria (mesmas texturas)
        const o = original.get(m);
        m = m.clone();
        original.set(m, o);
      }
      patch(m, U);
      return m;
    });
    obj.material = Array.isArray(obj.material) ? out : out[0];
  });
}
