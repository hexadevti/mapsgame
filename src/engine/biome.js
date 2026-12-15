// Biomas: que árvores, arbustos e plantas crescem em cada parte do planeta, e como é a mata densa de lá.
//
// Sem base de dados climática: o clima sai de uma aproximação robusta, que basta para escolher a paisagem:
//  - temperatura média anual pela latitude (27 °C no equador, ~10 °C a 45°, abaixo de 0 °C perto de 60°), com a
//    correção da Europa ocidental (corrente do Golfo, +5 °C) e da altitude (−5 °C por 1000 m: serra fica fria);
//  - umidade por caixas de lat/lng das grandes regiões secas, mediterrâneas, de savana e de floresta tropical
//    (desertos: Saara, Arábia, sudoeste dos EUA, Atacama, interior da Austrália...; Caatinga; Cerrado; Mata Atlântica;
//    Amazônia; Congo; sudeste asiático...).
// Com temperatura e umidade sai um dos biomas abaixo (lista ordenada do frio para o quente).
//
// Cada bioma dá:
//  - trees.wood / trees.park: espécies de árvore e peso, na borda das matas e nos parques/jardins da cidade (na
//    cidade entram as ornamentais: ipês, jacarandás, palmeiras, cerejeiras...);
//  - plants.open / plants.under / plants.bed: plantas baixas no gramado aberto, embaixo das matas e nos canteiros;
//  - size: porte típico das árvores; canopy: a mata densa (alturas, cor de base, formas das copas e tons);
//  - ground: cores do chão pintado pela foto (gramado, chão sob as copas, terra, caminho).
// As espécies se agrupam em manchas (como na natureza e nos plantios), mas alternam: dentro de cada mancha uma
// espécie domina e as outras aparecem salpicadas.

export const TREE = {
  BROAD: 0, WIDE: 1, SPRUCE: 2, PINE: 3, STONEPINE: 4, CYPRESS: 5, BIRCH: 6, PALM: 7, DATEPALM: 8, ACACIA: 9,
  EMERGENT: 10, IPE_PINK: 11, IPE_YELLOW: 12, JACARANDA: 13, EUCALYPT: 14, OLIVE: 15, CERRADO: 16, MANGO: 17, MAPLE: 18,
};
export const TREE_N = 19;
export const PLANT = { BUSH: 0, FLOWERS: 1, BED: 2, FERN: 3, GRASS: 4, AGAVE: 5, CACTUS: 6, BANANA: 7, HEATH: 8, PALMETTO: 9, BOXWOOD: 10 };
export const PLANT_N = 11;
// formas de copa na mata densa (vegetation.js/canopyMesh): domo, cone (conífera), guarda-chuva, emergente
export const CROWN = { DOME: 0, CONE: 1, FLAT: 2, TALL: 3 };

// porte de cada espécie em relação à árvore média do bioma (as malhas já têm a altura própria da espécie)
export const TREE_SIZE = [1, 1.05, 1, 0.95, 1, 0.9, 0.95, 0.9, 0.9, 1, 1, 0.9, 0.9, 0.9, 0.95, 0.85, 0.8, 1, 1];

const B = (lat, lng, a, b, c, d) => lat >= a && lat <= b && lng >= c && lng <= d;
const L = (h) => { const n = parseInt(h.slice(1), 16), f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)]; };
const T = TREE, P = PLANT, C = CROWN;

