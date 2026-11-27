// MapsGame — visualizador de cidades 3D.
//
// Fluxo: menu (cidade ou busca) → visão de cima, clique num ponto → o cenário em volta é
// montado (ruas, calçadas, sinalização, prédios com fachada, telhados pela foto de satélite,
// árvores e mobiliário urbano) → câmera livre para explorar:
//   botão esquerdo = pan, direito = girar/inclinar, meio = orbitar, roda = zoom no cursor,
//   WASD/setas = voar (E/Q sobe/desce), sem modos para alternar.
// Os modos de jogo (avião e carro) ficam em src/games/ para voltar depois.
// Dois estilos visuais (tecla T): realista (texturas fotográficas) e brinquedo (low-poly, cores
// chapadas, modelos .glb opcionais em assets/models/). Trocar remonta o cenário com os mesmos dados.
import { CITIES } from './cities.js';
import { fetchRoads, fetchBuildings, fetchGreen } from './scene/osm.js';
import { buildBuildings } from './scene/buildings.js';
import { fetchTileArea } from './scene/tiles.js';
import { preloadTextures } from './scene/textures.js';
import { loadDemArea } from './scene/dem.js';
import { registerGroundProtocol } from './ground.js';
import { SATELLITE_URL, SATELLITE_ATTRIBUTION } from './imagery.js';
import { buildWorld } from './scene/world.js';
import { loadSatArea, detectTrees } from './scene/satellite.js';
import { buildProps } from './scene/props.js';
import { buildLawn } from './scene/lawn.js';
import { SceneLayer } from './scene/layer.js';
import { stylize, loadModels } from './scene/toy.js';

const DEG = Math.PI / 180;
const M_PER_DEG_LAT = 111320;
const EARTH_CIRCUMFERENCE = 40075016.686;
const FOV = 60;               // campo de visão vertical (graus)
const RADIUS = 800;           // raio (m) do cenário montado em volta do ponto escolhido
const FIRST_RADIUS = 400;     // ao abrir: monta primeiro essa área menor (fica pronta antes) e completa depois
const REFRESH_MARGIN = 250;   // remonta quando o foco chega a essa distância da borda
const FLY_CAMERA_DIST = 30;   // distância do "centro" do MapLibre à câmera no passeio
const FLY_MAX_PITCH = 80;     // acima de ~82° o MapLibre perde prédios perto da câmera
const EYE = 1.7;              // altura mínima do olho sobre o chão (m)

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- Mapa
registerGroundProtocol(maplibregl);
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [CITIES[0].lng, CITIES[0].lat],
  zoom: 15,
  pitch: 60,
  maxPitch: 85,
  maxZoom: 22,
  centerClampedToGround: true,
  attributionControl: { compact: true },
});
map.doubleClickZoom.disable();

// O estilo referencia alguns ícones que não existem no sprite: usa um pixel transparente
map.on('styleimagemissing', (e) => {
  if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
});

let resolveMapReady;
const mapReady = new Promise((r) => { resolveMapReady = r; });

map.on('load', () => {
  map.setVerticalFieldOfView(FOV);
  map.addSource('terrain', {
    type: 'raster-dem',
    tiles: ['ground://{z}/{x}/{y}'], // relevo sem os "morrinhos" de prédios/árvores (ver ground.js)
    encoding: 'terrarium',
    tileSize: 256,
    maxzoom: 14,
    attribution: 'Relevo: Mapzen / AWS Terrain Tiles',
  });
  map.setTerrain({ source: 'terrain', exaggeration: 1 });
  // prédios do mapa: aparecem fora da área montada (horizonte)
  if (map.getLayer('building-3d')) {
    map.setLayerZoomRange('building-3d', 0, 24);
    map.setPaintProperty('building-3d', 'fill-extrusion-opacity', 1);
  }
  addFarLayers();
  addDataLayers();
  // símbolos de nível de rua poluem a vista (e estouram um limite de ícones em cidades densas)
  const STREET_SYMBOLS = /^(poi_|road_one_way|highway-name|highway-shield|road_shield)/;
  for (const layer of map.getStyle().layers) {
    if (layer.type === 'symbol' && STREET_SYMBOLS.test(layer.id)) map.setLayoutProperty(layer.id, 'visibility', 'none');
  }
  applyMapStyle(); // céu e prédios do mapa no estilo escolhido
  applyMapLayers(); // camadas escolhidas no painel (foto, relevo…)
  resolveMapReady();
});

// ---------------------------------------------------------------- Estado
// menu | picking | loading | exploring | error
let state = 'menu';
let currentPlace = null;
const layer = new SceneLayer();
let world = null;
let refreshing = false;
// montagem em andamento (inicial ou vizinhança): { ll, radius, ctrl, t }. Se o foco da câmera sai da
// área dela, é cancelada (consultas e montagem) e a área nova passa na frente.
let job = null;
function startJob(ll, radius) {
  job?.ctrl.abort();
  job = { ll, radius, ctrl: new AbortController(), t: performance.now() };
  return job;
}
const isAbort = (e) => e?.name === 'AbortError';
let refreshRetryAt = 0;

// ---------------------------------------------------------------- Estilo visual
const STYLES = { real: '📷 Realista', toy: '🧸 Brinquedo' };
const savedStyle = localStorage.getItem('mapsgame.style');
const styleParam = new URLSearchParams(location.search).get('style');
let style = STYLES[styleParam] ? styleParam : (STYLES[savedStyle] ? savedStyle : 'real');
let restyling = false;

// ---------------------------------------------------------------- Escolha do ponto
async function startPicking(place) {
  currentPlace = place;
  stopFreeCam();
  state = 'picking';
  hideMenu();
  hideMessage();
  await mapReady;
  setMapLayersVisible(true);
  map.jumpTo({ center: [place.lng, place.lat], zoom: world ? map.getZoom() : 15.5, pitch: 0, bearing: 0, roll: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 } });
  document.body.classList.add('picking');
  $('pick-banner').classList.remove('hidden');
  $('viewer-ui').classList.add('hidden');
}

function endPicking() {
  document.body.classList.remove('picking');
  $('pick-banner').classList.add('hidden');
}

let pointerDown = null;
map.getCanvas().addEventListener('pointerdown', (e) => { pointerDown = [e.clientX, e.clientY]; });
map.getCanvas().addEventListener('pointerup', (e) => {
  if (state !== 'picking' || !pointerDown || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - pointerDown[0], e.clientY - pointerDown[1]);
  pointerDown = null;
  if (moved > 6) return; // foi um arrasto, não um clique
  const rect = map.getCanvas().getBoundingClientRect();
  const ll = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
  openScene({ lng: ll.lng, lat: ll.lat });
});

// ---------------------------------------------------------------- Montagem do cenário
// Progresso da montagem: cada etapa tem um peso; downloads informam a fração já baixada.
const TASKS = [
  ['roads', 'Ruas e sinalização (OpenStreetMap)', 18],
  ['buildings', 'Contornos dos prédios', 14],
  ['green', 'Parques, praças e água', 5],
  ['dem', 'Relevo', 8],
  ['sat', 'Fotos aéreas (cores e árvores)', 14],
  ['textures', 'Texturas', 5],
  ['streets', 'Ruas, calçadas e esquinas', 14],
  ['houses', 'Prédios e casas', 12],
  ['green3d', 'Gramados, árvores e mobiliário', 10],
];
function makeProgress(onChange) {
  const frac = Object.fromEntries(TASKS.map(([k]) => [k, 0]));
  const state = Object.fromEntries(TASKS.map(([k]) => [k, 'wait']));
  const T0 = performance.now(), t = {}; // tempos de cada etapa (início–fim, em s desde o começo)
  const mark = (k, end) => { const v = +((performance.now() - T0) / 1000).toFixed(1); t[k] ??= [v, v]; if (end) t[k][1] = v; };
  const total = TASKS.reduce((s, t) => s + t[2], 0);
  const emit = () => onChange({
    value: TASKS.reduce((s, [k, , w]) => s + w * frac[k], 0) / total,
    tasks: TASKS.map(([k, label]) => ({ key: k, label, state: state[k], frac: frac[k] })),
  });
  const api = {
    set(k, f) { frac[k] = Math.max(frac[k], Math.min(1, f)); if (state[k] === 'wait') state[k] = 'run'; mark(k); emit(); },
    start(k) { state[k] = 'run'; mark(k); emit(); },
    done(k, ok = true) { frac[k] = 1; state[k] = ok ? 'done' : 'fail'; mark(k, true); emit(); },
    log() { console.info('[tempos]', JSON.stringify(t), `total ${((performance.now() - T0) / 1000).toFixed(1)} s`); },
    track(k, promise) { api.start(k); return promise.then((v) => { api.done(k); return v; }, (e) => { api.done(k, false); throw e; }); },
  };
  emit();
  return api;
}

