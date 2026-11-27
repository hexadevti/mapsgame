// Estilo "brinquedo" (low-poly, cores chapadas), alternativo ao realista.
//
// - stylize(group): passa o cenário já montado para cores chapadas — tira as texturas
//   fotográficas (a cor média delas vai para a cor do material/vértice) e deixa as cores
//   um pouco mais saturadas. As janelas desenhadas por shader continuam.
// - buildToyVegetation(items): árvores e arbustos low-poly (mesma interface de buildVegetation).
// - loadModels(): modelos .glb opcionais (ex.: Kenney, Synty) listados em assets/models/models.json;
//   quando existem, substituem os modelos feitos em código (carros, postes, bancos, árvores…).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { textureMean } from './textures.js';

// ------------------------------------------------------------------ cores chapadas
const SAT = 1.3;   // ganho de saturação
const LIFT = 1.04; // clareia um pouco
const hsl = {};
function punch(c) {
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.min(1, hsl.s * SAT), Math.min(0.92, hsl.l * LIFT));
  return c;
}
function punchArray(arr, size, mul = null) {
  const c = new THREE.Color();
  for (let i = 0; i < arr.length; i += size) {
    c.setRGB(arr[i], arr[i + 1], arr[i + 2]);
    if (mul) c.multiply(mul);
    punch(c);
    arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b;
  }
}

/** Converte o cenário montado (materiais e cores) para o estilo brinquedo. */
export function stylize(root) {
  const doneMat = new Set(), doneGeo = new Set();
  root.traverse((o) => {
    if (!o.isMesh || o.userData.toyKeep) return;
    for (const m of [].concat(o.material)) {
      if (doneMat.has(m)) continue;
      doneMat.add(m);
      const name = m.map?.userData?.texName;
      if (name) {
        // textura fotográfica: a cor média dela entra no lugar do desenho
        m.userData.toyMean = textureMean(name);
        m.map = null;
        m.normalMap = null;
        m.needsUpdate = true;
        if (!m.vertexColors) m.color.multiply(m.userData.toyMean);
      } else if (m.normalMap) {
        m.normalMap = null;
        m.needsUpdate = true;
      }
      if (m.isMeshStandardMaterial && !m.transparent) {
        m.roughness = Math.max(m.roughness, 0.8);
        m.metalness = Math.min(m.metalness, 0.1);
      }
      if (m.isMeshStandardMaterial) m.envMapIntensity = 0.5;
      if (m.color && !(m.vertexColors && name)) punch(m.color);
    }
    const col = o.geometry?.attributes?.color;
    if (col && !doneGeo.has(o.geometry)) {
      doneGeo.add(o.geometry);
      const m0 = [].concat(o.material)[0];
      punchArray(col.array, col.itemSize, m0?.vertexColors ? m0.userData.toyMean : null);
      col.needsUpdate = true;
    }
    if (o.instanceColor) { punchArray(o.instanceColor.array, 3); o.instanceColor.needsUpdate = true; }
  });
}

// ------------------------------------------------------------------ árvores low-poly
const T = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
const UP = new THREE.Matrix4().makeRotationX(Math.PI / 2);
function part(geo, color, matrix) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  if (matrix) g.applyMatrix4(matrix);
  const c = new THREE.Color(color), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function merge(parts) {
  const g = mergeGeometries(parts);
  g.computeVertexNormals(); // não indexada => faces chapadas
  g.computeBoundingSphere();
  return g;
}
const cyl = (r0, r1, h, seg, color, x, y, z) => part(new THREE.CylinderGeometry(r1, r0, h, seg), color, T(x, y, z).multiply(UP));
const blob = (r, color, x, y, z, sz = 1) =>
  part(new THREE.IcosahedronGeometry(r, 0), color, T(x, y, z).multiply(new THREE.Matrix4().makeScale(1, 1, sz)));