// --------------------------------------------------------------------------------------------- biomas
const BIOMES = {
  tundra: {
    name: 'Tundra / taiga aberta', size: 0.55,
    trees: { wood: [[T.SPRUCE, 5], [T.BIRCH, 3], [T.PINE, 1]], park: [[T.BIRCH, 4], [T.SPRUCE, 4], [T.PINE, 1]] },
    plants: { open: [[P.HEATH, 5], [P.GRASS, 4], [P.BUSH, 2]], under: [[P.HEATH, 4], [P.FERN, 1]], bed: [[P.HEATH, 3], [P.FLOWERS, 1]] },
    canopy: { base: [0.09, 0.19, 0.1], h: [3, 9], floor: 0.45, mix: [[C.CONE, 6, [0.85, 0.95, 1]], [C.DOME, 2, [1.3, 1.25, 0.9]]] },
    ground: { grass: [170, 184, 140], under: [70, 82, 60], soil: [168, 156, 130], path: [206, 202, 188] },
  },
  boreal: {
    name: 'Floresta boreal (taiga)', size: 0.9,
    trees: { wood: [[T.SPRUCE, 7], [T.PINE, 4], [T.BIRCH, 3]], park: [[T.BIRCH, 4], [T.SPRUCE, 3], [T.PINE, 2], [T.MAPLE, 2], [T.BROAD, 1]] },
    plants: { open: [[P.BUSH, 4], [P.GRASS, 3], [P.HEATH, 2], [P.BOXWOOD, 1]], under: [[P.FERN, 5], [P.HEATH, 3], [P.BUSH, 1]], bed: [[P.FLOWERS, 3], [P.BED, 2], [P.BUSH, 2]] },
    canopy: { base: [0.07, 0.17, 0.08], h: [10, 24], floor: 0.42, mix: [[C.CONE, 8, [0.85, 0.95, 1.05]], [C.DOME, 3, [1.35, 1.3, 0.85]]] },
    ground: { grass: [172, 196, 142], under: [52, 70, 48], soil: [176, 162, 136], path: [214, 208, 194] },
  },
  temperate: {
    name: 'Floresta temperada', size: 1,
    trees: { wood: [[T.BROAD, 5], [T.MAPLE, 3], [T.WIDE, 3], [T.SPRUCE, 2], [T.BIRCH, 2], [T.PINE, 1]], park: [[T.BROAD, 4], [T.MAPLE, 3], [T.WIDE, 3], [T.BIRCH, 2], [T.CYPRESS, 1], [T.SPRUCE, 1], [T.IPE_PINK, 0.4]] },
    plants: { open: [[P.BUSH, 4], [P.BOXWOOD, 2], [P.GRASS, 2], [P.FLOWERS, 1]], under: [[P.FERN, 5], [P.BUSH, 3]], bed: [[P.BED, 3], [P.FLOWERS, 3], [P.BOXWOOD, 2]] },
    canopy: { base: [0.19, 0.35, 0.12], h: [12, 26], floor: 0.6, mix: [[C.DOME, 7, [1, 1, 1]], [C.DOME, 3, [1.15, 1.05, 0.8]], [C.CONE, 2, [0.6, 0.78, 0.9]]] },
    ground: { grass: [184, 212, 150], under: [62, 88, 50], soil: [204, 188, 152], path: [222, 216, 200] },
  },
  eastasia: {   // temperado do leste da Ásia (Japão, Coreia, norte da China): cerejeiras e pinheiros nos parques
    name: 'Floresta temperada do leste asiático', size: 0.95,
    trees: { wood: [[T.BROAD, 4], [T.MAPLE, 3], [T.PINE, 3], [T.SPRUCE, 1]], park: [[T.MAPLE, 3], [T.IPE_PINK, 0.6], [T.PINE, 3], [T.BROAD, 2], [T.WIDE, 1]] },
    plants: { open: [[P.BOXWOOD, 4], [P.BUSH, 3], [P.GRASS, 1], [P.FLOWERS, 1]], under: [[P.FERN, 4], [P.BUSH, 3]], bed: [[P.BOXWOOD, 3], [P.FLOWERS, 3], [P.BED, 2]] },
    canopy: { base: [0.16, 0.32, 0.11], h: [10, 24], floor: 0.6, mix: [[C.DOME, 6, [1, 1, 1]], [C.CONE, 3, [0.65, 0.8, 0.9]], [C.FLAT, 1, [0.8, 0.9, 0.9]]] },
    ground: { grass: [180, 208, 148], under: [58, 84, 48], soil: [200, 184, 150], path: [220, 214, 198] },
  },
  steppe: {
    name: 'Estepe / pradaria', size: 0.75,
    trees: { wood: [[T.BROAD, 3], [T.PINE, 3], [T.BIRCH, 2], [T.CYPRESS, 1]], park: [[T.BROAD, 3], [T.CYPRESS, 2], [T.PINE, 2], [T.BIRCH, 2], [T.MAPLE, 1]] },
    plants: { open: [[P.GRASS, 6], [P.HEATH, 3], [P.BUSH, 2]], under: [[P.GRASS, 3], [P.BUSH, 2]], bed: [[P.FLOWERS, 2], [P.BED, 2], [P.HEATH, 2]] },
    canopy: { base: [0.21, 0.32, 0.13], h: [7, 16], floor: 0.55, mix: [[C.DOME, 5, [1, 1, 1]], [C.CONE, 2, [0.7, 0.82, 0.9]]] },
    ground: { grass: [196, 204, 150], under: [84, 96, 62], soil: [212, 194, 156], path: [226, 218, 200] },
  },
  mediterranean: {
    name: 'Mediterrâneo', size: 0.8,
    trees: { wood: [[T.STONEPINE, 4], [T.OLIVE, 3], [T.PINE, 2], [T.WIDE, 2], [T.CYPRESS, 2]], park: [[T.CYPRESS, 3], [T.OLIVE, 3], [T.STONEPINE, 3], [T.PALM, 2], [T.DATEPALM, 2], [T.JACARANDA, 0.4], [T.BROAD, 1]] },
    plants: { open: [[P.HEATH, 4], [P.BUSH, 2], [P.AGAVE, 2], [P.GRASS, 2], [P.BOXWOOD, 1]], under: [[P.HEATH, 4], [P.BUSH, 3], [P.GRASS, 1]], bed: [[P.HEATH, 3], [P.FLOWERS, 3], [P.BOXWOOD, 2], [P.AGAVE, 1]] },
    canopy: { base: [0.17, 0.25, 0.12], h: [6, 15], floor: 0.55, mix: [[C.DOME, 5, [1.1, 1.05, 1]], [C.FLAT, 3, [0.85, 0.95, 0.95]], [C.CONE, 1, [0.7, 0.8, 0.85]]] },
    ground: { grass: [194, 200, 150], under: [86, 92, 64], soil: [214, 190, 150], path: [228, 220, 200] },
  },
  subtropical: {   // subtropical úmido (Sul/Sudeste do Brasil, sudeste dos EUA, sul da China, leste da Austrália)
    name: 'Subtropical úmido', size: 1,
    trees: { wood: [[T.BROAD, 5], [T.WIDE, 3], [T.MANGO, 2], [T.PINE, 2], [T.PALM, 1]], park: [[T.WIDE, 3], [T.IPE_PINK, 0.4], [T.IPE_YELLOW, 0.4], [T.JACARANDA, 0.4], [T.PALM, 2], [T.BROAD, 2], [T.MANGO, 1], [T.PINE, 1]] },
    plants: { open: [[P.BUSH, 3], [P.BOXWOOD, 2], [P.PALMETTO, 1], [P.FLOWERS, 2], [P.GRASS, 1]], under: [[P.FERN, 5], [P.BANANA, 1], [P.BUSH, 2]], bed: [[P.FLOWERS, 4], [P.BED, 2], [P.BOXWOOD, 2], [P.PALMETTO, 1]] },
    canopy: { base: [0.17, 0.34, 0.1], h: [12, 26], floor: 0.62, mix: [[C.DOME, 8, [1, 1, 1]], [C.DOME, 2, [0.8, 0.9, 0.85]], [C.CONE, 1, [0.6, 0.75, 0.85]]] },
    ground: { grass: [182, 212, 146], under: [58, 86, 46], soil: [204, 176, 140], path: [222, 214, 198] },
  },
  savanna: {   // savana / Cerrado: árvores baixas e retorcidas, guarda-chuva das acácias na África
    name: 'Savana / Cerrado', size: 0.7,
    trees: { wood: [[T.CERRADO, 6], [T.ACACIA, 3], [T.PALM, 1]], park: [[T.MANGO, 3], [T.IPE_YELLOW, 0.4], [T.IPE_PINK, 0.4], [T.PALM, 2], [T.CERRADO, 2], [T.ACACIA, 2], [T.WIDE, 1]] },
    plants: { open: [[P.GRASS, 6], [P.BUSH, 2], [P.PALMETTO, 1]], under: [[P.GRASS, 4], [P.BUSH, 2], [P.PALMETTO, 1]], bed: [[P.FLOWERS, 3], [P.BOXWOOD, 2], [P.BED, 1], [P.AGAVE, 1]] },
    canopy: { base: [0.22, 0.32, 0.1], h: [5, 12], floor: 0.5, mix: [[C.DOME, 5, [1.05, 1, 0.9]], [C.FLAT, 3, [1, 1, 0.9]]] },
    ground: { grass: [200, 206, 140], under: [90, 98, 56], soil: [206, 160, 120], path: [226, 214, 194] },
  },
  semiarid: {   // semiárido (Caatinga, Sahel, norte do México): arbustos espinhosos, cactos, árvores baixas
    name: 'Semiárido / Caatinga', size: 0.6,
    trees: { wood: [[T.CERRADO, 5], [T.ACACIA, 4], [T.OLIVE, 1]], park: [[T.ACACIA, 3], [T.MANGO, 2], [T.DATEPALM, 2], [T.PALM, 2], [T.CERRADO, 2], [T.IPE_YELLOW, 0.4]] },
    plants: { open: [[P.CACTUS, 3], [P.GRASS, 3], [P.HEATH, 2], [P.AGAVE, 2], [P.BUSH, 1]], under: [[P.HEATH, 3], [P.CACTUS, 2], [P.GRASS, 2]], bed: [[P.AGAVE, 3], [P.CACTUS, 2], [P.FLOWERS, 2]] },
    canopy: { base: [0.22, 0.27, 0.12], h: [4, 9], floor: 0.45, mix: [[C.DOME, 4, [1.05, 1, 0.9]], [C.FLAT, 3, [1, 0.95, 0.85]]] },
    ground: { grass: [204, 200, 150], under: [104, 102, 70], soil: [214, 180, 138], path: [230, 218, 196] },
  },
  desert: {
    name: 'Deserto', size: 0.6,
    trees: { wood: [[T.DATEPALM, 4], [T.ACACIA, 4], [T.OLIVE, 1]], park: [[T.DATEPALM, 5], [T.PALM, 3], [T.ACACIA, 2], [T.OLIVE, 2]] },
    plants: { open: [[P.AGAVE, 3], [P.HEATH, 3], [P.GRASS, 2], [P.CACTUS, 2]], under: [[P.HEATH, 3], [P.GRASS, 2]], bed: [[P.AGAVE, 3], [P.CACTUS, 2], [P.HEATH, 2], [P.FLOWERS, 1]] },
    canopy: { base: [0.2, 0.26, 0.12], h: [4, 10], floor: 0.45, mix: [[C.DOME, 3, [1.05, 1, 0.9]], [C.FLAT, 3, [1, 0.95, 0.85]]] },
    ground: { grass: [206, 204, 156], under: [110, 108, 76], soil: [222, 196, 152], path: [232, 222, 200] },
  },
  tropical: {   // tropical úmido sem ser floresta fechada (litoral, cidades tropicais): mangueiras, palmeiras, ipês
    name: 'Tropical úmido', size: 1,
    trees: { wood: [[T.BROAD, 4], [T.MANGO, 3], [T.WIDE, 2], [T.PALM, 2], [T.EMERGENT, 1]], park: [[T.MANGO, 3], [T.PALM, 3], [T.IPE_PINK, 0.4], [T.IPE_YELLOW, 0.4], [T.WIDE, 2], [T.JACARANDA, 0.4], [T.BROAD, 1]] },
    plants: { open: [[P.PALMETTO, 2], [P.BANANA, 2], [P.BUSH, 2], [P.FLOWERS, 2], [P.BOXWOOD, 1]], under: [[P.FERN, 4], [P.BANANA, 3], [P.PALMETTO, 2]], bed: [[P.FLOWERS, 4], [P.PALMETTO, 2], [P.BANANA, 1], [P.BED, 2]] },
    canopy: { base: [0.15, 0.33, 0.08], h: [11, 22], floor: 0.62, mix: [[C.DOME, 8, [1, 1, 1]], [C.TALL, 2, [0.9, 1, 0.9]], [C.DOME, 2, [1.15, 1.1, 0.8]]] },
    ground: { grass: [176, 210, 140], under: [52, 84, 40], soil: [200, 160, 126], path: [220, 212, 196] },
  },
  rainforest: {   // floresta tropical fechada (Amazônia, Mata Atlântica, Congo, sudeste asiático)
    name: 'Floresta tropical', size: 1.05,
    trees: { wood: [[T.BROAD, 4], [T.EMERGENT, 3], [T.WIDE, 2], [T.PALM, 2], [T.MANGO, 1]], park: [[T.MANGO, 3], [T.PALM, 3], [T.EMERGENT, 1], [T.IPE_PINK, 0.4], [T.IPE_YELLOW, 0.4], [T.WIDE, 2], [T.JACARANDA, 0.4]] },
    plants: { open: [[P.BANANA, 3], [P.PALMETTO, 3], [P.FERN, 2], [P.FLOWERS, 2], [P.BUSH, 1]], under: [[P.FERN, 5], [P.BANANA, 4], [P.PALMETTO, 3]], bed: [[P.FLOWERS, 4], [P.BANANA, 2], [P.PALMETTO, 2], [P.BED, 1]] },
    canopy: { base: [0.13, 0.32, 0.07], h: [12, 24], floor: 0.6, mix: [[C.DOME, 8, [1, 1, 1]], [C.TALL, 3, [0.9, 1, 0.9]], [C.DOME, 2, [1.2, 1.15, 0.75]], [C.DOME, 2, [0.75, 0.85, 0.8]]] },
    ground: { grass: [168, 206, 132], under: [44, 76, 36], soil: [196, 150, 116], path: [216, 206, 190] },
  },
};