// onEarly(build): chamado quando chega a primeira parte (prédios ou ruas, com o relevo) e a outra ainda não;
// quem quiser a prévia chama build()
async function buildScene(ll, onProgress = () => {}, radius = RADIUS, pre = null, onEarly = null, signal = null) {
  const P = makeProgress(onProgress);
  // área já montada antes (prefetch): só instalar
  const built = pre?.built ? await pre.built.catch(() => null) : null;
  if (built?.style === style) { for (const [k] of TASKS) P.done(k); return built; }
  built?.dispose();
  // dados baixados antes; se falharam ou vieram sem prédios, baixa de novo
  let data = pre?.data ? await pre.data.catch(() => null) : null;
  if (data && !data.osmB) data = null;
  if (data) for (const [k] of TASKS.slice(0, 6)) P.done(k);
  data ??= await fetchArea(ll, P, radius, onEarly && ((part) => onEarly(() => buildEarly(ll, radius, part))), signal);
  const w = await assemble(data, P, signal);
  P.log();
  return w;
}

// Dados do lugar (OSM, relevo, foto aérea, texturas). Ficam guardados no mundo (w.data) para
// remontar o cenário em outro estilo sem baixar de novo.
// URL dos tiles vetoriais que o mapa usa (os mesmos ficam no cache do navegador)
function mapTileUrl() {
  try { return map.getSource(map.getLayer('building-3d')?.source ?? 'openmaptiles')?.tiles?.[0] ?? null; } catch { return null; }
}

// onFirst({ osm?, osmB?, osmG? }): a primeira parte chegou (já com relevo e texturas). Normalmente são
// os tiles do mapa (ruas, prédios e verde de uma vez, em < 1 s); sem eles, o que vier antes do Overpass.
async function fetchArea(ll, P, radius = RADIUS, onFirst = null, signal = null) {
  const soft = (k, what) => (e) => { console.warn(`[${what}]`, e); P.done(k, false); return null; };
  // versão simplificada da área a partir dos tiles do mapa: prévia imediata e reserva se o Overpass falhar
  const tiles = fetchTileArea(ll.lng, ll.lat, radius, mapTileUrl()).catch((e) => { console.warn('[tiles]', e); return null; });
  const roads = P.track('roads', fetchRoads(ll.lng, ll.lat, radius, undefined, signal));
  // prédios próprios (se falhar, ficam os do MapLibre)
  const buildings = P.track('buildings', fetchBuildings(ll.lng, ll.lat, radius, signal)).catch(soft('buildings', 'prédios'));
  const textures = P.track('textures', Promise.all([preloadTextures((f) => P.set('textures', f)), style === 'toy' ? loadModels() : null]));
  const dem = P.track('dem', loadDemArea(ll.lng, ll.lat, radius * 1.5, (f) => P.set('dem', f)));
  // foto aérea: só como dado (cor dos telhados, árvores, gramados); nunca aparece na tela
  const sat = P.track('sat', loadSatArea(ll.lng, ll.lat, radius, (f) => P.set('sat', f))).catch(soft('sat', 'sat'));
  if (onFirst) {
    let roadsIn = false, buildingsIn = false, shown = false;
    roads.then(() => { roadsIn = true; }, () => {});
    buildings.then((b) => { buildingsIn = !!b; });
    const show = (part) => { if (shown || signal?.aborted) return; shown = true; try { onFirst(part); } catch (e) { console.error('[prévia]', e); } };
    const ready = Promise.all([dem, textures]);
    Promise.all([tiles, ready]).then(([t]) => { if (t && !(roadsIn && buildingsIn)) show(t); }, () => {});
    Promise.all([buildings, ready]).then(([osmB]) => { if (osmB && !roadsIn) show({ osmB }); }, () => {});
    Promise.all([roads, ready]).then(([osm]) => { if (!buildingsIn) show({ osm }); }, () => {});
  }
  // Overpass fora do ar: fica com as ruas dos tiles (o cenário sai marcado como parcial e o loop tenta de novo)
  const roadsOrTiles = roads.catch(async (e) => {
    if (signal?.aborted) throw e;
    const t = await tiles;
    if (!t?.osm.elements.length) throw e;
    console.warn('[ruas] Overpass falhou, usando as ruas dos tiles do mapa:', e.message);
    return t.osm;
  });
  let [osm, osmB, osmG] = await Promise.all([
    roadsOrTiles, buildings,
    // parques, praças e gramados (se falhar, sobra só o que a foto mostra)
    P.track('green', fetchGreen(ll.lng, ll.lat, radius, signal)).catch(soft('green', 'verde')),
    textures, dem, sat,
  ]);
  signal?.throwIfAborted();
  const t = (osmB && osmG) ? null : await tiles;
  if (!osmB && t?.osmB.elements.length) { osmB = t.osmB; console.warn('[prédios] usando os dos tiles do mapa'); }
  osmG ??= t?.osmG ?? null;
  return { ll, radius, osm, osmB, osmG };
}

// Prévia com o que chegou primeiro, sobre o relevo:
//  - os tiles do mapa: ruas, prédios (altura e contorno) e verde, sem os detalhes do OpenStreetMap;
//  - só os prédios (as ruas ainda estão chegando): saem um pouco menos precisos (sem as calçadas para
//    recuar e sem saber qual lado é a frente);
//  - só as ruas: no lugar dos nossos prédios ficam os blocos simples do mapa.
// O cenário completo substitui a prévia quando chega o resto.
function buildEarly(ll, radius, { osm = null, osmB = null, osmG = null }) {
  // a montagem altera os dados (o cenário completo usa os originais)
  const fromTiles = !!osm?.fromTiles;
  osm = osm ? structuredClone(osm) : { elements: [] };
  osmB = osmB ? structuredClone(osmB) : null;
  osmG = osmG ? structuredClone(osmG) : null;
  const w = buildWorld(osm, ll, { radius, clipRadius: radius + 300, buildings: osmB, green: osmG });
  w.radius = radius;
  w.partial = true; // se o completo falhar, o loop remonta
  w.early = true;
  w.waiting = fromTiles ? 'Refinando os detalhes…' : osmB ? 'Montando as ruas…' : 'Carregando os prédios…';
  if (osmB) {
    try {
      const b = buildBuildings(osmB, w);
      w.group.add(b.group);
      w.buildings = b;
      const disposeWorld = w.dispose;
      w.dispose = () => { disposeWorld(); b.dispose(); };
    } catch (e) { console.error('[prévia]', e); }
  }
  if (style === 'toy') stylize(w.group);
  w.style = style;
  console.info(`[prévia] ${fromTiles ? 'tiles do mapa' : osmB ? 'prédios antes das ruas' : 'ruas antes dos prédios'}`);
  return w;
}

// Monta o cenário no estilo atual. Os dados são copiados (a montagem pode alterá-los).
async function assemble(data, P, signal = null) {
  const { ll } = data;
  const radius = data.radius ?? RADIUS;
  const [osm, osmB, osmG] = [data.osm, data.osmB, data.osmG].map((d) => (d ? structuredClone(d) : d));
  const models = style === 'toy' ? await loadModels() : null;
  // entre as etapas: cancelada (a câmera foi para outra área)? para aqui
  const step = async (k) => { signal?.throwIfAborted(); P.start(k); await new Promise((r) => setTimeout(r, 30)); signal?.throwIfAborted(); };
  await step('streets');
  const t0 = performance.now();
  const w = buildWorld(osm, ll, { radius, clipRadius: radius + 300, buildings: osmB, green: osmG });
  w.radius = radius;
  P.done('streets');
  let buildings = null;
  await step('houses');
  if (osmB) {
    try {
      buildings = buildBuildings(osmB, w);
      w.group.add(buildings.group);
      w.buildings = buildings;
      console.info('[prédios]', JSON.stringify(buildings.stats));
    } catch (e) { console.error('[prédios]', e); }
  }
  P.done('houses', !!buildings);
  // prédios não vieram, ou ruas/prédios saíram dos tiles (Overpass fora): o loop remonta depois
  w.partial = !buildings || !!osm?.fromTiles || !!osmB?.fromTiles;
  await step('green3d');
  const t1 = performance.now();
  let lawn = null;
  try {
    lawn = buildLawn(w, osmG, radius);
    w.group.add(lawn.group);
    console.info('[gramado]', JSON.stringify(lawn.stats));
  } catch (e) { console.error('[gramado]', e); }
  const props = buildProps(w, detectTrees(w, radius), lawn, { style, models });
  w.group.add(props.group);
  if (style === 'toy') stylize(w.group);
  P.done('green3d');
  w.data = data;
  w.style = style;
  // a cada quadro: vento, detalhe das árvores perto do foco, tufos de grama perto do olho
  w.tick = style === 'toy'
    ? (time, fx, fy) => props.update(time, fx, fy)
    : (time, fx, fy, eye) => { props.update(time, fx, fy); lawn?.update(eye); };
  const disposeWorld = w.dispose;
  w.dispose = () => { disposeWorld(); props.dispose(); lawn?.dispose(); buildings?.dispose(); };
  console.info('Cenário:', JSON.stringify(w.stats), `${Math.round(t1 - t0)} ms`, '| objetos:', JSON.stringify(props.counts),
    `${Math.round(performance.now() - t1)} ms`);
  return w;
}