const BARK = '#7a5236';
// cada espécie: tronco (sem tinta por instância) + copa (tingida pela cor da instância)
const TOY_SPECIES = {
  broad: () => ({
    trunk: [cyl(0.26, 0.18, 3.4, 6, BARK, 0, 0, 1.7)],
    crown: [blob(2.6, '#5fae45', 0, 0, 4.8, 0.85), blob(1.8, '#5fae45', 1.3, 0.5, 4.1), blob(1.7, '#5fae45', -1.1, -0.7, 4.3)],
  }),
  umbrella: () => ({
    trunk: [cyl(0.28, 0.2, 3.8, 6, BARK, 0, 0, 1.9)],
    crown: [blob(3.8, '#6cb84a', 0, 0, 4.8, 0.38), blob(2.5, '#6cb84a', 0.4, -0.3, 5.5, 0.45)],
  }),
  conical: () => ({
    trunk: [cyl(0.22, 0.16, 1.6, 6, BARK, 0, 0, 0.8)],
    crown: [cyl(2.1, 0, 3.6, 7, '#3f8a4a', 0, 0, 3.0), cyl(1.6, 0, 3.0, 7, '#3f8a4a', 0, 0, 4.7), cyl(1.05, 0, 2.4, 7, '#3f8a4a', 0, 0, 6.2)],
  }),
  palm: () => {
    const leaves = [blob(0.45, '#5aa83c', 0, 0, 8.1)];
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2;
      const m = new THREE.Matrix4().makeRotationZ(a)
        .multiply(T(1.5, 0, 7.8))
        .multiply(new THREE.Matrix4().makeRotationY(0.35));
      leaves.push(part(new THREE.BoxGeometry(3.2, 0.75, 0.08), '#5aa83c', m));
    }
    return { trunk: [cyl(0.22, 0.15, 8, 6, '#9a7b55', 0, 0, 4)], crown: leaves };
  },
  ipe: () => ({
    trunk: [cyl(0.24, 0.16, 3.2, 6, BARK, 0, 0, 1.6)],
    crown: [blob(2.4, '#ffffff', 0, 0, 4.5, 0.8), blob(1.6, '#ffffff', 1.1, 0.4, 3.9), blob(1.5, '#ffffff', -1, -0.6, 4.1)],
  }),
  shrub: () => ({ trunk: [], crown: [blob(0.95, '#4f9a3e', 0, 0, 0.7, 0.75), blob(0.7, '#4f9a3e', 0.6, 0.25, 0.55, 0.8)] }),
};
const toyGeoCache = new Map();
function toyGeometry(kind) {
  if (!toyGeoCache.has(kind)) {
    const s = (TOY_SPECIES[kind] ?? TOY_SPECIES.broad)();
    toyGeoCache.set(kind, { trunk: s.trunk.length ? merge(s.trunk) : null, crown: merge(s.crown) });
  }
  return toyGeoCache.get(kind);
}
let toyMat;
const toyMaterial = () => (toyMat ??= new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));

/**
 * Árvores low-poly. items: [{ x, y, z, rot, s, sw, kind, color }] (como buildVegetation).
 * models: modelos .glb opcionais (loadModels) — substituem a espécie de mesmo nome.
 */
export function buildToyVegetation(items, models = null) {
  const group = new THREE.Group();
  group.name = 'vegetation-toy';
  const byKind = new Map();
  for (const it of items) (byKind.get(it.kind) ?? byKind.set(it.kind, []).get(it.kind)).push(it);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), zAxis = new THREE.Vector3(0, 0, 1);
  const pos = new THREE.Vector3(), scl = new THREE.Vector3();
  const matrixOf = (it) => {
    q.setFromAxisAngle(zAxis, it.rot);
    const sx = it.s * (it.sw ?? 1);
    return m4.compose(pos.set(it.x, it.y, it.z), q, scl.set(sx, sx, it.s));
  };
  for (const [kind, list] of byKind) {
    if (models?.[kind]) { addModelInstances(group, models[kind], list, matrixOf); continue; }
    const { trunk, crown } = toyGeometry(kind);
    const mk = (geo, tint) => {
      const im = new THREE.InstancedMesh(geo, toyMaterial(), list.length);
      list.forEach((it, i) => { im.setMatrixAt(i, matrixOf(it)); if (tint) im.setColorAt(i, it.color); });
      im.castShadow = true;
      im.frustumCulled = false;
      im.userData.shared = true; // geometria e material ficam em cache
      im.userData.toyKeep = true; // já nas cores do estilo (não satura de novo)
      group.add(im);
    };
    if (trunk) mk(trunk, false);
    mk(crown, true);
  }
  return {
    group,
    update() {},
    dispose() { group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); }); },
  };
}