// Austrália: eucaliptos em toda parte (e a mata densa tem o verde acinzentado deles)
const AUSSIE = (b) => {
  const add = (l, w) => [[T.EUCALYPT, w], ...l];
  return { ...b, name: b.name + ' (Austrália)', trees: { wood: add(b.trees.wood, 8), park: add(b.trees.park, 4) },
    canopy: { ...b.canopy, base: b.canopy.base.map((v, i) => v * [1.15, 0.95, 1.2][i]), mix: [[C.DOME, 6, [1.1, 1, 1.15]], ...b.canopy.mix] } };
};
// Américas secas: cactos nos parques também
const AMERICAS_DRY = (b) => ({ ...b, plants: { ...b.plants, bed: [[P.CACTUS, 3], ...b.plants.bed] } });
const cache = new Map();

/** Temperatura média anual aproximada (°C). */
export function meanTemp(lat, lng, elev = 0) {
  const a = Math.abs(lat);
  let t = 27 - 0.0085 * a * a;
  if (B(lat, lng, 43, 71, -11, 40)) t += 5 * Math.min(1, (lng < 20 ? 1 : (40 - lng) / 20));   // corrente do Golfo
  if (B(lat, lng, 40, 70, 90, 180)) t -= 3;                                                     // Sibéria/nordeste asiático
  return t - 0.005 * Math.max(0, elev);   // planaltos: ar mais seco, queda menor que a adiabática úmida
}