const ICON = { wait: '○', run: '◌', done: '✓', fail: '!' };
function renderProgress({ value, tasks }) {
  $('progress').classList.remove('hidden');
  $('progress-bar').style.width = `${(value * 100).toFixed(1)}%`;
  $('progress-pct').textContent = `${Math.round(value * 100)}%`;
  const list = $('progress-list');
  list.replaceChildren(...tasks.map((t) => {
    const li = document.createElement('li');
    li.className = t.state;
    const pct = t.state === 'run' && t.frac > 0 ? ` ${Math.round(t.frac * 100)}%` : '';
    li.textContent = `${ICON[t.state]} ${t.label}${pct}`;
    return li;
  }));
  const run = tasks.find((t) => t.state === 'run');
  $('message-text').textContent = run ? `${run.label}…` : '';
}

function installWorld(w) {
  if (!map.getLayer(layer.id)) map.addLayer(layer);
  const old = world;
  cache = cache.filter((c) => c !== w);
  world = w;
  if (old && old !== w) cacheWorld(old, false); // a anterior continua na tela
  syncScene();
  setMapLayersVisible(false);
}

// Versão rústica de longe (como o Google Maps): fora da área montada, só o essencial em 3D e cores
// chapadas — blocos dos prédios do mapa, manchas verdes e as ruas principais (com largura em metros).
// Nada de rótulos nem do desenho 2D do mapa. Só aparecem explorando.
const FAR_LAYERS = ['far-green', 'far-park', 'far-roads'];
const FAR_COLORS = {
  real: { green: '#6f8a55', road: '#8a8781', buildings: [0, '#d6cfc3', 25, '#c4bdb2', 60, '#aeb3b6', 120, '#9ea8b0'] },
  toy: { green: '#9cc97a', road: '#a3a8b0', buildings: [0, '#f1d3b0', 20, '#e9b9a0', 45, '#b9d4e8', 90, '#cfd8f0'] },
};
const ROAD_M = ['match', ['get', 'class'], 'motorway', 20, 'trunk', 16, 'primary', 13, 'secondary', 11, 9];
function addFarLayers() {
  const src = map.getLayer('building-3d')?.source ?? 'openmaptiles';
  const before = map.getLayer('building-3d') ? 'building-3d' : undefined;
  const hidden = { visibility: 'none' };
  map.addLayer({ id: 'far-green', type: 'fill', source: src, 'source-layer': 'landcover', layout: hidden,
    filter: ['match', ['get', 'class'], ['grass', 'wood', 'farmland', 'wetland'], true, false],
    paint: { 'fill-color': FAR_COLORS[style].green } }, before);
  map.addLayer({ id: 'far-park', type: 'fill', source: src, 'source-layer': 'park', layout: hidden,
    paint: { 'fill-color': FAR_COLORS[style].green } }, before);
  map.addLayer({ id: 'far-roads', type: 'line', source: src, 'source-layer': 'transportation',
    filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'], true, false],
    layout: { ...hidden, 'line-cap': 'round', 'line-join': 'round' },
    // largura em metros: ~0,55 m/px no zoom 18 nesta latitude, dobrando a cada zoom
    paint: { 'line-color': FAR_COLORS[style].road,
      'line-width': ['interpolate', ['exponential', 2], ['zoom'], 12, ['/', ROAD_M, 35], 20, ['/', ROAD_M, 0.137]] } }, before);
}

// Camadas de dados que dá para ligar por cima de tudo (painel 🗂️ Camadas): a foto de satélite e o
// relevo sombreado, drapeados sobre o relevo 3D. Ficam acima dos preenchimentos do mapa e abaixo das
// ruas, rótulos e prédios.
const DATA_LAYERS = ['data-satellite', 'data-hillshade'];
function addDataLayers() {
  const before = map.getStyle().layers.find((l) => l.type === 'line' || l.type === 'symbol' || l.type === 'fill-extrusion')?.id;
  map.addSource('satellite', { type: 'raster', tiles: [SATELLITE_URL], tileSize: 256, maxzoom: 19, attribution: SATELLITE_ATTRIBUTION });
  map.addLayer({ id: 'data-satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' },
    paint: { 'raster-opacity': 1, 'raster-fade-duration': 150 } }, before);
  // fonte própria para o sombreado (o MapLibre recomenda não dividir a do relevo 3D)
  map.addSource('hillshade-dem', { type: 'raster-dem', tiles: ['ground://{z}/{x}/{y}'], encoding: 'terrarium', tileSize: 256, maxzoom: 14 });
  map.addLayer({ id: 'data-hillshade', type: 'hillshade', source: 'hillshade-dem', layout: { visibility: 'none' },
    paint: { 'hillshade-exaggeration': 0.6, 'hillshade-shadow-color': '#3a3226', 'hillshade-highlight-color': '#fffaf0' } }, before);
}

// O que aparece na tela (painel 🗂️ Camadas, tecla L). Escolhendo o ponto, o mapa aparece inteiro;
// explorando, cada grupo segue a escolha (por padrão: o cenário 3D, os prédios e a versão rústica de longe —
// o mapa e a foto só servem de dados para a montagem).
const LAYER_DEFAULTS = {
  scene: true, 'scene-ground': true, 'scene-buildings': true, 'scene-green': true, 'scene-props': true,
  satellite: false, satOpacity: 1, map: false, labels: false, hillshade: false, mapBuildings: true, far: true,
};
let layerPrefs = { ...LAYER_DEFAULTS };
try { Object.assign(layerPrefs, JSON.parse(localStorage.getItem('mapsgame.layers') ?? '{}')); } catch { /* ignora */ }
function setLayerPref(key, value) {
  layerPrefs[key] = value;
  localStorage.setItem('mapsgame.layers', JSON.stringify(layerPrefs));
  applyMapLayers();
  applySceneLayers();
  hideMapBuildings();
}

// partes do cenário 3D de cada área (grupos nomeados em streets/buildings/lawn/props)
function applySceneLayers() {
  for (const w of [world, ...cache].filter(Boolean)) {
    for (const o of w.group.children) {
      if (o.name === 'buildings') o.visible = layerPrefs['scene-buildings'];
      else if (o.name === 'lawn') o.visible = layerPrefs['scene-green'];
      else if (o.name === 'props') {
        o.visible = layerPrefs['scene-green'] || layerPrefs['scene-props'];
        for (const p of o.children) {
          p.visible = p.name.startsWith('vegetation') ? layerPrefs['scene-green'] : layerPrefs['scene-props'];
        }
      } else o.visible = layerPrefs['scene-ground']; // chão, ruas, calçadas, água, viadutos e placas
    }
  }
  map.triggerRepaint();
}

// Explorando, o mapa (ruas, água, rótulos, prédios) e a foto só servem de dados para montar o 3D:
// com o mapa desligado, as camadas desenhadas ficam ocultas e sobra o fundo (cor neutra) sobre o relevo.
const GROUND_BG = { real: '#b9b4a8', toy: '#cfd9b8' };
const WATER_BG = { real: '#2f5869', toy: '#4fa3c7' }; // perto da cor da água 3D (streets.js)
let mapLayersHidden = false, savedVisibility = null, savedBackground = null, savedWater = null;
function setMapLayersVisible(on) {
  mapLayersHidden = !on;
  applyMapLayers();
}
function applyMapLayers() {
  if (!map.style?._loaded) return; // (isStyleLoaded() fica falso enquanto tiles carregam)
  const on = !mapLayersHidden; // escolhendo o ponto: o mapa inteiro
  const P = layerPrefs;
  const layers = map.getStyle().layers.filter((l) => l.type !== 'background' && l.id !== layer.id && !DATA_LAYERS.includes(l.id));
  savedVisibility ??= Object.fromEntries(layers.map((l) => [l.id, map.getLayoutProperty(l.id, 'visibility') ?? 'visible']));
  const bg = map.getStyle().layers.find((l) => l.type === 'background');
  if (bg) savedBackground ??= { id: bg.id, color: map.getPaintProperty(bg.id, 'background-color') };
  // a água do mapa continua (mar e rios no horizonte, fora da área montada); dentro dela o chão 3D cobre
  const keep = (l) => l.type === 'fill' && l['source-layer'] === 'water';
  savedWater ??= Object.fromEntries(layers.filter(keep).map((l) => [l.id, map.getPaintProperty(l.id, 'fill-color')]));
  const showMap = on || P.map;
  const vis = (b) => (b ? 'visible' : 'none');
  for (const l of layers) {
    const saved = savedVisibility[l.id] ?? 'visible';
    let v;
    if (FAR_LAYERS.includes(l.id)) v = vis(!on && P.far && !P.map); // rústica: só explorando, sem o mapa
    else if (l.id === 'building-3d') v = on ? saved : vis(P.mapBuildings);
    else if (l.type === 'symbol') v = on || P.labels ? saved : 'none';
    else if (keep(l)) v = saved;
    else v = showMap ? saved : 'none';
    map.setLayoutProperty(l.id, 'visibility', v);
  }
  // foto e relevo sombreado: também ao escolher o ponto
  if (map.getLayer('data-satellite')) {
    map.setLayoutProperty('data-satellite', 'visibility', vis(P.satellite));
    map.setPaintProperty('data-satellite', 'raster-opacity', P.satOpacity);
  }
  if (map.getLayer('data-hillshade')) map.setLayoutProperty('data-hillshade', 'visibility', vis(P.hillshade));
  if (map.getLayer(layer.id)) map.setLayoutProperty(layer.id, 'visibility', vis(P.scene));
  for (const [id, c] of Object.entries(savedWater)) if (map.getLayer(id)) map.setPaintProperty(id, 'fill-color', showMap ? c : WATER_BG[style]);
  if (savedBackground) map.setPaintProperty(savedBackground.id, 'background-color', showMap ? savedBackground.color : GROUND_BG[style]);
}

