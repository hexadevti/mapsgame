// Catálogo do inspetor (debug/inspect.js): para cada etiqueta de malha (tag(obj, chave)) ou de parte de malha
// (Mesh.part(chave), engine/mesh.js), o que ela é, de onde vêm os dados, que camada a liga e onde o código a monta.
//
//  n     nome do elemento
//  from  origem dos dados
//  layer camadas que ligam e desligam o elemento (vazio: faz parte da base, sempre ligado)
//  rel   camadas que mudam o elemento sem desligá-lo
//  code  [rótulo, arquivo, âncora]: a linha é a da primeira ocorrência da âncora no arquivo, procurada na hora do
//        clique (não envelhece quando o arquivo muda). A linha em que a malha é criada e a linha em que cada parte
//        começa não ficam aqui: saem sozinhas da pilha de chamadas.
//  over  quem fica por cima quando dois elementos estão no mesmo ponto (decalques sobre o chão)
//  top   desenhado por cima de tudo (sem teste de profundidade)
// Chave 'grupo:*' vale para toda chave 'grupo:qualquer' sem entrada própria.

const OFM = 'tile vetorial OpenFreeMap (OpenStreetMap, esquema OpenMapTiles)';
const W = 'src/engine/worker.js', R = 'src/engine/roads.js', SIM = 'src/life/sim.js', LIFE = 'src/life/life.js';
const FETCH = ['dados do bloco buscados em', W, 'async function buildChunk'];
const TILES = ['tile vetorial lido em', 'src/engine/tiles.js', 'tiles.openfreemap.org'];
const ROADS = [['modelo das vias (perfil, larguras, nós)', R, 'export function roadModel'], ['malhas das vias', R, 'export function buildRoads'], TILES];
const VEH = (n, layer) => ({
  n, layer: [layer], rel: ['roads'], over: 9,
  from: `simulação de trânsito (procedural): nasce sobre os eixos das vias (camada "transportation" do ${OFM}); volume pela hora do dia e pelo painel de trânsito`,
  code: [['posição a cada quadro (simulação, no worker)', SIM, '  step(dt, h, cam, focus, planes, night, out)'], ['modelo 3D do veículo', LIFE, 'export const vehicleGeo'], ['matrizes aplicadas em', LIFE, 'class VehView']],
});