// ------------------------------------------------------------------ modelos .glb (opcionais)
const MODELS_DIR = new URL('../../assets/models/', import.meta.url).href;
const Y_UP_TO_Z_UP = new THREE.Matrix4().makeRotationX(Math.PI / 2);
let modelsPromise = null;

/**
 * Lê assets/models/models.json e carrega os .glb listados. Formato:
 *   { "car": [{ "file": "sedan.glb", "length": 4.4, "rot": 90 }, ...],
 *     "lamp": { "file": "light-curved.glb", "height": 8, "rot": 0, "center": false }, ... }
 * Tipos: car, lamp, shelter, bench, bin, hydrant, broad, umbrella, conical, palm, ipe, shrub.
 * Tamanho: "height" (m, altura), "length" (m, maior medida horizontal) ou "scale".
 * "rot" (graus, em volta do eixo vertical) acerta a frente: carros com frente para +y,
 * postes com o braço para +x (lado da rua). Sem o arquivo, devolve {} (modelos em código).
 */
export function loadModels() {
  modelsPromise ??= (async () => {
    let manifest;
    try {
      const res = await fetch(MODELS_DIR + 'models.json');
      if (!res.ok) return {};
      manifest = await res.json();
    } catch { return {}; }
    const loader = new GLTFLoader();
    const out = {};
    await Promise.all(Object.entries(manifest).map(async ([kind, spec]) => {
      if (kind.startsWith('_')) return; // comentários
      const variants = [];
      for (const v of [].concat(spec)) {
        try {
          const gltf = await loader.loadAsync(MODELS_DIR + v.file);
          variants.push(prepareModel(gltf.scene, v));
        } catch (e) { console.warn('[modelos] falhou', v.file, e); }
      }
      if (variants.length) out[kind] = variants;
    }));
    console.info('[modelos]', Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])));
    return out;
  })();
  return modelsPromise;
}

// Achata a cena do glTF em partes {geo, mat} já no referencial do mundo (z para cima, metros,
// base no chão, centro em x/y = 0).
function prepareModel(scene, spec) {
  scene.updateMatrixWorld(true);
  const parts = [];
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const geo = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(Y_UP_TO_Z_UP, o.matrixWorld));
    for (const [i, mat] of [].concat(o.material).entries()) {
      // malha com vários materiais: separa cada grupo
      if (Array.isArray(o.material)) {
        const g = geo.groups[i];
        if (!g) continue;
        const sub = geo.clone();
        sub.clearGroups();
        sub.setDrawRange(g.start, g.count);
        parts.push({ geo: sub, mat });
      } else parts.push({ geo, mat });
    }
  });
  const box = new THREE.Box3();
  for (const p of parts) { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); }
  const size = box.getSize(new THREE.Vector3());
  let s = spec.scale ?? 1;
  if (spec.height) s = spec.height / (size.z || 1);
  else if (spec.length) s = spec.length / (Math.max(size.x, size.y) || 1);
  const center = spec.center !== false;
  const fix = new THREE.Matrix4().makeRotationZ(((spec.rot ?? 0) * Math.PI) / 180)
    .multiply(new THREE.Matrix4().makeScale(s, s, s))
    .multiply(T(center ? -(box.min.x + box.max.x) / 2 : 0, center ? -(box.min.y + box.max.y) / 2 : 0, -box.min.z));
  for (const p of parts) {
    p.geo.applyMatrix4(fix);
    p.geo.computeBoundingSphere();
    if (!p.geo.attributes.normal) p.geo.computeVertexNormals();
  }
  return { parts };
}

/** Distribui `items` entre as variantes do modelo e cria uma malha instanciada por parte. */
export function addModelInstances(group, variants, items, matrixOf) {
  const per = variants.map(() => []);
  items.forEach((it, i) => per[Math.abs(Math.floor((it.x ?? i) * 13.7 + (it.y ?? 0) * 7.3 + i)) % variants.length].push(it));
  variants.forEach((v, k) => {
    const list = per[k];
    if (!list.length) return;
    for (const { geo, mat } of v.parts) {
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((it, i) => im.setMatrixAt(i, matrixOf(it)));
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = true;
      im.frustumCulled = false;
      im.userData.shared = true;  // geometria/material do cache de modelos
      im.userData.toyKeep = true; // cores do próprio modelo
      group.add(im);
    }
  });
}