let sceneGen = 0; // muda a cada cenário aberto: montagens em segundo plano antigas são descartadas

async function openScene(ll) {
  sceneGen++;
  dropPrefetch();
  clearCache();
  if (world) world.stale = true; // outro lugar: a cena atual não é guardada 
  endPicking();
  state = 'loading';
  showMessage('Montando a cidade…', 'Baixando os dados do lugar…');
  await mapReady;
  const gen = sceneGen;
  let entered = false;
  const enter = (w) => {
    installWorld(w);
    if (entered) return;
    entered = true;
    hideMessage();
    state = 'exploring';
    $('viewer-ui').classList.remove('hidden');
    $('place-name').textContent = currentPlace?.name ?? '';
    startFreeCam(arrivalPose(ll));
  };
  const endCorner = () => { refreshing = false; $('loading-more').classList.add('hidden'); };
  let progress = renderProgress;
  const j = startJob(ll, FIRST_RADIUS);
  try {
    // os prédios chegaram antes das ruas: já entra com eles e monta o resto no canto
    const early = (build) => {
      if (gen !== sceneGen || state !== 'loading' || j.ctrl.signal.aborted) return;
      const w = build();
      enter(w);
      refreshing = true; // o loop não começa outra montagem enquanto esta termina
      $('loading-more-text').textContent = w.waiting;
      $('loading-more-bar').style.width = '0%';
      $('loading-more').classList.remove('hidden');
      progress = ({ value }) => { $('loading-more-bar').style.width = `${(value * 100).toFixed(1)}%`; };
    };
    const w = await buildScene(ll, (p) => progress(p), FIRST_RADIUS, null, early, j.ctrl.signal);
    if (job === j) job = null;
    if (gen !== sceneGen) { w.dispose(); return; }
    if (entered) endCorner();
    enter(w);
    refreshArea(ll, 'Completando a área…'); // o resto dos 800 m, no mesmo centro
  } catch (err) {
    if (job === j) job = null;
    if (gen !== sceneGen) return;
    // cancelada: a câmera saiu da prévia e foi para outra área; o loop monta onde ela está agora
    if (entered && isAbort(err)) { endCorner(); refreshRetryAt = 0; return; }
    console.error(err);
    // já está explorando a prévia: o loop tenta completar de novo (w.partial)
    if (entered) { endCorner(); refreshRetryAt = performance.now() + 5000; return; }
    state = 'error';
    showMessage('Não foi possível montar o cenário', `${err.message} Pressione Esc para voltar.`);
  }
}

// Tudo o que já foi montado continua na tela: a área atual (world) e as outras (cache) formam um mosaico
// — cada uma desenha só o que as da frente não cobrem (clip.js). As áreas novas vão se juntando em volta.
// Só sai o que ficou longe, atrás da névoa (não aparece mais), ou a mesma área remontada (estilo/completa).
const KEEP_FAR = 2600; // m da câmera até a borda da área: mais longe que isso sai da memória
const CACHE_MAX = 9;
let cache = []; // áreas na tela além da atual
const distLL = (wd, ll) => Math.hypot(...wd.toLocal(ll.lng, ll.lat));
function syncScene() {
  layer.setWorlds(world, cache);
  hideMapBuildings();
  applySceneLayers();
}
function cacheWorld(w, sync = true) {
  if (!w || w === world || cache.includes(w)) return;
  // de outro lugar escolhido, ou a mesma área da atual (troca de estilo / completar): a nova substitui
  if (w.stale || (world && distLL(world, w.originLngLat) < 200)) { w.dispose(); if (sync) syncScene(); return; }
  const gone = cache.filter((c) => distLL(c, w.originLngLat) < 200); // a mesma área, versão antiga
  cache = cache.filter((c) => !gone.includes(c));
  cache.push(w);
  const p = viewLL ?? cam;
  if (p) {
    const far = (c) => distLL(c, p) - (c.radius ?? RADIUS);
    for (const c of cache) if (far(c) > KEEP_FAR) gone.push(c);
    cache = cache.filter((c) => !gone.includes(c));
    cache.sort((a, b) => far(a) - far(b));
    while (cache.length > CACHE_MAX) gone.push(cache.pop());
  }
  if (sync) syncScene();
  for (const c of gone) c.dispose(); // (depois de saírem da cena)
}
function clearCache() {
  const c = cache;
  cache = [];
  if (world) syncScene();
  for (const w of c) w.dispose();
}
// área guardada que cobre o ponto com folga da borda (a mais centrada)
function cachedFor(ll) {
  let best = null, bd = Infinity;
  for (const c of cache) {
    const d = distLL(c, ll);
    if (d < (c.radius ?? RADIUS) - REFRESH_MARGIN && d < bd) { best = c; bd = d; }
  }
  return best;
}

// Vai abrindo o raio sem parar: assim que a área atual está pronta, monta a próxima área em volta ainda
// não coberta (a ~450, 900, 1350 m do foco, primeiro na direção para onde a câmera olha) e ela entra
// na tela assim que fica pronta. Uma de cada vez. Áreas no estilo antigo (troca de estilo) são
// remontadas primeiro, com os dados já baixados.
let prefetch = null; // { ll, t, data: Promise, built: Promise<world|null>, ctrl }
let prefetchAt = 0;
function dropPrefetch() {
  const p = prefetch;
  prefetch = null;
  p?.ctrl.abort(); // para de baixar (se já estava montada, a montagem é descartada)
  p?.built.then((w) => { if (w && w !== world && !cache.includes(w)) w.dispose(); }, () => {});
}
function maybePrefetch(fl, now) {
  if (prefetch || (world.radius ?? RADIUS) < RADIUS || world.early || now < refreshRetryAt || now < prefetchAt) return;
  const gen = sceneGen, ctrl = new AbortController();
  const old = cache.find((w) => w.style !== style && w.data);
  let ll = null, data;
  if (old) {
    ll = old.originLngLat;
    data = Promise.resolve(old.data);
  } else {
    const h = (cam?.heading ?? 0) * DEG, base = Math.atan2(Math.cos(h), Math.sin(h)); // para onde olha
    const all = [world, ...cache];
    const covered = (q) => all.some((w) => distLL(w, q) < (w.radius ?? RADIUS) - 150);
    const cands = [];
    for (const D of [450, 900, 1350]) {
      for (let k = 0; k < 12; k++) {
        const a = base + (k * Math.PI) / 6, da = Math.min(k, 12 - k); // 0 = à frente
        cands.push({ D, da, x: fl[0] + D * Math.cos(a), y: fl[1] + D * Math.sin(a) });
      }
    }
    cands.sort((a, b) => a.D + a.da * 120 - (b.D + b.da * 120));
    for (const c of cands) {
      const q = world.toLngLat(c.x, c.y);
      if (!covered(q)) { ll = q; break; }
    }
    if (!ll) { prefetchAt = now + 3000; return; }
    data = fetchArea(ll, makeProgress(() => {}), RADIUS, null, ctrl.signal);
  }
  const built = data.then((d) => (gen === sceneGen && state === 'exploring' ? assemble(d, makeProgress(() => {}), ctrl.signal) : null));
  const p = { ll, t: now, data, built, ctrl };
  prefetch = p;
  built.then((w) => {
    if (prefetch !== p) return; // foi usada pela remontagem (ou descartada)
    prefetch = null;
    prefetchAt = performance.now() + 1500;
    if (!w) return;
    if (gen !== sceneGen || w.style !== style || state !== 'exploring') { w.dispose(); return; }
    cacheWorld(w);
    console.info(`[vizinha] pronta, na tela (${cache.length + 1} áreas)`);
  }, (e) => {
    if (prefetch === p) { prefetch = null; prefetchAt = performance.now() + (isAbort(e) ? 0 : 15000); }
    if (!isAbort(e)) console.warn('Falha ao preparar a vizinhança antes:', e);
  });
}

// A câmera saiu da área montada (está vendo o vazio)?
// (o ponto no centro da tela, ou a câmera se ainda não houver)
let viewLL = null;
function camOutside(wd = world) {
  const p = viewLL ?? cam;
  return !!(p && wd && Math.hypot(...wd.toLocal(p.lng, p.lat)) > (wd.radius ?? RADIUS));
}