/** Bioma em (lat, lng), elev = altitude média (m). Objeto fixo por bioma (guardado). */
export function biomeAt(lat, lng, elev = 0) {
  const t = meanTemp(lat, lng, elev);
  let id;
  const au = B(lat, lng, -45, -10, 112, 155);
  const am = lng < -30;
  if (t < -3) id = 'tundra';
  else if (t < 4) id = 'boreal';
  // regiões mediterrâneas (verão seco): bacia do Mediterrâneo, Califórnia, Chile central, Cabo, sul da Austrália
  else if (B(lat, lng, 31, 45, -10, 37) || B(lat, lng, 32, 41, -124.5, -117.5) || B(lat, lng, -38, -30, -74, -70) || B(lat, lng, -35, -32, 17, 24) || B(lat, lng, -36, -30, 114, 120) || B(lat, lng, -36, -33, 134, 141)) id = t < 7 ? 'temperate' : 'mediterranean';
  // desertos
  else if (B(lat, lng, 15, 31, -17, 34) || B(lat, lng, 13, 31, 34, 60) || B(lat, lng, 25, 37, 50, 72) || B(lat, lng, 24, 30, 69, 75) || B(lat, lng, 37, 46, 75, 112)
    || B(lat, lng, -31, -20, 117, 145) || B(lat, lng, 24, 37, -117, -103) || B(lat, lng, -30, -5, -81, -69.5) || B(lat, lng, -29, -17, 11, 22) || B(lat, lng, 2, 12, 42, 52)) id = 'desert';
  // semiárido: Caatinga, Sahel, norte do México, Kalahari, interior da Austrália (borda do deserto)
  else if (B(lat, lng, -16, -9, -43, -39.5) || B(lat, lng, -9, -3, -43, -36) || B(lat, lng, 11, 17, -17, 38) || B(lat, lng, 20, 30, -108, -98) || B(lat, lng, -27, -17, 20, 28) || B(lat, lng, -34, -18, 115, 148)) id = 'semiarid';
  // estepe / pradaria fria: Ásia central, Patagônia, Grandes Planícies, Anatólia
  else if (B(lat, lng, 38, 54, 46, 95) || B(lat, lng, -52, -38, -72, -64) || B(lat, lng, 31, 50, -110, -100) || B(lat, lng, 37, 41, 30, 44)) id = 'steppe';
  else if (t >= 21) {
    // floresta tropical fechada: Amazônia, Mata Atlântica (faixa litorânea), Congo, sudeste asiático, América Central
    if (B(lat, lng, -12, 5, -79, -50) || B(lat, lng, -29, -5, -49.5, -34) || B(lat, lng, -6, 5, 9, 31) || B(lat, lng, -10, 20, 95, 155) || B(lat, lng, 7, 18, -92, -77)) id = 'rainforest';
    // savana: Cerrado, savanas africanas, norte da Austrália, Índia, Llanos
    else if (B(lat, lng, -24, -3, -60, -41) || B(lat, lng, -25, 15, -17, 42) || B(lat, lng, -20, -10, 120, 150) || B(lat, lng, 8, 28, 70, 88) || B(lat, lng, 2, 10, -73, -62)) id = 'savanna';
    else id = 'tropical';
  } else if (t >= 15) {
    // Cerrado mais alto e mais frio (Brasília ~1100 m) continua savana
    id = B(lat, lng, 30, 46, 124, 146) ? 'eastasia' : B(lat, lng, -21.5, -3, -60, -45) ? 'savanna' : B(lat, lng, -25, 15, -17, 42) && !B(lat, lng, -35, -22, 25, 33) ? 'savanna' : 'subtropical';
  } else id = B(lat, lng, 30, 46, 124, 146) || B(lat, lng, 33, 43, 112, 130) ? 'eastasia' : 'temperate';
  const key = id + (au ? ':au' : '') + (am && (id === 'desert' || id === 'semiarid') ? ':am' : '');
  let b = cache.get(key);
  if (!b) {
    b = { id, ...BIOMES[id] };
    if (au) b = AUSSIE(b);
    if (am && (id === 'desert' || id === 'semiarid')) b = AMERICAS_DRY(b);
    // pesos em listas acumuladas (sorteio rápido)
    const acc = (l) => { let s = 0; const out = l.map(([k, w]) => [k, (s += w)]); for (const e of out) e[1] /= s; return out; };
    b.T = { wood: acc(b.trees.wood), park: acc(b.trees.park) };
    b.P = { open: acc(b.plants.open), under: acc(b.plants.under), bed: acc(b.plants.bed) };
    const cm = b.canopy.mix; let s = 0;
    b.canopy = { ...b.canopy, acc: cm.map((e) => (s += e[1])).map((v) => v / s) };
    cache.set(key, b);
  }
  return b;
}

