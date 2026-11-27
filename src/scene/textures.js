// Texturas fotográficas (Poly Haven, CC0) usadas nas ruas, calçadas, paredes e telhados.
// Coordenadas de textura em METROS: cada textura repete conforme o tamanho real dela.
import * as THREE from 'three';

const BASE = new URL('../../assets/textures/', import.meta.url).href;

// tamanho real (m) de cada amostra, conforme assets/textures/sources.json
export const TEXTURES = {
  asphalt: { id: 'asphalt_02', size: 3 },
  sidewalk: { id: 'concrete_tiles', size: 1.85 },
  plaster: { id: 'painted_plaster_wall', size: 2 },
  brick: { id: 'red_brick', size: 1.4 },
  tiles: { id: 'rectangular_facade_tiles', size: 2 },
  concrete: { id: 'concrete_wall_008', size: 2.7 },
  panel: { id: 'concrete_tile_facade', size: 2.1 },
  clay: { id: 'clay_roof_tiles_02', size: 2.5 },
  roof: { id: 'rough_concrete', size: 1.23 },
  bark: { id: 'bark_brown_02', size: 1.1 },
};

const cache = new Map();
const loader = new THREE.TextureLoader();

function load(file, srgb, size) {
  const key = `${file}|${size}`;
  if (cache.has(key)) return cache.get(key);
  let done;
  const ready = new Promise((r) => { done = r; });
  const t = loader.load(BASE + file, () => done(), undefined, () => { console.warn('[tex] falhou', file); done(); });
  t.userData.ready = ready;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / size, 1 / size);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, t);
  return t;
}

/** { map, normalMap } da textura `name`, com repetição em metros (fator `scale` opcional). */
export function texture(name, scale = 1) {
  const { id, size } = TEXTURES[name];
  const map = load(`${id}_diff.jpg`, true, size * scale);
  map.userData.texName = name; // o estilo brinquedo troca a textura pela cor média dela
  return { map, normalMap: load(`${id}_nor.jpg`, false, size * scale) };
}

/** Pré-carrega tudo (para as texturas já estarem prontas quando o mundo aparecer). */
export function preloadTextures(onProgress = () => {}) {
  const names = Object.keys(TEXTURES);
  let done = 0;
  return Promise.all(names.map((n) => {
    const { map, normalMap } = texture(n);
    return Promise.all([map.userData.ready, normalMap.userData.ready]).finally(() => onProgress(++done / names.length));
  }));
}

const means = new Map();
/** Cor média (linear) da textura: para tingir paredes e telhados até a cor desejada. */
export function textureMean(name) {
  if (means.has(name)) return means.get(name);
  const img = texture(name).map.image;
  const out = new THREE.Color(0.5, 0.5, 0.5);
  if (img) {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let r = 0, gg = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
    const k = 255 * (d.length / 4);
    out.setRGB(r / k, gg / k, b / k, THREE.SRGBColorSpace);
    means.set(name, out);
  }
  return out;
}