// Remonta em segundo plano quando a vista se afasta do centro do cenário
async function refreshArea(ll, label = 'Montando a vizinhança…', pre = null, radius = RADIUS) {
  refreshing = true;
  const gen = sceneGen, j = startJob(ll, radius);
  let note = null; // aviso que fica no canto depois de uma falha
  $('loading-more-text').textContent = label;
  $('loading-more-bar').style.width = '0%';
  $('loading-more').classList.remove('hidden');
  try {
    // no vazio, mostra os prédios assim que chegam, sem esperar as ruas
    const early = (build) => {
      if (state !== 'exploring' || gen !== sceneGen || j.ctrl.signal.aborted || !camOutside()) return;
      const w = build();
      installWorld(w);
      $('loading-more-text').textContent = w.waiting;
    };
    const w = await buildScene(ll, ({ value }) => {
      $('loading-more-bar').style.width = `${(value * 100).toFixed(1)}%`;
    }, radius, pre, early, j.ctrl.signal);
    if (state !== 'exploring' || gen !== sceneGen || j.ctrl.signal.aborted) { w.dispose(); return; }
    // os prédios falharam (Overpass): se a câmera ainda está dentro do cenário atual (que tem prédios),
    // fica o atual e tenta de novo depois; se ela está no vazio, vale mais mostrar o que veio
    if (w.partial) {
      if (world?.buildings && !world.early && !camOutside()) {
        cacheWorld(w); // fica na tela em volta (a atual continua principal)
        refreshRetryAt = performance.now() + 20000;
        return;
      }
      refreshRetryAt = performance.now() + 10000;
    }
    // só troca se o cenário novo cobre a câmera melhor que o atual (ela pode ter ido para outro lado
    // enquanto montava); senão descarta e o loop monta de novo em volta de onde ela está agora
    if (cam && world) {
      const d = (wd) => Math.hypot(...wd.toLocal(cam.lng, cam.lat));
      if (d(w) > w.radius * 0.9 && d(w) > d(world)) { cacheWorld(w); return; }
    }
    installWorld(w);
  } catch (err) {
    if (isAbort(err)) {
      console.info('[vizinhança] cancelada: a câmera foi para outra área');
      refreshRetryAt = 0;
    } else {
      console.warn('Falha ao montar a vizinhança:', err);
      // no vazio tenta logo de novo; dentro do cenário não há pressa
      const out = camOutside();
      refreshRetryAt = performance.now() + (out ? 5000 : 20000);
      if (out) note = 'Os servidores do mapa não responderam. Tentando de novo…';
    }
  } finally {
    if (job === j) job = null;
    refreshing = false;
    if (note) {
      $('loading-more-text').textContent = note;
      $('loading-more-bar').style.width = '0%';
      setTimeout(() => { if (!refreshing) $('loading-more').classList.add('hidden'); }, 5000);
    } else $('loading-more').classList.add('hidden');
  }
  if (world && world.style !== style) restyleWorld();
}

