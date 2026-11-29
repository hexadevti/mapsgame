// Dados do OSM (tiles vetoriais do OpenMapTiles): categorias que podem ser escondidas uma a uma (grupo "Dados do
// OSM" no painel de camadas), para avaliar o que vale mostrar. O filtro age no tile decodificado, antes de
// qualquer uso (chão pintado, prédios, ruas realistas, árvores), então esconder uma categoria tira ela de tudo.
//
// Regra fixa, independente das escolhas: estação ferroviária subterrânea não é desenhada. A camada `building`
// do OpenMapTiles não traz `layer` nem `tunnel`, então uma estação enterrada (ex.: Paulista, Linha 4:
// building=transportation, layer=-5) viraria um caixote de 5 m sobre a avenida. O OpenMapTiles põe o POI do
// mesmo objeto (com `layer`) num ponto dentro do polígono: polígono que contém o POI de uma estação ferroviária
// com layer < 0 está debaixo da terra. Estação de superfície ou elevada (layer >= 0, ex.: Santana, layer=3)
// é a categoria "Estações" abaixo.

// `group` é o subgrupo dentro de "Dados do OSM" no painel
export const OSM_CATS = [
  { id: 'buildings', group: 'Construções', name: 'Prédios', desc: 'camada building (todos os prédios, menos as estações)' },
  { id: 'stations', group: 'Construções', name: 'Estações', desc: 'estação de trem/metrô de superfície ou elevada (as subterrâneas nunca aparecem)' },
  { id: 'mainRoads', group: 'Transporte', name: 'Vias principais', desc: 'vias expressas, avenidas, ruas coletoras e corredores de ônibus' },
  { id: 'localRoads', group: 'Transporte', name: 'Vias locais', desc: 'ruas de bairro e vias de serviço (acesso, estacionamento)' },
  { id: 'paths', group: 'Transporte', name: 'Caminhos', desc: 'calçadões, trilhas e estradas de terra' },
  { id: 'rail', group: 'Transporte', name: 'Trilhos', desc: 'trem, metrô e monotrilho de superfície ou elevado (os em túnel nunca aparecem)' },
  { id: 'water', group: 'Água', name: 'Lagos e represas', desc: 'áreas de água, inclusive rios largos (camada water)' },
  { id: 'waterways', group: 'Água', name: 'Rios e córregos', desc: 'linhas de rio, canal e córrego (camada waterway)' },
  { id: 'landcover', group: 'Vegetação e solo', name: 'Cobertura do solo', desc: 'matas, gramados, areia, rocha (camada landcover)' },
  { id: 'parks', group: 'Vegetação e solo', name: 'Parques', desc: 'parques e áreas protegidas (camada park)' },
  { id: 'landuse', group: 'Vegetação e solo', name: 'Uso do solo', desc: 'residencial, comercial, industrial, escolas, cemitérios, quadras (camada landuse)' },
  { id: 'trees', group: 'Vegetação e solo', name: 'Árvores', desc: 'árvores geradas em matas, parques e cemitérios' },
];

const MAIN = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'busway', 'bus_guideway']);
const PATHS = new Set(['path', 'track', 'pedestrian', 'footway', 'cycleway', 'steps', 'bridleway']);
/** Categoria de uma feição da camada transportation. */
const transCat = (p) => (p.class === 'rail' || p.class === 'transit' ? 'rail' : MAIN.has(p.class) ? 'mainRoads' : PATHS.has(p.class) ? 'paths' : 'localRoads');
export const ROAD_CATS = ['mainRoads', 'localRoads', 'paths', 'rail'];

function inRings(x, y, rings) {
  let c = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[i], [bx, by] = r[j];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) c = !c;
  }
  return c;
}

/** Prédios do tile sem as estações subterrâneas (e sem os prédios comuns / as estações de superfície, se pedido). */
function buildings(B, P, dropBuildings, dropStations) {
  const under = [], surface = [];
  if (P) {
    const s = B.extent / P.extent;
    for (const ft of P.features) {
      if (ft.props.class !== 'railway') continue;
      const to = Number(ft.props.layer) < 0 ? under : surface;
      for (const r of ft.geom) for (const q of r) to.push([q[0] * s, q[1] * s]);
    }
  }
  const has = (pts, ft) => pts.some((q) => inRings(q[0], q[1], ft.geom));
  const features = B.features.filter((ft) => {
    if (ft.type !== 3) return !dropBuildings;
    if (under.length && has(under, ft)) return false;
    const station = surface.length > 0 && has(surface, ft);
    return station ? !dropStations : !dropBuildings;
  });
  return { ...B, features };
}

const memo = new WeakMap();
/** Tile decodificado -> o mesmo tile com as categorias de `hide` (Set de ids) removidas. Memorizado. */
export function filterTile(layers, hide) {
  if (!layers || !layers.building && !layers.transportation && !hide.size) return layers;
  const key = [...hide].sort().join(',');
  let m = memo.get(layers);
  if (!m) memo.set(layers, (m = new Map()));
  let out = m.get(key);
  if (out) return out;
  out = { ...layers };
  if (layers.building) out.building = buildings(layers.building, layers.poi, hide.has('buildings'), hide.has('stations'));
  if (layers.transportation && ROAD_CATS.some((c) => hide.has(c))) {
    const T = layers.transportation;
    out.transportation = { ...T, features: T.features.filter((ft) => !hide.has(transCat(ft.props))) };
  }
  for (const [cat, name] of [['water', 'water'], ['waterways', 'waterway'], ['landcover', 'landcover'], ['parks', 'park'], ['landuse', 'landuse']]) {
    if (hide.has(cat)) delete out[name];
  }
  m.set(key, out);
  return out;
}
