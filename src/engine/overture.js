// Prédios do Overture Maps (camada "Prédios Overture"), no lugar dos prédios do tile OpenStreetMap.
//
// O Overture publica, a cada mês, um buildings.pmtiles do mundo inteiro (zoom 0 a 14), que junta os prédios do
// OpenStreetMap com plantas detectadas em imagem (Microsoft, Google, Esri) e alturas de outras fontes. Regras
// do esquema (https://docs.overturemaps.org/schema/reference/buildings/), conferidas em tiles reais:
//
//  1. Duas camadas: `building` (a planta do prédio) e `building_part` (volumes de um prédio modelado em partes).
//     Prédio com has_parts = true não é extrudado: quem tem a forma são as partes. É o mesmo papel do hide_3d
//     do OpenMapTiles.
//  2. Altura: `height` (m, do chão ao topo). Sem ela, `num_floors` x 3,66 m (mesmo pé-direito do tile atual).
//     Sem as duas, 5 m, o mesmo "não sei" do tile atual; a camada "Altura estimada" trata os dois do mesmo jeito.
//  3. Base: `min_height` (m), ou `min_floor` x 3,66 m: o volume começa acima do chão (passarela, torre sobre pódio).
//  4. Subterrâneo não é desenhado: is_underground = true, ou `level` negativo (abaixo do nível do chão). O
//     is_underground vem false em estações de metrô (Paulista: level -5, sem altura) e garagens (level -1, ~3 m),
//     que viravam caixas sobre a rua. Fica só o level negativo com altura de prédio de verdade (>= 12 m): é erro
//     de marcação numa torre que existe.
//  5. Cor: `facade_color`, quando há.
//  6. A versão sai no nome do arquivo e as antigas são apagadas: a atual vem do catálogo do Overture.
//
// A saída tem o formato da camada `building` do OpenMapTiles (render_height, render_min_height, hide_3d,
// colour): o resto do engine não sabe de onde o prédio veio.

import { decodeTile } from './tiles.js';
import { PMTiles } from './pmtiles.js';

const CATALOG = 'https://stac.overturemaps.org/catalog.json';
const FILE = (release, theme) => `https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${release}/${theme}.pmtiles`;
const FALLBACK = '2026-11-18.0'; // se o catálogo não responder
const FLOOR = 3.66, DEFAULT_H = 5;
const WANTED = new Set(['building', 'building_part']);

let releaseP = null;
const archives = new Map();
/** Arquivo de um tema do Overture (buildings, base…) na versão atual; um leitor por tema. */
export function overtureArchive(theme) {
  let p = archives.get(theme);
  if (!p) {
    releaseP ??= fetch(CATALOG).then((r) => r.json()).then((j) => j.latest || FALLBACK, () => FALLBACK);
    archives.set(theme, (p = releaseP.then((rel) => new PMTiles(FILE(rel, theme)))));
  }
  return p;
}
const archive = () => overtureArchive('buildings');

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

/** Tile do Overture -> camada `building` no formato do OpenMapTiles. */
export function adapt(layers) {
  const features = [];
  let extent = 4096;
  for (const name of ['building', 'building_part']) {
    const ly = layers[name];
    if (!ly) continue;
    extent = ly.extent;
    for (const ft of ly.features) {
      const p = ft.props;
      if (ft.type !== 3 || p.is_underground) continue;                                    // regra 4
      if (Number(p.level) < 0 && !(num(p.height) >= 12)) continue;                       // regra 4 (level)
      const mh = num(p.min_height) || num(p.min_floor) * FLOOR;                          // regra 3
      let h = num(p.height) || num(p.num_floors) * FLOOR + (num(p.num_floors) ? mh : 0); // regra 2
      if (!h) h = mh + DEFAULT_H;
      const props = { render_height: h, render_min_height: mh };
      if (name === 'building' && p.has_parts) props.hide_3d = true;                      // regra 1
      if (typeof p.facade_color === 'string') props.colour = p.facade_color;             // regra 5
      features.push({ type: 3, props, geom: ft.geom });
    }
  }
  return { extent, features };
}

const cache = new Map();
/** Camada `building` do Overture para um tile, ou null se o arquivo não tem esse tile. */
export function overtureBuildings(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let p = cache.get(key);
  if (p) { cache.delete(key); cache.set(key, p); return p; }
  p = archive().then((a) => a.tile(z, x, y)).then((buf) => (buf ? adapt(decodeTile(buf, WANTED)) : null));
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  while (cache.size > 24) cache.delete(cache.keys().next().value);
  return p;
}

const INFRA = new Set(['infrastructure']), infraCache = new Map();
/**
 * Camada `infrastructure` do tema `base` (base.pmtiles, zoom até 13) no tile do Overture que cobre z/x/y:
 * { z, x, y, extent, features } (z, x, y do tile lido). Estacionamentos (parking.js) e iluminação (lighting.js)
 * leem o mesmo tile, baixado e decodificado uma vez.
 */
export async function overtureInfra(z, x, y) {
  const a = await overtureArchive('base'), h = await a.header();
  const bz = Math.min(z, h.maxZoom), s = z - bz, bx = x >> s, by = y >> s, key = `${bz}/${bx}/${by}`;
  let p = infraCache.get(key);
  if (p) { infraCache.delete(key); infraCache.set(key, p); return p; }
  p = a.tile(bz, bx, by).then((buf) => {
    const ly = buf ? decodeTile(buf, INFRA).infrastructure : null;
    return { z: bz, x: bx, y: by, extent: ly?.extent || 4096, features: ly?.features || [] };
  });
  p.catch(() => infraCache.delete(key));
  infraCache.set(key, p);
  while (infraCache.size > 6) infraCache.delete(infraCache.keys().next().value);
  return p;
}