// ---------------------------------------------------------------- Troca de estilo
const SKY = {
  real: { 'sky-color': '#5d9bea', 'horizon-color': '#cfe3ff', 'fog-color': '#dfeaf7', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.6, 'atmosphere-blend': 0 },
  toy: { 'sky-color': '#4aa3ff', 'horizon-color': '#e2f3ff', 'fog-color': '#e8f2fc', 'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.7, 'atmosphere-blend': 0 },
};
function applyMapStyle() {
  document.body.dataset.style = style;
  $('style-toggle').textContent = `${STYLES[style]} (T)`;
  layer.setStyle(style);
  if (!map.isStyleLoaded()) return; // o 'load' do mapa chama de novo
  // longe (fora da área montada): versão rústica, com blocos e cores chapadas
  const F = FAR_COLORS[style];
  if (map.getLayer('building-3d')) {
    map.setPaintProperty('building-3d', 'fill-extrusion-pattern', undefined);
    map.setPaintProperty('building-3d', 'fill-extrusion-color', ['interpolate', ['linear'],
      ['coalesce', ['get', 'render_height'], 0], ...F.buildings]);
  }
  if (map.getLayer('far-green')) map.setPaintProperty('far-green', 'fill-color', F.green);
  if (map.getLayer('far-park')) map.setPaintProperty('far-park', 'fill-color', F.green);
  if (map.getLayer('far-roads')) map.setPaintProperty('far-roads', 'line-color', F.road);
  map.setSky(SKY[style]);
  if (mapLayersHidden) setMapLayersVisible(false); // cor do fundo do estilo
}

function setStyle(next) {
  if (!STYLES[next] || next === style) return;
  style = next;
  localStorage.setItem('mapsgame.style', style);
  applyMapStyle();
  restyleWorld();
}

// Remonta o cenário atual no novo estilo com os dados já baixados (mesma origem: a câmera não se mexe).
// Se a vizinhança estiver sendo montada, ela já sai no estilo novo (refreshArea confere no fim).
async function restyleWorld() {
  if (!world?.data || world.style === style || restyling || refreshing) return;
  restyling = true;
  const gen = sceneGen;
  $('loading-more-text').textContent = 'Trocando o estilo…';
  $('loading-more-bar').style.width = '0%';
  $('loading-more').classList.remove('hidden');
  try {
    const P = makeProgress(({ value }) => { $('loading-more-bar').style.width = `${(value * 100).toFixed(1)}%`; });
    for (const [k] of TASKS.slice(0, 6)) P.done(k); // dados já baixados
    const w = await assemble(world.data, P);
    if (gen !== sceneGen) w.dispose(); else installWorld(w);
  } catch (err) {
    console.error('Falha ao trocar o estilo:', err);
  } finally {
    restyling = false;
    $('loading-more').classList.add('hidden');
  }
  if (world && world.style !== style) restyleWorld(); // trocou de novo enquanto montava
}

// Os prédios do MapLibre dentro da área montada dão lugar aos nossos
// (e as camadas rústicas de longe também só aparecem fora dela)
const farBaseFilter = {};
// os prédios do mapa (e as camadas rústicas) só aparecem fora de todas as áreas montadas na tela
function hideMapBuildings() {
  const ws = [world, ...cache].filter(Boolean), w = world;
  const outs = ws.map((wd) => {
    const c = wd.originLngLat;
    return ['>', ['distance', { type: 'Point', coordinates: [c.lng, c.lat] }], (wd.radius ?? RADIUS) - 20];
  });
  const far = outs.length ? (outs.length === 1 ? outs[0] : ['all', ...outs]) : null;
  for (const id of ['building-3d', ...FAR_LAYERS]) {
    if (!map.getLayer(id)) continue;
    if (!(id in farBaseFilter)) farBaseFilter[id] = map.getFilter(id) ?? null;
    const base = farBaseFilter[id];
    // sem prédios próprios (Overpass falhou): ficam os do mapa também dentro da área
    // (ou com os nossos ocultos no painel de camadas: os do mapa aparecem no lugar)
    const ownHidden = !w?.buildings || !layerPrefs.scene || !layerPrefs['scene-buildings'];
    if (!far || (id === 'building-3d' && ownHidden)) { map.setFilter(id, base); continue; }
    map.setFilter(id, base ? ['all', base, far] : far);
  }
}

// ---------------------------------------------------------------- Câmera livre (estilo editor 3D)
// Uma câmera só, sem modos:
//   botão esquerdo arrastando  → pan (agarra o ponto sob o cursor e arrasta o cenário)
//   botão direito arrastando   → girar e inclinar a câmera no lugar (olhar em volta)
//   botão do meio arrastando   → orbitar em volta do ponto sob o cursor
//   roda                       → zoom em direção ao cursor
//   WASD / setas               → voar (para onde a câmera olha) · E/Espaço sobe · Q/C desce · Shift acelera
// cam = { lng, lat, alt, heading, pitch }: pitch 0 = horizonte, -90 = olhando para baixo.
const CAM_MIN_PITCH = -89;
const CAM_MAX_PITCH = 35;
let camShift = 0; // graus de inclinação que applyCamera transformou em deslocamento do centro óptico

// Converte posição/atitude em parâmetros de câmera do MapLibre (pitch 0 = para baixo, 90 = horizonte).
// Acima de FLY_MAX_PITCH o resto da inclinação vira deslocamento do centro óptico (padding).
function applyCamera(pose, d, maxPitch) {
  const height = map.getCanvas().clientHeight;
  const pxDist = height / 2 / Math.tan((FOV * DEG) / 2);
  let mlPitch = Math.min(179, Math.max(1, 90 + pose.pitch));
  let padTop = 0;
  camShift = 0;
  if (mlPitch > maxPitch) {
    camShift = Math.min(20, mlPitch - maxPitch);
    padTop = 2 * pxDist * Math.tan(camShift * DEG);
    mlPitch -= camShift;
  }
  if (Math.abs(mlPitch - 90) < 0.3) mlPitch = 89.7; // 90° exato é degenerado no MapLibre
  const p = mlPitch * DEG, b = pose.heading * DEG;
  const horizontal = d * Math.sin(p);
  const centerLat = pose.lat + (horizontal * Math.cos(b)) / M_PER_DEG_LAT;
  const centerLng = pose.lng + (horizontal * Math.sin(b)) / (M_PER_DEG_LAT * Math.cos(pose.lat * DEG));
  const zoom = Math.log2((pxDist * EARTH_CIRCUMFERENCE * Math.cos(centerLat * DEG)) / (d * 512));
  map.jumpTo({
    center: [centerLng, centerLat], elevation: pose.alt - d * Math.cos(p), zoom,
    bearing: pose.heading, pitch: mlPitch, roll: 0,
    padding: { top: padTop, bottom: 0, left: 0, right: 0 },
  });
}

let cam = null;
let camTween = null;
let focusTrack = null, focusSpeed = 0; // velocidade do foco da câmera (m/s)            // animação de chegada ao cenário
let camDrag = null;             // arrasto do mouse em andamento
const camZoom = [0, 0, 0];      // deslocamento de zoom ainda a aplicar (suavizado)
const camVel = [0, 0, 0];       // velocidade do voo pelo teclado (m/s, suavizada)

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const norm = (a) => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// rotação de v em volta do eixo unitário k (Rodrigues)
function rotate(v, k, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}

// eixos da câmera em coordenadas locais (x leste, y norte, z para cima)
function camAxes(heading, pitch) {
  const h = heading * DEG, p = pitch * DEG;
  const f = [Math.sin(h) * Math.cos(p), Math.cos(h) * Math.cos(p), Math.sin(p)];
  const r = [Math.cos(h), -Math.sin(h), 0];
  return { f, r, u: cross(r, f) };
}
function camPos() { const [x, y] = world.toLocal(cam.lng, cam.lat); return [x, y, cam.alt]; }
function setCamPos([x, y, z]) { const ll = world.toLngLat(x, y); cam.lng = ll.lng; cam.lat = ll.lat; cam.alt = z; }

// chão (rua, calçada ou relevo); fora da área montada usa o relevo do MapLibre
function groundAt(x, y) {
  if (world.terrainAt(x, y) != null) return world.groundZ(x, y);
  return map.queryTerrainElevation(world.toLngLat(x, y)) ?? 0;
}

// raio que sai da câmera passando pelo pixel (clientX, clientY)
function rayAt(clientX, clientY) {
  const rect = map.getCanvas().getBoundingClientRect();
  const pxDist = rect.height / 2 / Math.tan((FOV * DEG) / 2);
  const cy = rect.height / 2 + pxDist * Math.tan(camShift * DEG); // centro óptico deslocado
  const { f, r, u } = camAxes(cam.heading, cam.pitch - camShift);
  const nx = (clientX - rect.left - rect.width / 2) / pxDist;
  const ny = -(clientY - rect.top - cy) / pxDist;
  return norm(add(f, add(scale(r, nx), scale(u, ny))));
}

// primeiro ponto do cenário (chão ou prédio) sob o cursor
function pickAt(clientX, clientY, maxDist = 8000) {
  const o = camPos(), d = rayAt(clientX, clientY);
  const solid = (t) => {
    const p = add(o, scale(d, t));
    return p[2] <= groundAt(p[0], p[1]) || !!world.buildings?.hit(p[0], p[1], 0, p[2]);
  };
  let prev = 0, t = 0.5;
  while (t < maxDist) {
    if (solid(t)) {
      let a = prev, b = t;
      for (let i = 0; i < 8; i++) { const m = (a + b) / 2; if (solid(m)) b = m; else a = m; }
      return { p: add(o, scale(d, a)), dist: a, dir: d };
    }
    prev = t;
    t += Math.max(0.5, t * 0.03);
  }
  return null;
}

// ponto do chão no centro da tela (local), até 3 km; olhando para o horizonte, o foco de sempre
function viewPoint(fl) {
  const rect = map.getCanvas().getBoundingClientRect();
  const o = camPos(), d = rayAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
  if (d[2] > -0.05) return fl;
  let t = 0;
  for (let i = 0; i < 3; i++) { // o chão no ponto atingido (relevo), 3 refinamentos
    const p = add(o, scale(d, t));
    t = Math.min(3000, Math.max(0, (o[2] - (groundAt(p[0], p[1]) ?? 0)) / -d[2]));
  }
  const p = add(o, scale(d, t));
  return [p[0], p[1]];
}

function camHeight() { const [x, y] = world.toLocal(cam.lng, cam.lat); return cam.alt - groundAt(x, y); }

// ponto em volta do qual orbitar / arrastar quando o cursor aponta para o céu
function fallbackAnchor(clientX, clientY) {
  const o = camPos(), d = rayAt(clientX, clientY);
  const g = groundAt(o[0], o[1]);
  if (d[2] < -0.02) { const t = Math.min((o[2] - g) / -d[2], 4000); return add(o, scale(d, t)); }
  const dist = Math.max(80, camHeight() * 2);
  const h = cam.heading * DEG;
  return [o[0] + Math.sin(h) * dist, o[1] + Math.cos(h) * dist, g];
}

const canvasBox = map.getCanvasContainer();
canvasBox.addEventListener('contextmenu', (e) => { if (cam) e.preventDefault(); });
canvasBox.addEventListener('mousedown', (e) => { if (cam && e.button === 1) e.preventDefault(); }); // sem auto-rolagem
canvasBox.addEventListener('pointerdown', (e) => {
  if (!cam || state !== 'exploring' || camDrag) return;
  document.activeElement?.blur?.(); // Espaço não "clica" o último botão usado
  camTween = null;
  const mode = e.button === 0 ? 'pan' : e.button === 2 ? 'look' : e.button === 1 ? 'orbit' : null;
  if (!mode) return;
  e.preventDefault();
  let anchor = null;
  if (mode !== 'look') anchor = pickAt(e.clientX, e.clientY)?.p ?? fallbackAnchor(e.clientX, e.clientY);
  camDrag = { mode, id: e.pointerId, x: e.clientX, y: e.clientY, anchor, world };
  canvasBox.setPointerCapture?.(e.pointerId);
  document.body.dataset.cam = mode;
});
canvasBox.addEventListener('pointermove', (e) => {
  if (!camDrag || e.pointerId !== camDrag.id || !cam) return;
  const dx = e.clientX - camDrag.x, dy = e.clientY - camDrag.y;
  camDrag.x = e.clientX; camDrag.y = e.clientY;
  if (camDrag.anchor && camDrag.world !== world) { // o cenário foi remontado no meio do arrasto
    const ll = camDrag.world.toLngLat(camDrag.anchor[0], camDrag.anchor[1]);
    camDrag.anchor = [...world.toLocal(ll.lng, ll.lat), camDrag.anchor[2]];
    camDrag.world = world;
  }
  if (camDrag.mode === 'look') {
    cam.heading = (cam.heading + dx * 0.2 + 360) % 360;
    cam.pitch = Math.max(CAM_MIN_PITCH, Math.min(CAM_MAX_PITCH, cam.pitch - dy * 0.2));
  } else if (camDrag.mode === 'pan') {
    // o ponto agarrado continua embaixo do cursor (plano horizontal na altura dele)
    const A = camDrag.anchor, o = camPos(), d = rayAt(e.clientX, e.clientY);
    if (Math.abs(d[2]) < 1e-4) return;
    const t = (A[2] - o[2]) / d[2];
    if (t <= 0 || t > 8000) return;
    const H = add(o, scale(d, t));
    setCamPos([o[0] + A[0] - H[0], o[1] + A[1] - H[1], o[2]]);
  } else if (camDrag.mode === 'orbit') {
    const A = camDrag.anchor;
    let v = sub(camPos(), A);
    const yaw = dx * 0.25;
    const newPitch = Math.max(CAM_MIN_PITCH, Math.min(CAM_MAX_PITCH, cam.pitch - dy * 0.25));
    const tilt = newPitch - cam.pitch;
    v = rotate(v, camAxes(cam.heading, 0).r, tilt * DEG); // inclina (eixo horizontal da câmera)
    v = rotate(v, [0, 0, 1], -yaw * DEG);                  // gira em volta da vertical
    cam.pitch = newPitch;
    cam.heading = (cam.heading + yaw + 360) % 360;
    setCamPos(add(A, v));
  }
});
function endCamDrag(e) {
  if (!camDrag || (e && e.pointerId !== camDrag.id)) return;
  camDrag = null;
  delete document.body.dataset.cam;
}
canvasBox.addEventListener('pointerup', endCamDrag);
canvasBox.addEventListener('pointercancel', endCamDrag);
canvasBox.addEventListener('wheel', (e) => {
  if (!cam || state !== 'exploring') return;
  e.preventDefault();
  camTween = null;
  const delta = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  const hit = pickAt(e.clientX, e.clientY);
  const dir = hit?.dir ?? rayAt(e.clientX, e.clientY);
  const dist = hit ? hit.dist : Math.max(50, camHeight() * 3);
  // aproxima uma fração da distância até o ponto sob o cursor (nunca atravessa)
  let move = dist * (1 - Math.exp(delta * 0.0015));
  const pending = dot(camZoom, dir);
  if (move > 0) move = Math.min(move, Math.max(0, dist - pending - 1.5));
  else move = Math.max(move, -3000);
  for (let i = 0; i < 3; i++) camZoom[i] += dir[i] * move;
}, { passive: false });

const keys = new Set();
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!MOVE_KEYS.has(e.code)) return;
  keys.add(e.code);
  if (cam && state === 'exploring') { e.preventDefault(); camTween = null; }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => { keys.clear(); endCamDrag(); });