export const CATALOG = {
  // ------------------------------------------------------------------ bloco do mundo (engine/world.js + engine/worker.js)
  ground: {
    n: 'Chão (relevo com a textura pintada)', over: 0, rel: ['satground', 'riverbeds', 'roads', 'airports'],
    from: `relevo: DEM Terrarium (AWS elevation-tiles); textura: pintada num canvas a partir do ${OFM} — landcover, landuse, park, water, ruas — e, com "Gramados pela foto", da foto de satélite Esri World Imagery`,
    code: [['malha do chão (grade + saia)', W, '// ---- malha do chão'], ['textura do chão', W, '// ---- textura do chão'], ['relevo (DEM)', 'src/engine/terrain.js', 'export async function heightGrid'], ['fonte do DEM', 'src/engine/ground.js', 's3.amazonaws.com/elevation'], FETCH],
  },
  walk: {
    n: 'Calçada', layer: ['sidewalk'], rel: ['roads'], over: 3,
    from: `derivada das bordas das vias (camada "transportation" do ${OFM}); trechos sem calçada pela foto de satélite Esri World Imagery`,
    code: [['malha da calçada', W, 'CALÇADA (camada "Calçada"'], ['regras da calçada', 'src/engine/sidewalk.js', 'export function sidewalk']],
  },
  roads: { n: 'Malha das vias e áreas vetoriais', over: 2, from: OFM, code: [['bloco de montagem', W, '// ---- ruas em 3D'], ...ROADS] },
  'rd:pista': { n: 'Pista (pavimento da via)', layer: ['roads'], over: 2, from: `camada "transportation" do ${OFM}`, code: [['2ª passada: malhas', R, '// 2ª passada: malhas'], ...ROADS] },
  'rd:no': { n: 'Piso do nó (encontro de vias)', layer: ['roads'], over: 2, from: `camada "transportation" do ${OFM}`, code: [['fecho da plataforma nos nós', R, 'FECHO DA PLATAFORMA NOS NÓS ELEVADOS'], ...ROADS] },
  'rd:canto': { n: 'Canto do cruzamento (arco do meio-fio)', layer: ['roads'], over: 2, from: `camada "transportation" do ${OFM}`, code: [['cantos dos cruzamentos', R, 'CANTOS DOS CRUZAMENTOS'], ...ROADS] },
  'rd:sinal': { n: 'Sinalização horizontal (faixas pintadas)', layer: ['roads'], over: 2.5, from: `regra de pintura por tipo de via e número de faixas (camada "transportation" do ${OFM})`, code: [['3ª passada: sinalização horizontal', R, '// 3ª passada: SINALIZAÇÃO HORIZONTAL'], ...ROADS] },
  'simple:*': { n: 'Rua simples (fita sobre o relevo, sem "Ruas realistas")', over: 2, from: `camada "transportation" do ${OFM}`, note: 'aparece quando a camada "Ruas realistas" está desligada', rel: ['roads'], code: [['fita, pontas e tracejado', W, 'if (!real) for (const r of sorted)'], TILES] },
  flatbridge: { n: 'Ponte simplificada (bloco distante)', over: 2, from: `camada "transportation" (brunnel=bridge) do ${OFM}`, code: [['pontes dos blocos distantes', W, '// pontes dos blocos distantes'], TILES] },
  'lc:wood': { n: 'Mata (área vetorial sobre o chão)', over: 1, from: `camada "landcover", class=wood, do ${OFM}`, code: [['recorte sobre o relevo', W, 'const drape = (geom, yOff, hex)'], TILES] },
  'lc:grass': { n: 'Grama (área vetorial sobre o chão)', over: 1, from: `camada "landcover", class=grass, do ${OFM}`, code: [['recorte sobre o relevo', W, 'const drape = (geom, yOff, hex)'], TILES] },
  park: { n: 'Parque (área vetorial sobre o chão)', over: 1.1, from: `camada "park" do ${OFM}`, code: [['recorte sobre o relevo', W, 'const drape = (geom, yOff, hex)'], TILES] },
  landuse: { n: 'Quadra, playground ou pista de atletismo', over: 1.2, from: `camada "landuse", class=pitch/playground/track, do ${OFM}`, code: [['recorte sobre o relevo', W, 'const drape = (geom, yOff, hex)'], TILES] },
  'aero:*': { n: 'Aeroporto (pista, taxiway ou pátio)', layer: ['airports'], over: 1.5, from: `camada "aeroway" do ${OFM}`, code: [['modelo do aeroporto', 'src/engine/airport.js', 'export function airportModel'], ['aeroportos no bloco', W, '// ---- aeroportos'], TILES] },
  parklot: { n: 'Piso do estacionamento', layer: ['life-parked'], over: 1.6, from: 'áreas de estacionamento do Overture Maps', code: [['áreas e vagas', 'src/engine/parking.js', 'export async function parkingLots'], ['piso no bloco', W, '// ---- camada "Carros estacionados"']] },
  parkmark: { n: 'Demarcação das vagas do estacionamento', layer: ['life-parked'], over: 1.7, from: 'procedural, sobre as áreas de estacionamento do Overture Maps', code: [['áreas e vagas', 'src/engine/parking.js', 'export async function parkingLots'], ['linhas das vagas', W, '// demarcação das vagas']] },
  struct: { n: 'Estrutura viária', layer: ['roads'], over: 2, from: `procedural, pelo perfil das vias (camada "transportation" do ${OFM})`, code: ROADS },
  'st:*': { n: 'Estrutura viária', layer: ['roads'], over: 2, from: `procedural, pelo perfil das vias (pontes, túneis e cortes da camada "transportation" do ${OFM})`, code: ROADS },
  roadmap: {
    n: 'Mapa das vias (depuração): eixos como vêm do dado', layer: ['roadmap'], top: true,
    from: `camada "transportation" do ${OFM}, sem tratamento`, code: [['fitas, vértices e setas', W, '// ---- camada "Mapa das vias"'], TILES],
  },
  water: { n: 'Água (superfície)', rel: ['reflect', 'riverbeds'], over: 1, from: `camadas "water" e "waterway" do ${OFM}`, code: [['superfície no nível da margem', W, '// ---- água: superfície plana'], ['modelo da água', 'src/engine/water.js', 'export async function waterModel'], TILES] },
  bld: {
    n: 'Prédio', rel: ['estheights', 'overture', 'archi', 'windows'], over: 5,
    from: `camada "building" do ${OFM} (altura render_height); com "Prédios Overture", polígonos e alturas do Overture Maps; com "Altura estimada", altura estimada onde o dado não traz`,
    code: [['seleção e alturas', W, '// ---- prédios'], ['paredes, telhado e janelas', W, '// ---- prédios em 3D'], ['alturas estimadas', 'src/engine/heights.js', 'export function estimateHeights'], ['Overture', 'src/engine/overture.js', 'export function overtureBuildings']],
  },
  'bld:wall': { n: 'Prédio — parede', base: 'bld' },
  'bld:roof': { n: 'Prédio — telhado', base: 'bld' },
  'bld:balcony': { n: 'Prédio — varanda (arquitetura procedural)', base: 'bld', code: [['varandas por vão ou corridas', 'src/engine/archi.js', '// varandas'], ['receita do estilo (balc)', 'src/engine/archi-defs.js', 'export const STYLES']] },
  'bld:detail': { n: 'Prédio — detalhe (friso, cornija, bay window, chaminé, caixa d\'água)', base: 'bld', code: [['relevo e extras do telhado', 'src/engine/archi.js', 'function extras'], ['receita do estilo', 'src/engine/archi-defs.js', 'export const STYLES']] },
  'bld:lot': { n: 'Lote — muro, portão, degraus, rampa da garagem, marquise, guarita', base: 'bld', code: [['regras do lote', 'src/engine/lots.js', 'export function lotRun'], ['tipos de lote', 'src/engine/archi-defs.js', 'export const LOTS']] },
  lot: { n: 'Lote — chão (entrada de carro, caminho, gramado, canteiro, vagas)', layer: ['archi'], over: 3, from: 'procedural: recuo até a rua, pela planta do prédio e pelo tipo de lote do estilo', code: [['regras do lote', 'src/engine/lots.js', 'export function lotRun'], ['tipos de lote', 'src/engine/archi-defs.js', 'export const LOTS'], ['lotes no bloco', W, 'LOTES (lots.js)']] },
  canopy: { n: 'Copa de mata (vegetação pela foto)', layer: ['satveg'], over: 5, from: 'foto de satélite Esri World Imagery, classificada pixel a pixel', code: [['classificação da foto', 'src/engine/vegetation.js', 'export function classify'], ['malha da copa (formas e cores por bioma)', 'src/engine/vegetation.js', 'export function canopyMesh'], ['mata de cada bioma', 'src/engine/biome.js', 'const BIOMES'], ['árvores no bloco', W, '// ---- árvores']] },
  trunks: { n: 'Troncos da mata', layer: ['satveg'], over: 5, from: 'procedural, embaixo da copa tirada da foto de satélite Esri', code: [['malha da copa e troncos', 'src/engine/vegetation.js', 'export function canopyMesh'], ['árvores no bloco', W, '// ---- árvores']] },
  trees: { n: 'Árvore (espécie do bioma)', rel: ['satveg', 'satground'], over: 5, from: `espécie e porte pelo bioma da região do planeta (latitude, longitude, altitude), em manchas que alternam; com "Vegetação (satélite)": posição e copa das árvores isoladas achadas na foto Esri; sem ela: sorteadas dentro de parques e matas do ${OFM}; "Gramados pela foto" acrescenta as do chão livre`, code: [['biomas e espécies', 'src/engine/biome.js', 'export function biomeAt'], ['modelos 3D', 'src/engine/plantgeo.js', 'export function makeTreeGeometries'], ['árvores no bloco', W, '// ---- árvores'], ['árvores isoladas da foto', 'src/engine/vegetation.js', 'export function singleTrees'], ['chão livre', 'src/engine/vegetation.js', 'export function freeGround']] },
  treeao: { n: 'Sombra de contato da árvore', over: 4, from: 'procedural, um disco embaixo de cada árvore', code: [['árvores no bloco', W, '// ---- árvores']] },
  garden: { n: 'Jardim (arbusto, flores, cerca viva, floreira)', layer: ['sidewalk'], over: 5, from: 'regra de jardim na frente dos lotes, atrás da calçada', code: [['regras do jardim', 'src/engine/sidewalk.js', 'regra 6: jardim'], ['peças', 'src/engine/world.js', 'function makeGardenGeometries']] },
  shrubs: { n: 'Arbusto / planta baixa (espécie do bioma)', rel: ['satveg', 'satground'], over: 5, from: 'canteiros, moitas e sub-bosque das áreas verdes, e plantas do chão livre (foto Esri), com as espécies do bioma da região', code: [['plantas das áreas verdes', 'src/engine/vegetation.js', 'export function greenPlants'], ['biomas e espécies', 'src/engine/biome.js', 'export function biomeAt'], ['modelos 3D', 'src/engine/plantgeo.js', 'export function makePlantGeometries'], ['chão livre', 'src/engine/vegetation.js', 'export function freeGround']] },
  // ------------------------------------------------------------------ iluminação pública (layers/lighting.js)
  'light:post': { n: 'Poste de iluminação', layer: ['lighting'], rel: ['lighting-wires'], over: 9, from: `procedural, ao longo das vias (camada "transportation" do ${OFM}) pelas regras de espaçamento por tipo de via`, code: [['posição dos postes', 'src/engine/lighting.js', 'export function streetLights'], ['postes no bloco', W, '// ---- camada "Iluminação pública"'], ['modelos 3D', 'src/layers/lighting.js', 'function setup']] },
  'light:tower': { n: 'Torre ou poste da rede elétrica', layer: ['lighting-wires'], over: 9, from: 'linhas e torres de energia do Overture Maps / OSM (power)', code: [['rede elétrica', 'src/engine/lighting.js', 'export function powerGrid'], ['dados de energia', 'src/engine/lighting.js', 'export async function powerData'], ['postes no bloco', W, '// ---- camada "Iluminação pública"']] },
  'light:lens': { n: 'Luminária do poste (vidro)', layer: ['lighting'], over: 9, from: 'procedural, junto com o poste', code: [['posição dos postes', 'src/engine/lighting.js', 'export function streetLights'], ['modelos 3D', 'src/layers/lighting.js', 'function setup']] },
  'light:pool': { n: 'Poça de luz do poste', layer: ['lighting'], over: 6, from: 'procedural, um disco no chão embaixo de cada luminária', code: [['disco e halo', 'src/layers/lighting.js', 'poça de luz']] },
  'light:halo': { n: 'Halo da luminária', layer: ['lighting'], over: 9, from: 'procedural, um ponto em cada luminária', code: [['disco e halo', 'src/layers/lighting.js', 'poça de luz']] },
  'light:wires': { n: 'Fios da rede elétrica', layer: ['lighting-wires'], over: 9, from: 'vãos entre os postes (procedural) e linhas de transmissão do dado de energia', code: [['vãos', 'src/engine/lighting.js', 'export function overhead'], ['rede elétrica', 'src/engine/lighting.js', 'export function powerGrid'], ['catenária', 'src/layers/lighting.js', 'function span']] },
  // ------------------------------------------------------------------ carros estacionados (life/parked.js)
  parked: { n: 'Carro estacionado', layer: ['life-parked'], over: 9, from: 'vagas das áreas de estacionamento do Overture Maps e vagas de rua na faixa de estacionamento das vias', code: [['carros nas áreas', 'src/engine/parking.js', 'export function parkedCars'], ['carros na rua', 'src/engine/parking.js', 'export function streetCars'], ['vagas de rua', R, 'VAGAS NA RUA'], ['lista no bloco', W, 'result.parked = a']] },
  'parked:shadow': { n: 'Sombra do carro estacionado', layer: ['life-parked'], over: 5, from: 'procedural', code: [['sombras', 'src/life/parked.js', 'function build']] },
  // ------------------------------------------------------------------ trânsito (life/life.js + life/sim.js)
  'veh:hatch': VEH('Carro (hatch)', 'life-cars'), 'veh:sedan': VEH('Carro (sedã)', 'life-cars'), 'veh:suv': VEH('Carro (SUV)', 'life-cars'),
  'veh:pickup': VEH('Picape', 'life-cars'), 'veh:van': VEH('Van', 'life-cars'), 'veh:bus': VEH('Ônibus', 'life-bus'),
  'veh:truck': VEH('Caminhão', 'life-trucks'), 'veh:semi': VEH('Carreta (cavalo)', 'life-trucks'), 'veh:trailer': VEH('Carreta (reboque)', 'life-trucks'),
  'veh:moto': VEH('Moto', 'life-motos'), 'veh:motobox': VEH('Moto com baú', 'life-motos'),
  'veh:glow': { ...VEH('Faróis e lanternas', 'life-cars'), layer: ['life-cars', 'life-motos', 'life-bus', 'life-trucks'], code: [['luzes do veículo', LIFE, 'function glowGeo'], ['matrizes aplicadas em', LIFE, 'class VehView']] },
  'veh:shadow': { ...VEH('Sombra do veículo', 'life-cars'), layer: ['life-cars', 'life-motos', 'life-bus', 'life-trucks'], over: 5 },
  'veh:*': VEH('Veículo', 'life-cars'),
  'train:*': { n: 'Trem, metrô ou bonde', layer: ['life-rail'], over: 9, from: `simulação (procedural) sobre os trilhos da camada "transportation" (class=rail/transit) do ${OFM}`, code: [['simulação', SIM, '  step(dt, h, cam, focus, planes, night, out)'], ['modelo do vagão', LIFE, 'function railCarGeo'], ['matrizes aplicadas em', LIFE, 'class TrainView']] },
  'furn:poles': { n: 'Poste de semáforo ou de placa', layer: ['life-sig', 'life-signs'], over: 9, from: `procedural: regras de trânsito do país sobre os cruzamentos das vias (${OFM})`, code: [['mobiliário montado em', SIM, 'const geo = { poles: poles.arrays()'], ['malha criada em', LIFE, 'class FurnView']] },
  'furn:marks': { n: 'Faixa de pedestres / linha de retenção', layer: ['life-marks'], over: 3, from: `procedural: nos cruzamentos das vias (${OFM})`, code: [['mobiliário montado em', SIM, 'const geo = { poles: poles.arrays()'], ['malha criada em', LIFE, 'class FurnView']] },
  'furn:signs': { n: 'Placa de trânsito', layer: ['life-signs'], over: 9, from: 'procedural: PARE, preferência e velocidade pelas regras do país', code: [['mobiliário montado em', SIM, 'const geo = { poles: poles.arrays()'], ['desenho das placas', LIFE, 'function signAtlas'], ['malha criada em', LIFE, 'class FurnView']] },
  'furn:lamps': { n: 'Luzes do semáforo', layer: ['life-sig'], over: 9, from: 'procedural: plano de tempos de cada cruzamento na simulação', code: [['mobiliário montado em', SIM, 'const geo = { poles: poles.arrays()'], ['cores ao vivo', LIFE, 'acende as luzes conforme o estado']] },
  'furn:halo': { n: 'Brilho do semáforo', layer: ['life-sig'], over: 9, from: 'procedural', code: [['mobiliário montado em', SIM, 'const geo = { poles: poles.arrays()'], ['cores ao vivo', LIFE, 'acende as luzes conforme o estado']] },
  'furn:dbg': { n: 'Depuração do trânsito (controles dos cruzamentos)', layer: ['trafficdbg', 'roadmap'], top: true, from: 'simulação de trânsito', code: [['mobiliário montado em', SIM, 'const geo = { poles: poles.arrays()'], ['malha criada em', LIFE, 'class FurnView']] },
  'furn:dlive': { n: 'Depuração do trânsito (semáforos ao vivo)', layer: ['trafficdbg', 'roadmap'], top: true, from: 'simulação de trânsito', code: [['mobiliário montado em', SIM, 'const geo = { poles: poles.arrays()'], ['cores ao vivo', LIFE, 'depuração: barra e disco de cada aproximação']] },
  path: { n: 'Caminho do veículo ou alcance da placa escolhida (depuração)', layer: ['trafficdbg', 'roadmap'], top: true, from: 'simulação de trânsito (veículo, placa ou semáforo escolhido com clique)', code: [['fita e setas', LIFE, 'class PathView']] },
  // ------------------------------------------------------------------ céu
  sky: { n: 'Céu', layer: ['sky'], over: -1, from: 'procedural: espalhamento da luz do sol no ar, nuvens e estrelas calculados no shader', code: [['material do céu', 'src/layers/atmosphere.js', 'export function makeSkyMaterial'], ['posição do sol', 'src/app.js', 'SUN_DIR']] },
};

export function entryOf(key) {
  let e = CATALOG[key] || CATALOG[String(key).split(':')[0] + ':*'];
  if (e?.base) e = { ...CATALOG[e.base], ...e };
  return e || null;
}