const h2 = (i, j, s) => { let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(s, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const pick = (acc, u) => { for (let i = 0; i < acc.length; i++) if (u < acc[i][1]) return acc[i][0]; return acc[acc.length - 1][0]; };

/**
 * Espécie de árvore no ponto (wx, wz) do mundo (m). ctx = 'wood' (borda de mata, mata sem foto) ou 'park' (parque,
 * jardim, praça, chão livre). Manchas: em cada célula de ~40 m (mata) ou ~22 m (parque) uma espécie domina; as
 * outras aparecem salpicadas.
 */
export function treeKind(bio, ctx, wx, wz) {
  const acc = bio.T[ctx], cell = ctx === 'wood' ? 40 : 22, dom = ctx === 'wood' ? 0.6 : 0.4;
  // célula torta (borda da mancha não fica reta): desloca pelo ruído de uma grade maior
  const ox = (h2(Math.floor(wx / 97), Math.floor(wz / 97), 31) - 0.5) * cell, oz = (h2(Math.floor(wx / 97), Math.floor(wz / 97), 32) - 0.5) * cell;
  const ci = Math.floor((wx + ox) / cell), cj = Math.floor((wz + oz) / cell);
  const u = h2(Math.round(wx * 2), Math.round(wz * 2), 33);
  return pick(acc, u < dom ? h2(ci, cj, 34) : h2(Math.round(wx * 2), Math.round(wz * 2), 35));
}

/** Porte (escala) de árvore sorteada: idades (jovem / adulta / velha) × porte do bioma × porte da espécie. */
export function treeScale(bio, kind, wx, wz) {
  const u = h2(Math.round(wx * 3), Math.round(wz * 3), 41), v = h2(Math.round(wx * 3), Math.round(wz * 3), 42);
  const age = u < 0.22 ? 0.6 + 0.2 * v : u < 0.86 ? 0.85 + 0.2 * v : 1.05 + 0.15 * v;
  return Math.min(1.2, age * bio.size * TREE_SIZE[kind]);   // porte contido: nada de gigante
}

/** Planta baixa no ponto: ctx = 'open' (gramado), 'under' (sob a mata), 'bed' (canteiro). */
export function plantKind(bio, ctx, wx, wz) {
  const cell = ctx === 'bed' ? 9 : 16;
  const ci = Math.floor(wx / cell), cj = Math.floor(wz / cell), u = h2(Math.round(wx * 3), Math.round(wz * 3), 51);
  return pick(bio.P[ctx], u < 0.55 ? h2(ci, cj, 52) : h2(Math.round(wx * 3), Math.round(wz * 3), 53));
}

/** Variação (0..1) gravada junto com a espécie no 5º campo da lista de plantas: espécie + variação × 0,999. */
export const packKind = (kind, v) => kind + Math.min(0.999, Math.max(0, v)) * 0.999;
export const unpackKind = (f) => { const k = Math.floor(f); return [k, (f - k) / 0.999]; };

/** Ruído de mancha (0..1) em células de `cell` m, suavizado (para canteiros e moitas agrupadas). */
export function patchNoise(wx, wz, cell, seed) {
  const fx = wx / cell, fz = wz / cell, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
  const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
  const a = h2(i, j, seed), b = h2(i + 1, j, seed), c = h2(i, j + 1, seed), d = h2(i + 1, j + 1, seed);
  return (a * (1 - su) + b * su) * (1 - sv) + (c * (1 - su) + d * su) * sv;
}