// liga/desliga a câmera livre (os controles do MapLibre ficam só para escolher o ponto)
const HANDLERS = ['dragPan', 'dragRotate', 'scrollZoom', 'touchZoomRotate', 'touchPitch', 'keyboard', 'boxZoom'];
function poseFromMap() {
  const t = map.transform, c = map.getCenter();
  const pxPerM = (512 * 2 ** map.getZoom()) / (EARTH_CIRCUMFERENCE * Math.cos(c.lat * DEG));
  const dist = t.cameraToCenterDistance / pxPerM;
  const p = map.getPitch() * DEG, b = map.getBearing() * DEG;
  const back = dist * Math.sin(p);
  const lat = c.lat - (back * Math.cos(b)) / M_PER_DEG_LAT;
  const lng = c.lng - (back * Math.sin(b)) / (M_PER_DEG_LAT * Math.cos(c.lat * DEG));
  const centerZ = map.getCenterElevation?.() ?? t.elevation ?? 0;
  return { lng, lat, alt: centerZ + dist * Math.cos(p), heading: map.getBearing(), pitch: Math.max(CAM_MIN_PITCH, map.getPitch() - 90) };
}
function startFreeCam(target) {
  const from = poseFromMap();
  if (!cam) {
    for (const h of HANDLERS) map[h].disable();
    map.setCenterClampedToGround(false);
    map._elevateCameraIfInsideTerrain = () => ({});
    document.body.classList.add('free-cam');
  }
  cam = { ...from };
  camTween = { from, to: target, t0: performance.now(), dur: 2200 };
  camZoom.fill(0); camVel.fill(0);
}
function stopFreeCam() {
  if (!cam) return;
  cam = null; camTween = null; endCamDrag();
  delete map._elevateCameraIfInsideTerrain;
  map.setCenterClampedToGround(true);
  for (const h of HANDLERS) map[h].enable();
  document.body.classList.remove('free-cam');
}

// pose inicial: olhando para o ponto escolhido, um pouco afastado e de cima
function arrivalPose(ll) {
  const g = world.terrainAt(0, 0) ?? 0;
  const heading = map.getBearing() || -20, pitch = -38, dist = 420;
  const { f } = camAxes(heading, pitch);
  const p = [-f[0] * dist, -f[1] * dist, g - f[2] * dist];
  const pl = world.toLngLat(p[0], p[1]);
  return { lng: pl.lng, lat: pl.lat, alt: p[2], heading, pitch };
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
function updateCam(dt, now) {
  if (camTween) {
    const { from, to, t0, dur } = camTween;
    const k = ease(Math.min(1, (now - t0) / dur));
    const dh = ((to.heading - from.heading + 540) % 360) - 180;
    cam.lng = from.lng + (to.lng - from.lng) * k;
    cam.lat = from.lat + (to.lat - from.lat) * k;
    cam.alt = from.alt + (to.alt - from.alt) * k;
    cam.heading = (from.heading + dh * k + 360) % 360;
    cam.pitch = from.pitch + (to.pitch - from.pitch) * k;
    if (k >= 1) camTween = null;
    applyCamera(cam, FLY_CAMERA_DIST, FLY_MAX_PITCH);
    return;
  }
  const k = (c) => (keys.has(c) ? 1 : 0);
  const fwd = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown');
  const side = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft');
  const up = k('KeyE') + k('Space') - k('KeyQ') - k('KeyC');
  // velocidade cresce com a altura: rente ao chão anda devagar, lá de cima cruza o bairro
  const speed = Math.max(8, Math.min(400, camHeight() * 0.9)) * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4 : 1);
  const { f, r } = camAxes(cam.heading, cam.pitch);
  const want = scale(add(add(scale(f, fwd), scale(r, side)), [0, 0, up]), speed);
  const a = 1 - Math.exp(-dt * 10);
  for (let i = 0; i < 3; i++) camVel[i] += (want[i] - camVel[i]) * a;

  // zoom suavizado + voo
  const z = 1 - Math.exp(-dt * 14);
  const zoomStep = scale(camZoom, z);
  for (let i = 0; i < 3; i++) camZoom[i] -= zoomStep[i];
  const step = add(scale(camVel, dt), zoomStep);
  const o = camPos();
  if (Math.hypot(step[0], step[1], step[2]) > 1e-5) {
    // não atravessa paredes: tenta o passo inteiro, depois deslizando em cada eixo
    const free = (p) => !world.buildings?.hit(p[0], p[1], 0.6, p[2]);
    const tries = [add(o, step), [o[0] + step[0], o[1], o[2] + step[2]], [o[0], o[1] + step[1], o[2] + step[2]], [o[0], o[1], o[2] + step[2]]];
    const next = tries.find(free);
    if (next) setCamPos(next);
    else camZoom.fill(0);
  }
  const [x, y] = camPos();
  let ground = groundAt(x, y);
  // em cima (ou dentro) de um prédio: o "chão" é o telhado
  if (world.buildings?.hit(x, y, 0.6, cam.alt - EYE)) {
    while (world.buildings.hit(x, y, 0.6, ground + 0.5) && ground < cam.alt + 400) ground += 1;
  }
  if (cam.alt < ground + EYE) { cam.alt = ground + EYE; if (camVel[2] < 0) camVel[2] = 0; }
  applyCamera(cam, FLY_CAMERA_DIST, FLY_MAX_PITCH);
}

// ---------------------------------------------------------------- Loop
// Resolução adaptativa: o custo é quase todo por pixel (materiais, sombras), então quando os quadros
// passam do tempo a resolução do canvas baixa um pouco; sobrando folga, volta a subir. Usa a mediana
// dos quadros da janela (os trancos de montagem de área não contam).
const adaptRes = {
  max: Math.min(window.devicePixelRatio || 1, 2),
  min: Math.max(0.6, Math.min(window.devicePixelRatio || 1, 2) * 0.5),
  dts: [], t: 0, fast: 0, lastDown: 0,
};
function adaptResolution(now, rawDt) {
  const A = adaptRes;
  if (document.hidden || rawDt <= 0 || rawDt > 250) return;
  A.dts.push(rawDt);
  if (now - A.t < 1500 || A.dts.length < 20) return;
  A.t = now;
  const med = A.dts.sort((a, b) => a - b)[A.dts.length >> 1];
  A.dts.length = 0;
  const pr = map.getPixelRatio();
  let next = pr;
  if (med > 1000 / 40 && pr > A.min) { next = Math.max(A.min, pr * (med > 1000 / 25 ? 0.8 : 0.9)); A.fast = 0; A.lastDown = now; }
  else if (med < 1000 / 55 && pr < A.max && now - A.lastDown > 4000) { if (++A.fast >= 2) { next = Math.min(A.max, pr * 1.2); A.fast = 0; } }
  else A.fast = 0;
  if (Math.abs(next - pr) > 0.01) {
    map.setPixelRatio(next);
    console.info(`[resolução] ${pr.toFixed(2)} → ${next.toFixed(2)} (quadro ${med.toFixed(1)} ms)`);
  }
}

let lastTime = performance.now();
let frames = 0;
function loop(now) {
  const rawDt = now - lastTime;
  const dt = Math.min(rawDt / 1000, 0.05);
  lastTime = now;
  frames++;
  if (state === 'exploring') adaptResolution(now, rawDt);
  if (state === 'exploring' && world) {
    if (cam) updateCam(dt, now);
    world.updateLights(now / 1000);
    // foco do sol/sombras: onde a câmera está olhando
    let fl;
    if (cam) {
      // foco: um pouco à frente da câmera, mais longe quanto mais alto
      const h = cam.heading * DEG, ahead = Math.max(60, Math.min(400, camHeight()));
      fl = world.toLocal(cam.lng, cam.lat);
      fl = [fl[0] + Math.sin(h) * ahead, fl[1] + Math.cos(h) * ahead];
    } else {
      const c = map.getCenter();
      fl = world.toLocal(c.lng, c.lat);
    }
    layer.setFocus(fl[0], fl[1], world.terrainAt(fl[0], fl[1]) ?? 0);
    world.tick?.(now / 1000, fl[0], fl[1], layer.camera?.position);
    map.triggerRepaint(); // vento nas árvores e na grama
    // o que carregar segue o ponto no centro da tela (do alto, arrastando com o mouse, ele fica bem
    // mais longe que o foco das sombras)
    const lf = cam ? viewPoint(fl) : fl;
    viewLL = cam ? world.toLngLat(lf[0], lf[1]) : null;
    // velocidade do foco (m/s), medida a cada ~0,4 s
    if (focusTrack?.world !== world) focusTrack = { world, t: now, x: lf[0], y: lf[1] };
    else if (now - focusTrack.t > 400) {
      focusSpeed = Math.hypot(lf[0] - focusTrack.x, lf[1] - focusTrack.y) / ((now - focusTrack.t) / 1000);
      focusTrack = { world, t: now, x: lf[0], y: lf[1] };
    }
    const nearEdge = Math.hypot(lf[0], lf[1]) > (world.radius ?? RADIUS) - REFRESH_MARGIN;
    // o foco saiu da área que está sendo montada (e não está no meio do cenário atual): cancela, e a
    // área nova passa na frente (abaixo)
    if (job && cam && !camTween && state === 'exploring' && nearEdge && now - job.t > 1000) {
      const [jx, jy] = world.toLocal(job.ll.lng, job.ll.lat);
      if (Math.hypot(lf[0] - jx, lf[1] - jy) > job.radius) {
        console.info('[vizinhança] foco foi para outra área: cancelando a montagem anterior');
        job.ctrl.abort();
        job = null;
      }
    }
    // (não durante o voo de chegada: o foco passa longe e a vizinhança sairia no lugar errado;
    // no vazio, espera a câmera quase parar, para não começar e cancelar várias no caminho)
    if (!refreshing && !camTween && now > refreshRetryAt && nearEdge && (focusSpeed < 120 || !camOutside())) {
      // usa os dados já baixados se o centro previsto estiver perto de onde o foco chegou
      const here = world.toLngLat(lf[0], lf[1]), c = cachedFor(here);
      const pl = prefetch && world.toLocal(prefetch.ll.lng, prefetch.ll.lat);
      const p = pl && Math.hypot(lf[0] - pl[0], lf[1] - pl[1]) < 350 ? prefetch : null;
      if (c && distLL(c, here) < Math.hypot(lf[0], lf[1]) - 100) {
        // já montada (área anterior ou vizinha feita antes): só troca
        console.info('[vizinhança] já estava na memória: trocando');
        installWorld(c);
        if (c.style !== style) restyleWorld();
      } else {
      if (p) prefetch = null; else dropPrefetch();
      // a câmera foi parar fora da área (no vazio): primeiro uma área menor, que chega mais rápido
      if (!p && camOutside()) refreshArea(world.toLngLat(lf[0], lf[1]), 'Carregando esta área…', null, FIRST_RADIUS);
      else refreshArea(p ? p.ll : world.toLngLat(lf[0], lf[1]), undefined, p);
      }
    } else if (!refreshing && !nearEdge && now > refreshRetryAt && ((world.radius ?? RADIUS) < RADIUS || world.partial)) {
      // a área menor ainda não foi completada, ou faltaram os prédios (só com a vista nela: se está
      // indo para outro lugar, a área nova vem primeiro)
      refreshArea(world.originLngLat, 'Completando a área…');
    } else if (!refreshing && !camTween) maybePrefetch(lf, now);
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------------------------------------------------------------- UI
function showMenu() {
  toggleLayersPanel(false);
  $('menu').classList.remove('hidden');
  $('resume-btn').classList.toggle('hidden', !world);
}
function hideMenu() { $('menu').classList.add('hidden'); }
function showMessage(title, text) {
  $('progress').classList.add('hidden');
  $('message-title').textContent = title;
  $('message-text').textContent = text;
  $('message').classList.remove('hidden');
}
function hideMessage() { $('message').classList.add('hidden'); }

function resume() {
  hideMenu();
  if (world) { state = 'exploring'; $('viewer-ui').classList.remove('hidden'); }
}

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.code === 'Escape') {
    if (state === 'exploring') { state = 'menu'; $('viewer-ui').classList.add('hidden'); showMenu(); }
    else if (state === 'menu' && world) resume();
    else if (state === 'picking' || state === 'error') {
      endPicking(); hideMessage();
      if (world) resume(); else { state = 'menu'; showMenu(); }
    }
  }
  if (e.code === 'KeyT' && state !== 'loading') setStyle(style === 'real' ? 'toy' : 'real');
  if (e.code === 'KeyL' && (state === 'exploring' || state === 'picking')) toggleLayersPanel();
});

// ---------------------------------------------------------------- Painel de camadas
const layerInputs = [...document.querySelectorAll('#layers-panel [data-layer]')];
function syncLayersPanel() {
  for (const el of layerInputs) {
    const v = layerPrefs[el.dataset.layer];
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
  }
  // sub-itens apagados quando o grupo está desligado
  $('layers-panel').querySelector('.lp-sub').classList.toggle('off', !layerPrefs.scene);
  layerInputs.find((el) => el.dataset.layer === 'satOpacity').disabled = !layerPrefs.satellite;
}
function toggleLayersPanel(show = $('layers-panel').classList.contains('hidden')) {
  $('layers-panel').classList.toggle('hidden', !show);
  $('layers-btn').classList.toggle('on', show);
  if (show) syncLayersPanel();
}
for (const el of layerInputs) {
  el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
    setLayerPref(el.dataset.layer, el.type === 'checkbox' ? el.checked : Number(el.value));
    syncLayersPanel();
    if (el.type === 'checkbox') el.blur(); // as teclas (WASD, L, T) voltam para a câmera
  });
  if (el.type === 'range') el.addEventListener('change', () => el.blur());
}
$('layers-btn').addEventListener('click', (e) => { toggleLayersPanel(); e.currentTarget.blur(); });
$('layers-close').addEventListener('click', () => toggleLayersPanel(false));

$('resume-btn').addEventListener('click', resume);
$('style-toggle').addEventListener('click', (e) => { setStyle(style === 'real' ? 'toy' : 'real'); e.currentTarget.blur(); });
document.body.dataset.style = style;
$('style-toggle').textContent = `${STYLES[style]} (T)`;
$('new-point').addEventListener('click', () => {
  const c = cam ?? map.getCenter();
  startPicking({ name: currentPlace?.name ?? '', lng: c.lng, lat: c.lat });
});

// ---------------------------------------------------------------- Posição (copiar / ir para)
// ponto do cenário no centro da tela (ou, olhando para o céu, um pouco à frente da câmera)
function viewCenterLngLat() {
  if (!cam || !world) return map.getCenter();
  const rect = map.getCanvas().getBoundingClientRect();
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  const p = pickAt(cx, cy)?.p ?? fallbackAnchor(cx, cy);
  return world.toLngLat(p[0], p[1]);
}

function flashButton(id, text) {
  const btn = $(id), old = btn.dataset.label ??= btn.textContent;
  btn.textContent = text;
  clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.textContent = old; }, 1800);
}

$('copy-pos').addEventListener('click', async (e) => {
  e.currentTarget.blur();
  const c = viewCenterLngLat();
  const text = `${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`;
  try {
    await navigator.clipboard.writeText(text);
    flashButton('copy-pos', `✅ ${text}`);
  } catch {
    window.prompt('Copie a posição:', text); // sem permissão de área de transferência
  }
});

/** Lê "lat, lng" (formato do Google Maps), "lat lng", um link com ?lat=&lng= ou com @lat,lng. */
function parseLatLng(text) {
  const s = text.trim();
  const q = s.match(/[?&]lat=(-?[\d.]+).*?[?&]lng=(-?[\d.]+)/) ?? s.match(/@(-?[\d.]+),\s*(-?[\d.]+)/)
    ?? s.match(/(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/);
  if (!q) return null;
  const lat = parseFloat(q[1]), lng = parseFloat(q[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

$('goto-pos').addEventListener('click', (e) => {
  e.currentTarget.blur();
  keys.clear?.();
  const text = window.prompt('Latitude, longitude (ex.: -23.561400, -46.656000 — pode colar do Google Maps):', '');
  if (text == null) return;
  const ll = parseLatLng(text);
  if (!ll) { window.alert('Não entendi a posição. Use o formato "-23.5614, -46.6560".'); return; }
  currentPlace = { name: '' };
  openScene(ll);
});

$('menu-btn').addEventListener('click', () => { state = 'menu'; $('viewer-ui').classList.add('hidden'); showMenu(); });

// Lista de cidades
const list = $('city-list');
for (const city of CITIES) {
  const btn = document.createElement('button');
  btn.innerHTML = `${city.name}<span class="country">${city.country}</span>`;
  btn.addEventListener('click', () => startPicking(city));
  list.appendChild(btn);
}

// Busca de lugares via Nominatim (geocodificador do OpenStreetMap)
$('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('search-input').value.trim();
  const results = $('search-results');
  if (!q) return;
  results.textContent = 'Buscando…';
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, { headers: { 'Accept-Language': 'pt-BR' } });
    const data = await res.json();
    results.textContent = data.length ? '' : 'Nenhum resultado.';
    for (const item of data) {
      const btn = document.createElement('button');
      btn.textContent = item.display_name;
      btn.addEventListener('click', () => startPicking({
        name: item.name || item.display_name.split(',')[0],
        lng: parseFloat(item.lon),
        lat: parseFloat(item.lat),
      }));
      results.appendChild(btn);
    }
  } catch (err) {
    results.textContent = 'Erro na busca: ' + err.message;
  }
});

// Links diretos: ?city=Paris (escolher ponto) · ?lat=-23.56&lng=-46.65 (abre o cenário direto)
const params = new URLSearchParams(location.search);
const cityParam = params.get('city');
const found = cityParam && CITIES.find((c) => c.name.toLowerCase() === cityParam.toLowerCase());
if (params.has('lat') && params.has('lng')) {
  hideMenu();
  currentPlace = found || { name: '' };
  openScene({ lng: parseFloat(params.get('lng')), lat: parseFloat(params.get('lat')) });
} else if (found) {
  startPicking(found);
}

// Para depuração no console do navegador
window.viewer = {
  map, layer, openScene, startPicking, setStyle, adaptRes,
  get style() { return style; },
  get cam() { return cam; },
  get world() { return world; },
  get state() { return state; },
  get cam() { return cam; },
  get refresh() { return { refreshing, retryIn: Math.round(refreshRetryAt - performance.now()), prefetch: prefetch && prefetch.ll, cached: cache.length }; },
  get frames() { return frames; },
};
