// Arquitetura procedural: SÓ DADOS. Lido pelo worker (engine/archi.js monta a geometria) e pelo painel
// (layers/archi-panel.js mostra e ajusta). Nenhum estilo é um modelo pronto: cada um é uma receita de proporções,
// cores e peças que o gerador aplica à planta real do prédio (OSM/Overture), seja ela qual for.
//
// Modelo único:   prédio = planta × pilha vertical × gramática da fachada × telhado × extras
//   planta ........ o contorno real; dele saem área, eixo dominante (caixa orientada), largura, paredes de divisa
//   pilha ......... soco, térreo (gh), n andares-tipo (fh, ajustado para fechar na altura real), coroamento
//   fachada ....... cada parede é dividida em vãos (bay); a janela é um retângulo dentro da célula vão × andar
//   telhado ....... família "planos" (duas águas, quatro águas, shed, arco...) recortada na planta, ou "anel"
//                   (mansarda, escalonado) por recuo do contorno, ou laje com platibanda
//   extras ........ varandas, bay windows, cornijas, chaminés, caixa d'água, casa de máquinas, lojas no térreo
//
// Campos de um estilo (o que falta vem de BASE):
//   n ....... nome no painel
//   cls ..... portes em que cabe: shed (edícula), house, low (3–4 andares), mid, tower, hall (galpão)
//   use ..... usos: res, com, ind, inst
//   w ....... peso por região ({ uk: 6, _: 0.2 }; "_" vale para as regiões não citadas)
//   fh, gh .. pé-direito do andar-tipo e do térreo (m)          bay ... largura do vão (m)
//   wall, trim, roofC ... paletas (hex sRGB)
//   win ..... janela do andar-tipo [largura (fração do vão), base, topo (frações do andar)]
//   gwin .... janela do térreo (omitida = win)                   glass . tom do vidro 0 escuro … 1 claro
//   lit ..... luz à noite: 1 casa (quente), 2 escritório (fria)
//   frame, split, slab ... moldura clara, montante no meio, linha de laje em cada andar (0/1)
//   plinth .. soco escuro (m)   band ... friso acima do térreo (saliência, m)   cornice ... cornija no topo (m)
//   parapet . platibanda da laje (m)
//   roof .... pesos dos tipos: flat gable hip shed saltbox gambrel mansard barrel sawtooth multigable monitor
//   pitch ... inclinação (graus)   eave ... beiral (m)
//   balc .... varandas { p: chance do prédio ter, mode: 'bay' (uma por vão) | 'cont' (corrida), every: de quantos em
//             quantos vãos, depth (m), wf: largura (fração do vão), rail: 'solid'|'glass'|'bar', sides: 'front'|'all',
//             floors: 'all' | 'haus' (2º e último) }
//   bayWin .. chance de bay window por unidade   shop ... chance de loja no térreo
//   unitW ... largura da unidade geminada (m; 0 = prédio único)   unitCol ... cada unidade com a sua cor
//   door, garage ... porta na frente / chance de portão de garagem
//   chimney, tank, machine, ac, stack, vent ... chances dos extras
//   tankC ... cor da caixa d'água   tiers ... recuos escalonados no topo (torres)

export const BASE = {
  fh: 3.0, gh: 3.1, bay: 3.0,
  wall: ['#d8d2c6', '#cfc8ba', '#e2ddd3', '#c7c2b8'], trim: ['#eeeae2'], roofC: ['#8a8d8f', '#7d8083', '#96999b'],
  win: [0.5, 0.3, 0.84], gwin: null, glass: 0.35, lit: 1,
  frame: 0, split: 0, slab: 0,
  plinth: 0.5, band: 0, cornice: 0, parapet: 0,
  roof: { flat: 1 }, pitch: 30, eave: 0.3,
  balc: null, bayWin: 0, shop: 0, unitW: 0, unitCol: 0, door: 1, garage: 0,
  chimney: 0, tank: 0, machine: 0, ac: 0, stack: 0, vent: 0, tankC: '#9aa0a6', tiers: 0,
};

const BRICK = ['#9a5b45', '#a8674c', '#8c5340', '#b07a5c'], SLATE = ['#4a4e57', '#3f434b', '#5a5753'];
const CLAY = ['#b5613f', '#a8573a', '#c06c48', '#9c5034'], METAL = ['#b8bcc0', '#9fa6ab', '#c8c4b8', '#8f9aa3', '#a8b4b0', '#7e8c96'];
const SHINGLE = ['#5e5a55', '#6b655d', '#4f5358', '#7a6a58'], CONCRETE = ['#bdb9b0', '#c9c5bc', '#aeaaa2'];

export const STYLES = {
  // ---------------- Reino Unido / Irlanda
  uk_victorian_terrace: { n: 'Vitoriana geminada (UK)', cls: ['house', 'low'], use: ['res'], w: { uk: 7, au: 1, us: 0.3 },
    fh: 3.0, gh: 3.1, bay: 2.6, wall: [...BRICK, '#b89a6a', '#c9a877'], trim: ['#f1ede4'], roofC: SLATE,
    win: [0.42, 0.2, 0.86], frame: 1, split: 1, band: 0.1, roof: { gable: 1 }, pitch: 38, eave: 0.15,
    bayWin: 0.8, unitW: 5.2, chimney: 0.95 },
  uk_semi: { n: 'Casa semi-detached (UK)', cls: ['house'], use: ['res'], w: { uk: 5, au: 0.5 },
    fh: 2.8, gh: 2.9, bay: 3.0, wall: ['#e6dcc4', '#d9cfb8', '#a8674c', '#9a5b45', '#efe8d8'], trim: ['#f4f1ea'], roofC: ['#8a4a38', '#6b4a40', ...SLATE],
    win: [0.5, 0.28, 0.84], frame: 1, split: 1, roof: { hip: 3, gable: 1 }, pitch: 35, eave: 0.35, bayWin: 0.6, chimney: 0.8, garage: 0.25 },
  uk_georgian: { n: 'Georgiana / estuque (UK)', cls: ['low', 'mid'], use: ['res', 'com'], w: { uk: 4, us: 0.4, au: 0.5 },
    fh: 3.3, gh: 3.6, bay: 2.9, wall: ['#f0ebdf', '#e8e0cf', '#b89a6a', '#8c5340', '#ede6d6'], trim: ['#f7f4ee'], roofC: SLATE,
    win: [0.4, 0.14, 0.88], frame: 1, split: 1, band: 0.12, cornice: 0.28, parapet: 0.9, roof: { flat: 2, mansard: 1 }, unitW: 6.4, chimney: 0.5, shop: 0.2 },
  // ---------------- Países Baixos / Europa ocidental
  nl_canal: { n: 'Casa de canal (NL)', cls: ['house', 'low'], use: ['res', 'com'], w: { nl: 8, deu: 0.5, nordic: 0.5 },
    fh: 3.1, gh: 3.4, bay: 2.2, wall: ['#6b3f33', '#7d4a3a', '#5a3a34', '#8a5a44', '#4a3a36'], trim: ['#f2efe8'], roofC: ['#3f3a38', '#8a4a38', '#4a4e57'],
    win: [0.62, 0.18, 0.88], frame: 1, split: 1, roof: { gable: 3, gambrel: 1 }, pitch: 52, eave: 0.05, unitW: 5.6, unitCol: 1, shop: 0.2 },
  fr_haussmann: { n: 'Haussmanniano (FR)', cls: ['low', 'mid'], use: ['res', 'com'], w: { weu: 6, med: 1, latam: 0.6, eeu: 0.5 },
    fh: 3.2, gh: 4.0, bay: 2.7, wall: ['#e6dcc6', '#ded2b8', '#d8cdb6', '#ece4d2'], trim: ['#efe8d8'], roofC: ['#6f7d86', '#5f6b73', '#7b878f'],
    win: [0.38, 0.1, 0.9], frame: 1, split: 1, band: 0.15, cornice: 0.3, roof: { mansard: 1 }, shop: 0.7,
    balc: { p: 0.9, mode: 'cont', depth: 0.7, rail: 'bar', sides: 'front', floors: 'haus' }, chimney: 0.6 },
  fr_maison: { n: 'Casa francesa', cls: ['house', 'shed'], use: ['res'], w: { weu: 5, med: 1 },
    fh: 2.8, gh: 2.9, wall: ['#ece3cf', '#e3d8c0', '#f1ebdc', '#d9ccb0'], trim: ['#cfd8dc', '#f4f1ea', '#8a9aa3'], roofC: [...CLAY, ...SLATE],
    win: [0.4, 0.22, 0.86], frame: 1, roof: { hip: 2, gable: 2 }, pitch: 38, chimney: 0.6, garage: 0.2 },
  // ---------------- Alemanha / Europa central
  de_altbau: { n: 'Altbau (DE/AT/CZ)', cls: ['low', 'mid'], use: ['res', 'com'], w: { deu: 6, nordic: 2, eeu: 2, weu: 1, nl: 1 },
    fh: 3.3, gh: 3.8, bay: 2.8, wall: ['#e8d9b0', '#d9c9a0', '#e3c7a6', '#cfd6c0', '#d8b9a0', '#c8d0d8', '#ecdcc0'], trim: ['#f3efe6'], roofC: ['#9a4f3a', '#8a4a38', '#4f5358'],
    win: [0.42, 0.16, 0.86], frame: 1, split: 1, band: 0.12, cornice: 0.22, roof: { gable: 2, mansard: 2, hip: 1 }, pitch: 42, eave: 0.2, shop: 0.4, chimney: 0.4,
    balc: { p: 0.3, mode: 'bay', every: 3, depth: 0.9, wf: 0.8, rail: 'bar', sides: 'front' } },
  de_haus: { n: 'Casa alemã', cls: ['house', 'shed'], use: ['res'], w: { deu: 6, weu: 1, eeu: 1.5, nl: 1.5 },
    fh: 2.8, gh: 2.8, wall: ['#f1eee6', '#e8e3d6', '#efe6cf', '#dcd6c8'], trim: ['#f6f4ef'], roofC: ['#9a4f3a', '#8a4433', '#3f434b', '#55504c'],
    win: [0.44, 0.26, 0.84], frame: 1, roof: { gable: 4, hip: 1, saltbox: 0.5 }, pitch: 44, eave: 0.4, chimney: 0.6, garage: 0.3 },
  // ---------------- Mediterrâneo
  med_house: { n: 'Casa mediterrânea', cls: ['house', 'shed'], use: ['res'], w: { med: 6, mena: 0.6, latam: 0.6 },
    fh: 2.9, gh: 3.0, wall: ['#f3eee2', '#ecdcb8', '#e6c99a', '#efe3cc', '#e3b98a'], trim: ['#f8f5ee'], roofC: CLAY,
    win: [0.36, 0.28, 0.82], roof: { hip: 3, gable: 2, flat: 1 }, pitch: 20, eave: 0.4, chimney: 0.3, parapet: 0.5 },
  med_block: { n: 'Prédio mediterrâneo', cls: ['low', 'mid', 'tower'], use: ['res', 'com'], w: { med: 6, mena: 1 },
    fh: 3.0, gh: 3.6, bay: 3.1, wall: ['#ecd9a8', '#e6c690', '#e8b89a', '#f0e6d0', '#d9a883', '#efe0b8'], trim: ['#f5f0e4'], roofC: [...CLAY, '#b0aca3'],
    win: [0.4, 0.14, 0.86], frame: 1, cornice: 0.2, parapet: 0.6, roof: { flat: 3, hip: 2 }, pitch: 18, shop: 0.5, tank: 0.2,
    balc: { p: 0.85, mode: 'bay', every: 2, depth: 1.0, wf: 0.75, rail: 'bar', sides: 'front' } },
  // ---------------- Nórdicos / Leste europeu
  nordic_wood: { n: 'Casa de madeira nórdica', cls: ['house', 'shed'], use: ['res'], w: { nordic: 8, eeu: 0.6, us: 0.3 },
    fh: 2.7, gh: 2.7, bay: 2.8, wall: ['#8e2f25', '#9a3a2c', '#d9b64a', '#f1eee6', '#5f7f93', '#6e7f6a', '#c9c2b0'], trim: ['#f6f4ee'], roofC: ['#3f3f42', '#8a4433', '#4f5358'],
    win: [0.4, 0.28, 0.82], frame: 1, split: 1, plinth: 0.7, roof: { gable: 4, gambrel: 0.6 }, pitch: 36, eave: 0.4, chimney: 0.5 },
  eeu_panel: { n: 'Bloco de painéis (Leste)', cls: ['mid', 'tower', 'low'], use: ['res'], w: { eeu: 8, deu: 1, cn: 0.5, nordic: 1 },
    fh: 2.8, gh: 2.8, bay: 3.2, wall: ['#c9c7c0', '#b8b6ae', '#d6d2c4', '#bfc4c8', '#d8cdb0'], trim: ['#e9e6de', '#8fa3b0', '#b06a50'], roofC: CONCRETE,
    win: [0.5, 0.3, 0.8], slab: 1, parapet: 0.5, machine: 0.6,
    balc: { p: 0.9, mode: 'bay', every: 2, depth: 1.0, wf: 0.9, rail: 'solid', sides: 'front' } },
  eeu_house: { n: 'Casa do Leste / dacha', cls: ['house', 'shed'], use: ['res'], w: { eeu: 6 },
    fh: 2.7, gh: 2.7, wall: ['#d9d4c8', '#b07a5c', '#c9b48c', '#8fa38f', '#e8e2d2'], trim: ['#f1eee6', '#5f7f93'], roofC: ['#8a4433', '#5a6a7a', '#4f6a55', '#6b655d', '#9fa6ab'],
    win: [0.38, 0.3, 0.8], frame: 1, roof: { gable: 3, hip: 1, gambrel: 1 }, pitch: 36, eave: 0.4, chimney: 0.5 },
  // ---------------- América do Norte
  us_suburban: { n: 'Casa de subúrbio (US)', cls: ['house', 'shed'], use: ['res'], w: { us: 8, au: 1.5 },
    fh: 2.7, gh: 2.8, bay: 3.2, wall: ['#d8cfbc', '#c9c4b8', '#b9c4cc', '#f0ede6', '#c2ae90', '#9aa7a0', '#a9a39a'], trim: ['#f5f3ee'], roofC: SHINGLE,
    win: [0.42, 0.3, 0.82], frame: 1, split: 1, plinth: 0.3, roof: { gable: 3, hip: 3 }, pitch: 27, eave: 0.45, garage: 0.7, chimney: 0.25 },
  us_brownstone: { n: 'Brownstone / rowhouse (US)', cls: ['low', 'house'], use: ['res'], w: { us: 3 },
    fh: 3.3, gh: 3.4, bay: 2.3, wall: ['#6b4a3a', '#7a5544', '#5c4034', '#8a3f32', '#9a5b45'], trim: ['#d8cdbc', '#6b4a3a'], roofC: ['#55585c'],
    win: [0.44, 0.14, 0.86], frame: 1, split: 1, plinth: 1.0, cornice: 0.35, parapet: 0.4, unitW: 6.0, unitCol: 1, bayWin: 0.25 },
  us_walkup: { n: 'Prédio de tijolo (US)', cls: ['low', 'mid'], use: ['res', 'com'], w: { us: 5, _: 0.2 },
    fh: 3.1, gh: 3.8, bay: 2.6, wall: ['#8c4a3a', '#9a5644', '#7a4234', '#a8674c', '#b89a6a'], trim: ['#d9d2c4'], roofC: ['#4f5256', '#5c5c5a'],
    win: [0.42, 0.2, 0.84], frame: 1, split: 1, band: 0.1, cornice: 0.3, parapet: 0.8, shop: 0.5, tank: 0.3, tankC: '#6b4f3a', ac: 0.4 },
  us_artdeco: { n: 'Torre art déco', cls: ['tower'], use: ['com', 'res'], w: { us: 4, cn: 0.5, latam: 0.6, br: 0.5, au: 1 },
    fh: 3.4, gh: 5.0, bay: 2.4, wall: ['#d9cdb4', '#cfc0a4', '#b89a78', '#c9b89a', '#a88a6c'], trim: ['#e6dcc6'], roofC: ['#6f6a60', '#7d8083'],
    win: [0.46, 0.12, 0.84], glass: 0.25, lit: 2, cornice: 0.2, parapet: 0.8, tiers: 3, shop: 0.6, machine: 0.5 },
  // ---------------- Brasil
  br_casa: { n: 'Casa brasileira', cls: ['house', 'shed'], use: ['res'], w: { br: 7, latam: 2 },
    fh: 2.8, gh: 2.9, wall: ['#f2efe6', '#efe3c4', '#f0d9a0', '#cfe0e6', '#f0c8b0', '#cfe3c8', '#e6d2b8', '#d9d4c8'], trim: ['#f7f5f0', '#7a5a44'], roofC: CLAY,
    win: [0.4, 0.32, 0.8], roof: { hip: 3, gable: 3, flat: 1 }, pitch: 24, eave: 0.5, garage: 0.45, tank: 0.5, tankC: '#3f6fb0', plinth: 0.3 },
  br_sobrado: { n: 'Sobrado geminado (BR)', cls: ['house', 'low'], use: ['res', 'com'], w: { br: 6, latam: 2 },
    fh: 2.8, gh: 3.0, bay: 2.6, wall: ['#f2efe6', '#efe3c4', '#e8c9a0', '#cfdde6', '#e6b8a0', '#d6e0c8', '#c9c4b8', '#e0a070'], trim: ['#f7f5f0', '#8a4a38'], roofC: [...CLAY, '#b0aca3'],
    win: [0.46, 0.3, 0.82], frame: 1, parapet: 0.5, roof: { flat: 2, gable: 2, shed: 1 }, pitch: 22, eave: 0.3, unitW: 5.5, unitCol: 1, garage: 0.6, shop: 0.2, tank: 0.5, tankC: '#3f6fb0',
    balc: { p: 0.5, mode: 'bay', every: 2, depth: 0.9, wf: 0.85, rail: 'solid', sides: 'front' } },
  br_predio_sp: { n: 'Prédio residencial paulistano', cls: ['mid', 'tower', 'low'], use: ['res'], w: { br: 9, latam: 3 },
    fh: 2.9, gh: 3.6, bay: 3.2, wall: ['#f0ece2', '#e6dfd0', '#d9d4c8', '#e8dcc0', '#d6ddd0', '#e6cdb8', '#c9b8a0', '#cfd4d8', '#b89a80'], trim: ['#f5f2ea', '#a8674c', '#6f7d86', '#8c5340'], roofC: CONCRETE,
    win: [0.56, 0.3, 0.82], slab: 1, plinth: 0.6, parapet: 1.0, machine: 1, tank: 1, tankC: '#b8b4aa',
    balc: { p: 0.85, mode: 'bay', every: 2, depth: 1.5, wf: 0.9, rail: 'solid', sides: 'all' } },
  br_neoclassico: { n: 'Torre neoclássica (SP)', cls: ['tower', 'mid'], use: ['res'], w: { br: 3, latam: 1 },
    fh: 3.1, gh: 4.5, bay: 3.0, wall: ['#ece4d0', '#e6dcc4', '#efe9da', '#dccfb4'], trim: ['#f6f2e8'], roofC: ['#5f6b73', '#6b655d'],
    win: [0.44, 0.16, 0.86], frame: 1, band: 0.15, cornice: 0.35, parapet: 0.8, roof: { mansard: 2, flat: 1 }, tiers: 1, machine: 0.8,
    balc: { p: 0.9, mode: 'bay', every: 2, depth: 1.3, wf: 0.8, rail: 'bar', sides: 'all' } },
  br_modernista: { n: 'Modernista (BR)', cls: ['mid', 'tower', 'low'], use: ['res', 'com', 'inst'], w: { br: 3, latam: 2, mena: 0.5, af: 0.5 },
    fh: 3.1, gh: 4.2, bay: 3.6, wall: ['#f2f0ea', '#e8e6e0', '#dcd9d0', '#e6e0cc'], trim: ['#f6f5f1', '#3f6fb0', '#c8553a', '#d9b64a'], roofC: CONCRETE,
    win: [0.94, 0.34, 0.82], glass: 0.45, slab: 1, lit: 2, plinth: 0, parapet: 0.6, machine: 0.7, ac: 0.3 },
  br_auto: { n: 'Autoconstrução (bloco aparente)', cls: ['house', 'low', 'shed'], use: ['res'], w: { br: 2.5, latam: 2, af: 1, in: 1 },
    fh: 2.7, gh: 2.7, bay: 3.0, wall: ['#b5694a', '#a85f44', '#c07a58', '#a8a39a', '#bdb6a8', '#c98a68'], trim: ['#a8a39a'], roofC: ['#a8a39a', '#9a958c', '#8d9299'],
    win: [0.34, 0.34, 0.78], plinth: 0, slab: 1, parapet: 0.3, tank: 0.9, tankC: '#3f6fb0', garage: 0.2 },
  // ---------------- América Latina
  latam_colonial: { n: 'Casario colonial', cls: ['house', 'low'], use: ['res', 'com'], w: { latam: 6, mx: 5, br: 1.5, med: 0.6 },
    fh: 3.4, gh: 3.8, bay: 2.6, wall: ['#f3efe4', '#e8c24a', '#3f7fa8', '#d9704a', '#e6a0a0', '#7fb08a', '#f0dca0', '#c8553a'], trim: ['#f8f6f0'], roofC: CLAY,
    win: [0.38, 0.1, 0.84], frame: 1, band: 0.1, cornice: 0.25, roof: { gable: 3, hip: 1, flat: 1 }, pitch: 22, eave: 0.35, parapet: 0.5, unitW: 6.5, unitCol: 1, shop: 0.3,
    balc: { p: 0.4, mode: 'bay', every: 1, depth: 0.6, wf: 0.6, rail: 'bar', sides: 'front' } },
  mx_casa: { n: 'Casa mexicana de laje', cls: ['house', 'low', 'shed'], use: ['res', 'com'], w: { mx: 8, latam: 1.5 },
    fh: 2.8, gh: 2.9, wall: ['#f0e6d0', '#e8a04a', '#d9704a', '#e6c84a', '#7fb0c8', '#e69aa8', '#f3efe4', '#9ac08a', '#c9c4b8'], trim: ['#f6f3ec'], roofC: ['#b0aca3', '#a39e94', '#bdb6a8'],
    win: [0.38, 0.3, 0.8], parapet: 0.6, tank: 0.8, tankC: '#2c2c2e', unitW: 7, unitCol: 1, garage: 0.4, shop: 0.2 },
  // ---------------- Ásia
  jp_house: { n: 'Casa japonesa', cls: ['house', 'shed'], use: ['res'], w: { jp: 8, cn: 1 },
    fh: 2.6, gh: 2.7, bay: 2.7, wall: ['#e6e2d8', '#d6d2c8', '#c9c0b0', '#b8b0a0', '#efece4', '#a89a88', '#8d8a84'], trim: ['#f1efe9', '#5a4a3e'], roofC: ['#3d4650', '#4a4f57', '#55606b', '#6b5a4c'],
    win: [0.5, 0.32, 0.8], frame: 1, plinth: 0.4, roof: { hip: 3, gable: 3 }, pitch: 26, eave: 0.5,
    balc: { p: 0.6, mode: 'bay', every: 2, depth: 0.9, wf: 0.95, rail: 'solid', sides: 'front' } },
  jp_mansion: { n: 'Apartamentos "mansion" (JP)', cls: ['mid', 'tower', 'low'], use: ['res'], w: { jp: 8, cn: 2, sea: 1 },
    fh: 2.8, gh: 3.2, bay: 3.0, wall: ['#e8e4da', '#d9d4c8', '#c8b8a0', '#b8a890', '#cfd2d4', '#a88a70'], trim: ['#f0ede6', '#8d8a84'], roofC: CONCRETE,
    win: [0.6, 0.12, 0.84], slab: 1, parapet: 0.9, machine: 0.8, tank: 0.4,
    balc: { p: 0.95, mode: 'cont', depth: 1.2, rail: 'solid', sides: 'front' } },
  jp_zakkyo: { n: 'Prédio comercial estreito (JP)', cls: ['low', 'mid'], use: ['com'], w: { jp: 5, cn: 2, sea: 2 },
    fh: 3.2, gh: 3.6, bay: 2.2, wall: ['#d9d6d0', '#c8c4bc', '#b0b4b8', '#e6e2d8', '#8d949a', '#a89a88'], trim: ['#c8553a', '#3f6fb0', '#e6c84a', '#f0ede6'], roofC: CONCRETE,
    win: [0.86, 0.2, 0.84], glass: 0.4, lit: 2, slab: 1, parapet: 0.8, shop: 1, ac: 0.8, tank: 0.3 },
  cn_tower: { n: 'Torre residencial (CN/KR)', cls: ['tower', 'mid'], use: ['res'], w: { cn: 9, sea: 3, in: 1 },
    fh: 2.9, gh: 3.6, bay: 3.0, wall: ['#e8dcc8', '#e6c8b8', '#d9d4c8', '#c9b8a0', '#e0d0b0', '#cfd4d8', '#d8a890'], trim: ['#f1ede4', '#8c5340'], roofC: ['#8a4a38', '#6f7d86', ...CONCRETE],
    win: [0.5, 0.22, 0.84], slab: 1, parapet: 0.8, tiers: 1, machine: 0.8,
    balc: { p: 0.8, mode: 'bay', every: 2, depth: 1.1, wf: 0.9, rail: 'glass', sides: 'all' } },
  cn_shophouse: { n: 'Shophouse (Sudeste Asiático)', cls: ['house', 'low'], use: ['res', 'com'], w: { sea: 8, cn: 4, in: 2 },
    fh: 3.2, gh: 3.6, bay: 2.3, wall: ['#f0e6c8', '#e6d0a0', '#cfe0d8', '#e6b8a8', '#d6e0e8', '#f3efe4', '#c8d8a8', '#e0c090'], trim: ['#f7f5f0'], roofC: [...CLAY, '#8d9299'],
    win: [0.5, 0.14, 0.86], frame: 1, split: 1, band: 0.25, cornice: 0.2, roof: { gable: 2, flat: 2 }, pitch: 26, eave: 0.2, parapet: 0.6, unitW: 4.8, unitCol: 1, shop: 0.9, ac: 0.4 },
  in_block: { n: 'Prédio de concreto (Índia)', cls: ['low', 'mid', 'house'], use: ['res', 'com'], w: { in: 9, sea: 1, af: 1, mena: 0.5 },
    fh: 3.0, gh: 3.2, bay: 3.2, wall: ['#f0e6c8', '#e6c0c0', '#cfe6c8', '#c0d8e6', '#f3efe4', '#e6d09a', '#d8b0d0', '#c9c4b8'], trim: ['#f6f3ec', '#c8553a'], roofC: CONCRETE,
    win: [0.42, 0.3, 0.82], slab: 1, parapet: 0.9, tank: 0.9, tankC: '#2c2c2e', shop: 0.3, ac: 0.3,
    balc: { p: 0.8, mode: 'bay', every: 2, depth: 1.1, wf: 0.9, rail: 'solid', sides: 'front' } },
  // ---------------- Oriente Médio / África / Oceania
  mena_house: { n: 'Casa de laje (Oriente Médio)', cls: ['house', 'low', 'shed'], use: ['res', 'com'], w: { mena: 9, in: 1, af: 1 },
    fh: 3.1, gh: 3.2, wall: ['#e6d8b8', '#d9c8a2', '#efe6d0', '#c9b48c', '#f1ece0', '#d8bc90'], trim: ['#f3eee2'], roofC: ['#cfc4a8', '#c2b898', '#d6ccb4'],
    win: [0.32, 0.3, 0.8], plinth: 0, parapet: 0.9, tank: 0.7, tankC: '#e8e6e0', shop: 0.2, ac: 0.4 },
  mena_tower: { n: 'Torre do Golfo', cls: ['tower', 'mid'], use: ['res', 'com'], w: { mena: 5 },
    fh: 3.3, gh: 5.0, bay: 3.0, wall: ['#e0d4b8', '#d6c8a8', '#c9c4b8', '#b8c4cc', '#e8e0cc'], trim: ['#f0ebdc'], roofC: CONCRETE,
    win: [0.8, 0.16, 0.86], glass: 0.55, lit: 2, slab: 1, parapet: 1.0, tiers: 1, machine: 0.8,
    balc: { p: 0.4, mode: 'bay', every: 3, depth: 1.2, wf: 0.9, rail: 'glass', sides: 'all' } },
  af_house: { n: 'Casa de telha metálica (África)', cls: ['house', 'shed', 'low'], use: ['res', 'com'], w: { af: 9 },
    fh: 2.7, gh: 2.8, wall: ['#e6d8b8', '#d9b88a', '#f0ece0', '#c9a070', '#cfd8c8', '#e0c8a0', '#b5694a'], trim: ['#f1ede4'], roofC: ['#8d9299', '#a3a8ad', '#7b4f3a', '#3f6f8f', '#8a4a38', '#5f7f5a'],
    win: [0.32, 0.32, 0.78], plinth: 0.3, roof: { gable: 3, hip: 2, shed: 2 }, pitch: 15, eave: 0.45, tank: 0.3, tankC: '#2f5f3a', shop: 0.15 },
  au_bungalow: { n: 'Bangalô australiano', cls: ['house', 'shed'], use: ['res'], w: { au: 8, us: 0.4 },
    fh: 2.8, gh: 2.9, bay: 3.2, wall: ['#f0ede4', '#d9cfb8', '#a8674c', '#c9b89a', '#b8c4c0', '#e6dcc0'], trim: ['#f6f4ee'], roofC: ['#8a4a38', '#5f7f5a', '#8d9299', '#5a5f66', '#a8573a'],
    win: [0.44, 0.28, 0.82], frame: 1, split: 1, plinth: 0.7, roof: { hip: 4, gable: 1 }, pitch: 24, eave: 0.7, chimney: 0.3, garage: 0.5 },
  // ---------------- Internacional
  intl_house: { n: 'Casa genérica', cls: ['house', 'shed'], use: ['res'], w: { _: 0.6 },
    wall: ['#ece8dc', '#ddd6c6', '#e6dcc4', '#d0ccc2'], roofC: [...CLAY, ...SHINGLE], roof: { gable: 2, hip: 2, flat: 1 }, pitch: 28, eave: 0.35, chimney: 0.3, garage: 0.3 },
  intl_res_block: { n: 'Prédio residencial genérico', cls: ['low', 'mid'], use: ['res'], w: { _: 1 },
    fh: 2.9, gh: 3.2, win: [0.5, 0.28, 0.84], slab: 1, parapet: 0.7, machine: 0.3,
    balc: { p: 0.6, mode: 'bay', every: 2, depth: 1.2, wf: 0.85, rail: 'solid', sides: 'front' } },
  intl_res_tower: { n: 'Torre residencial genérica', cls: ['tower'], use: ['res'], w: { _: 1.2, us: 2, au: 3, weu: 2, deu: 2, uk: 3, nordic: 2 },
    fh: 3.0, gh: 4.2, bay: 3.2, wall: ['#e2ddd3', '#cfd4d8', '#d8d2c6', '#b8c0c8', '#c9c4b8'], trim: ['#f0ede6', '#6f7d86'],
    win: [0.7, 0.14, 0.86], glass: 0.45, slab: 1, parapet: 1.0, machine: 0.9,
    balc: { p: 0.7, mode: 'bay', every: 2, depth: 1.4, wf: 0.9, rail: 'glass', sides: 'all' } },
  intl_glass_tower: { n: 'Torre de vidro', cls: ['tower', 'mid'], use: ['com'], w: { _: 3, us: 4, cn: 4, mena: 4, br: 2.5 },
    fh: 3.8, gh: 5.5, bay: 1.5, wall: ['#8fa3b0', '#7d94a3', '#9fb0b8', '#6f8594', '#a8b4b8', '#5f7480'], trim: ['#c9d2d8'], roofC: ['#7d8083', '#8a8d8f'],
    win: [0.92, 0.06, 0.92], glass: 0.6, lit: 2, plinth: 0, parapet: 1.2, tiers: 0, machine: 0.9, ac: 0.3, door: 1 },
  intl_office: { n: 'Escritórios (janela em fita)', cls: ['low', 'mid', 'tower'], use: ['com', 'inst'], w: { _: 3 },
    fh: 3.5, gh: 4.2, bay: 3.0, wall: ['#d9d6d0', '#c8c4bc', '#e6e2d8', '#b8bcc0', '#cfc8b8'], trim: ['#eeeae2'], roofC: CONCRETE,
    win: [0.96, 0.3, 0.8], glass: 0.45, lit: 2, slab: 1, parapet: 0.8, ac: 0.7, machine: 0.5, shop: 0.3 },
  intl_shop: { n: 'Comércio de rua', cls: ['house', 'low', 'shed'], use: ['com'], w: { _: 3 },
    fh: 3.2, gh: 3.8, bay: 3.0, wall: ['#e6e2d8', '#d9d4c8', '#efe6d0', '#cfc8b8', '#e0d6c0'], trim: ['#f2efe8'], roofC: CONCRETE,
    win: [0.5, 0.26, 0.84], parapet: 0.9, shop: 1, ac: 0.6, unitW: 7, unitCol: 1 },
  intl_bigbox: { n: 'Hipermercado / shopping', cls: ['hall'], use: ['com'], w: { _: 3, us: 5 },
    fh: 4.5, gh: 5.0, bay: 6.0, wall: ['#e2ddd0', '#d6d2c8', '#cfc6b0', '#e8e4da', '#c9c4b8'], trim: ['#c8553a', '#3f6fb0', '#e6b84a', '#4f8f5a'], roofC: ['#c9c9c4', '#b8b8b4', '#d6d4cc'],
    win: [0.0, 0.3, 0.8], gwin: [0.8, 0.04, 0.6], glass: 0.4, lit: 2, band: 0.2, parapet: 1.2, ac: 1, shop: 0 },
  intl_institutional: { n: 'Escola / hospital / público', cls: ['low', 'mid', 'house', 'hall'], use: ['inst'], w: { _: 3 },
    fh: 3.5, gh: 3.8, bay: 3.2, wall: ['#e6dcc4', '#d9d4c8', '#b07a5c', '#c9c4b8', '#ece6d6', '#a8674c'], trim: ['#f2efe8'], roofC: [...CONCRETE, '#8a4a38'],
    win: [0.6, 0.26, 0.82], frame: 1, slab: 1, band: 0.12, parapet: 0.7, roof: { flat: 3, hip: 1 }, pitch: 20, ac: 0.5 },
  // ---------------- Indústria e galpões
  ind_shed_gable: { n: 'Galpão de duas águas', cls: ['hall', 'low', 'house'], use: ['ind', 'com'], w: { _: 4 },
    fh: 4.5, gh: 5.0, bay: 5.0, wall: [...METAL, '#d6d2c4', '#b5694a'], trim: ['#8f9aa3', '#c8553a', '#3f6fb0'], roofC: METAL,
    win: [0.0, 0.5, 0.8], gwin: [0.5, 0.62, 0.86], glass: 0.5, lit: 2, plinth: 1.0, roof: { multigable: 1 }, pitch: 12, eave: 0, garage: 1, vent: 0.6 },
  ind_sawtooth: { n: 'Fábrica com shed (dente de serra)', cls: ['hall', 'low'], use: ['ind'], w: { _: 2, uk: 3, deu: 3, br: 2.5, weu: 2.5 },
    fh: 4.5, gh: 5.5, bay: 5.0, wall: ['#9a5b45', '#a8674c', '#c8c4b8', '#b8bcc0', '#8c5340'], trim: ['#d9d2c4'], roofC: ['#8d9299', '#a3a8ad', '#7e8c96'],
    win: [0.0, 0.5, 0.8], gwin: [0.6, 0.5, 0.86], glass: 0.5, lit: 2, plinth: 1.0, roof: { sawtooth: 1 }, eave: 0, garage: 1, stack: 0.4 },
  ind_barrel: { n: 'Galpão em arco', cls: ['hall', 'low'], use: ['ind', 'com'], w: { _: 1.5 },
    fh: 4.5, gh: 5.0, bay: 5.0, wall: ['#c8c4b8', '#b8bcc0', '#d6d2c4', '#a8b4b0'], trim: ['#8f9aa3'], roofC: METAL,
    win: [0.0, 0.5, 0.8], gwin: [0.5, 0.6, 0.86], lit: 2, plinth: 0.8, roof: { barrel: 1 }, eave: 0, garage: 1 },
  ind_logistics: { n: 'Centro logístico', cls: ['hall'], use: ['ind', 'com'], w: { _: 3, us: 4 },
    fh: 5.0, gh: 5.5, bay: 6.0, wall: ['#e8e6e0', '#d9d9d4', '#c8ccd0', '#eceae4'], trim: ['#3f6fb0', '#c8553a', '#4f8f5a', '#e6b84a', '#5a5f66'], roofC: ['#d6d4cc', '#c9c9c4', '#b8b8b4'],
    win: [0.0, 0.5, 0.8], gwin: [0.5, 0.05, 0.62], glass: 0.2, lit: 2, band: 0.15, plinth: 0, parapet: 0.8, ac: 0.8 },
  ind_brick_factory: { n: 'Fábrica de tijolo', cls: ['low', 'mid', 'hall'], use: ['ind'], w: { _: 1.5, uk: 3, us: 2, eeu: 2, deu: 2 },
    fh: 4.2, gh: 4.6, bay: 3.4, wall: ['#8c4a3a', '#9a5644', '#7a4234', '#a8674c'], trim: ['#cfc6b4'], roofC: ['#55585c', '#6b655d', '#8d9299'],
    win: [0.7, 0.2, 0.86], glass: 0.4, lit: 2, frame: 1, split: 1, band: 0.1, cornice: 0.2, parapet: 0.6, roof: { flat: 2, monitor: 2, sawtooth: 1 }, pitch: 14, eave: 0, stack: 0.6, garage: 0.6 },
  util_shed: { n: 'Edícula / garagem', cls: ['shed'], use: ['res', 'com', 'ind', 'inst'], w: { _: 1.2 },
    fh: 2.6, gh: 2.6, bay: 3.0, wall: ['#d9d4c8', '#c8c4bc', '#b8a890', '#a8a39a', '#e6e2d8'], roofC: [...METAL, ...CLAY, ...SHINGLE],
    win: [0.3, 0.4, 0.78], plinth: 0, roof: { shed: 3, gable: 2, flat: 2 }, pitch: 14, eave: 0.2, door: 1, garage: 0.5 },
};

export const REGIONS = [
  ['uk', 'Reino Unido / Irlanda'], ['nl', 'Países Baixos'], ['weu', 'França / Bélgica'], ['deu', 'Alemanha / Europa central'],
  ['med', 'Mediterrâneo'], ['nordic', 'Nórdicos'], ['eeu', 'Leste europeu / Rússia'], ['us', 'EUA / Canadá'], ['mx', 'México'],
  ['br', 'Brasil'], ['latam', 'América Latina'], ['jp', 'Japão'], ['cn', 'China / Coreia'], ['sea', 'Sudeste Asiático'],
  ['in', 'Índia'], ['mena', 'Oriente Médio / Norte da África'], ['af', 'África'], ['au', 'Austrália / NZ'],
];

// Região arquitetônica do ponto (caixas largas; é só o sorteio do estilo — o painel pode forçar outra)
export function archRegion(lat, lng) {
  const box = (a, b, c, d) => lat >= a && lat <= b && lng >= c && lng <= d;
  if (box(49.8, 61, -11, 2)) return 'uk';
  if (box(50.7, 53.7, 3.2, 7.3)) return 'nl';
  if (box(54.5, 72, 4, 32)) return 'nordic';
  if (box(42.3, 51.5, -5.5, 8.2)) return 'weu';
  if (box(45.8, 55, 5.8, 24)) return 'deu';
  if (box(34.5, 45.8, -10, 30) || box(35.5, 42.5, 26, 45)) return 'med';
  if (box(41, 72, 19, 180)) return lng > 100 && lat < 54 ? (lng > 129 ? 'jp' : 'cn') : 'eeu';
  if (box(30, 46, 129, 146)) return 'jp';
  if (box(21, 54, 97, 129.5)) return 'cn';
  if (box(5, 36, 63, 92)) return 'in';
  if (box(-11, 23, 92, 141)) return 'sea';
  if (box(-48, -10, 110, 180)) return 'au';
  if (box(12, 38, -17, 63)) return 'mena';
  if (box(-35, 15, -18, 52)) return 'af';
  if (box(14, 32.7, -118, -86) && (lat < 25.8 || (lng > -117.2 && lng < -97.2 && lat < 31.4 + (lng < -106.5 ? 1.2 : 0) - (lng > -104 ? 2.2 : 0)))) return 'mx';
  if (box(24.5, 84, -170, -52)) return 'us';
  if (box(-34, 5.3, -74, -34.7) && !(lng < -57.6 && lat < -19) && !(lng < -69.6) && !(lat > 1.5 && lng < -60)) return 'br';
  if (box(-56, 33, -118, -34)) return 'latam';
  return 'weu';
}

export const ROOFS = [['flat', 'Laje'], ['gable', 'Duas águas'], ['hip', 'Quatro águas'], ['shed', 'Uma água'], ['saltbox', 'Saltbox'], ['gambrel', 'Gambrel'],
  ['mansard', 'Mansarda'], ['barrel', 'Arco'], ['sawtooth', 'Dente de serra'], ['multigable', 'Águas múltiplas'], ['monitor', 'Lanternim']];

// ------------------------------------------------------------------ LOTE: acessos e jardim (engine/lots.js)
// O lote é a faixa entre a fachada da frente e a rua. Regras (as de qualquer cidade, com números por região):
//   - alinhamento: o lote termina onde começa a calçada (2 m da borda do asfalto, a mesma faixa da camada
//     "Calçada"); recuo = distância fachada → alinhamento, medida no mapa. Sem recuo (< 0,8 m) = casa no
//     alinhamento: só degrau e, sem a calçada, a guia rebaixada até o asfalto.
//   - carro: garagem na fachada → entrada de carro (≥ 2,7 m; 5,4 m dupla) alinhada a ela; sem garagem, vaga ao
//     lado da casa (corredor lateral livre ≥ 2,8 m) ou na frente (recuo ≥ 5,5 m, um carro de 4,6 m).
//     Prédio de apartamentos: rampa para o subsolo, ≤ 20 % de inclinação (NBR / códigos de obra), com muretas e
//     portão escuro; pede recuo ≥ 6 m para descer ≥ 1,2 m, senão a vaga fica no nível.
//   - pedestre: caminho da porta ao alinhamento (1,0–2,0 m), degraus de 17–18 cm × 28 cm até a soleira, com
//     patamar de 1 m; a soleira fica acima do chão o quanto a tradição pede (stoop de brownstone, genkan japonês).
//   - fechamento: muro alto e portão de chapa (Brasil, México, Oriente Médio), mureta + cerca viva (Reino Unido),
//     nenhum (subúrbio americano), muro de blocos (Japão), grade (prédios), alambrado (indústria).
//   - jardim: canteiro junto à fachada e junto ao muro, o resto gramado, cascalho ou piso; uma árvore no recuo.
// Campos de um tipo de lote:
//   setback . recuo quando não há rua perto (m)          maxYard . maior recuo tratado como jardim (m)
//   raise ... soleira acima do chão [mín, máx] (m)       stoop .. a escada pode avançar sobre recuo curto (0/1)
//   drive ... chance de entrada de carro por unidade     driveW . largura (m)   dbl ... chance de ser dupla
//   ramp .... chance de rampa para o subsolo             carport  chance de cobertura sobre a vaga
//   car ..... chance de carro parado na vaga (camada "Carros estacionados")
//   path .... chance de caminho até a porta              pathW .. largura (m)
//   ground .. pesos do chão livre: lawn gravel paved pavers   bed ... canteiro na fachada (m)   fenceBed . junto ao muro (m)
//   plants .. plantas por metro de canteiro              tree ... chance de árvore no recuo   planters . chance de vasos
//   fence ... pesos: wall (muro), low (mureta), rail (mureta + grade), picket (cerca de ripas), mesh (alambrado),
//             hedge (cerca viva), none                   fenceH . altura [mín, máx] (m)   fenceC . 'wall' | 'brick' | lista
//   gate .... 'solid' (portão de chapa) | 'bars' (grade) | 'none'                  gateC . cores do portão
//   side .... fecha também as divisas laterais (0/1)    canopy . chance de marquise na entrada   guard . guarita
//   stalls .. vagas pintadas no recuo (comércio)        mailbox  caixa de correio no alinhamento
//   C ....... cores por material: drive, path, paved, lawn, gravel, pavers, bed, step
const LC = { conc: '#bab6ad', lajota: '#b4785a', pavers: '#a8a39a', tile: '#cfc8bb', brick: '#9c5b48', stone: '#9d978c', gravel: '#c9bfae',
  lawn: '#7fa05a', lawnDry: '#9aa766', earth: '#6f5a43', asph: '#55575a', terra: '#b0704f', granite: '#8f8a84', sand: '#d2c3a2', red: '#a65a44' };
export const LOT_BASE = {
  setback: 3, maxYard: 10, raise: [0.15, 0.3], stoop: 0,
  drive: 0, driveW: 2.8, dbl: 0, ramp: 0, carport: 0, car: 0.5,
  path: 0.8, pathW: 1.1, ground: { lawn: 1 }, bed: 0.8, fenceBed: 0, plants: 0.8, tree: 0.25, planters: 0,
  fence: { none: 1 }, fenceH: [0.8, 1.1], fenceC: 'wall', gate: 'none', gateC: ['#3a3d42'], side: 0, canopy: 0, guard: 0, stalls: 0, mailbox: 0,
  C: { drive: [LC.conc], path: [LC.conc], paved: [LC.conc], lawn: [LC.lawn], gravel: [LC.gravel], pavers: [LC.pavers], bed: [LC.earth], step: [LC.conc] },
};
export const LOTS = {
  br_casa: { n: 'Casa brasileira (muro e portão)', setback: 4, maxYard: 9, raise: [0.1, 0.35], drive: 0.85, driveW: 2.9, dbl: 0.15, carport: 0.35, car: 0.6,
    path: 0.75, pathW: 1.0, ground: { paved: 3, lawn: 2, gravel: 0.4 }, bed: 0.6, fenceBed: 0.5, plants: 1, tree: 0.3, planters: 0.25,
    fence: { wall: 5, rail: 2 }, fenceH: [1.8, 2.5], fenceC: 'wall', gate: 'solid', gateC: ['#3a3d42', '#e8e6e0', '#6a4a35', '#2f4f3f', '#7a2e25'], side: 1,
    C: { drive: [LC.conc, LC.lajota, LC.pavers, LC.tile], path: [LC.lajota, LC.tile, LC.conc], paved: [LC.conc, LC.tile, LC.lajota], lawn: [LC.lawn], bed: [LC.earth], step: [LC.tile, LC.lajota, LC.granite] } },
  br_apto: { n: 'Prédio brasileiro (gradil, guarita, rampa)', setback: 5, maxYard: 14, raise: [0.15, 0.5], drive: 0.9, driveW: 3.4, dbl: 0.35, ramp: 0.65, car: 0,
    path: 1, pathW: 1.8, ground: { lawn: 3, paved: 2, pavers: 1 }, bed: 1.2, fenceBed: 1.0, plants: 1.2, tree: 0.6, planters: 0.5,
    fence: { rail: 6, wall: 2 }, fenceH: [2.0, 2.6], fenceC: 'trim', gate: 'bars', gateC: ['#2f3236', '#e8e6e0', '#3d4a3f'], side: 1, canopy: 0.75, guard: 0.6,
    C: { drive: [LC.pavers, LC.conc, LC.granite], path: [LC.granite, LC.tile, LC.stone], paved: [LC.tile, LC.pavers], lawn: [LC.lawn], bed: [LC.earth], step: [LC.granite, LC.stone] } },
  latam_casa: { n: 'Casa latino-americana / mexicana (muro alto)', setback: 3, maxYard: 8, raise: [0.1, 0.3], drive: 0.6, driveW: 2.8, car: 0.5,
    path: 0.5, pathW: 1.0, ground: { paved: 4, lawn: 1 }, bed: 0.6, fenceBed: 0.6, plants: 0.9, tree: 0.3, planters: 0.5,
    fence: { wall: 6, rail: 2 }, fenceH: [2.0, 2.8], fenceC: 'wall', gate: 'solid', gateC: ['#3a3d42', '#2f4f3f', '#6a4a35', '#1f3f6f'], side: 1,
    C: { drive: [LC.conc, LC.terra], path: [LC.terra, LC.tile], paved: [LC.conc, LC.terra], bed: [LC.earth], step: [LC.terra, LC.tile] } },
  uk_terrace: { n: 'Casa geminada britânica (mureta e jardinzinho)', setback: 2.5, maxYard: 6, raise: [0.35, 0.6], stoop: 1, drive: 0.1, driveW: 2.7,
    path: 1, pathW: 1.0, ground: { lawn: 2, gravel: 2, pavers: 2 }, bed: 0.6, fenceBed: 0.5, plants: 1, tree: 0.1, planters: 0.3,
    fence: { low: 5, hedge: 2, rail: 2 }, fenceH: [0.7, 1.0], fenceC: 'brick', gate: 'bars', gateC: ['#1f1f22', '#2b3a2f'], side: 1,
    C: { drive: [LC.pavers, LC.gravel], path: ['#b8b2a6', '#8d4f45', LC.stone], paved: [LC.pavers], lawn: [LC.lawn], gravel: [LC.gravel], bed: [LC.earth], step: [LC.stone, '#c9c2b5'] } },
  uk_semi: { n: 'Casa semi-detached / suburbana (UK)', setback: 6, maxYard: 10, raise: [0.15, 0.3], drive: 0.85, driveW: 3.0, dbl: 0.3, car: 0.6,
    path: 0.6, pathW: 1.0, ground: { lawn: 4, gravel: 1, pavers: 1 }, bed: 0.8, plants: 0.9, tree: 0.3,
    fence: { low: 3, hedge: 4, none: 1 }, fenceH: [0.6, 1.1], fenceC: 'brick', gate: 'none', side: 1,
    C: { drive: [LC.pavers, LC.gravel, LC.conc], path: [LC.pavers, LC.stone], lawn: [LC.lawn], bed: [LC.earth], step: [LC.stone] } },
  us_suburb: { n: 'Subúrbio americano (gramado aberto)', setback: 8, maxYard: 14, raise: [0.3, 0.6], drive: 0.95, driveW: 3.2, dbl: 0.55, carport: 0.05, car: 0.7,
    path: 0.85, pathW: 1.1, ground: { lawn: 1 }, bed: 1.1, plants: 0.8, tree: 0.6, fence: { none: 8, picket: 1 }, fenceH: [0.9, 1.1], fenceC: ['#f2f0ea'], mailbox: 0.7,
    C: { drive: [LC.conc, '#c4c0b6'], path: [LC.conc], lawn: [LC.lawn, LC.lawnDry], bed: ['#5a4632'], step: [LC.conc, LC.brick] } },
  us_row: { n: 'Brownstone / rowhouse (escadaria)', setback: 3, maxYard: 5, raise: [1.2, 1.7], stoop: 1, drive: 0,
    path: 1, pathW: 1.4, ground: { paved: 2, lawn: 1 }, bed: 0.6, plants: 0.6, tree: 0.15, planters: 0.4,
    fence: { rail: 1 }, fenceH: [0.9, 1.1], fenceC: ['#5a3c30'], gate: 'bars', gateC: ['#1c1c1e'], side: 1,
    C: { path: [LC.stone], paved: [LC.stone, LC.conc], step: ['#6e4a3a', LC.stone] } },
  eu_town: { n: 'Prédio urbano europeu (soleira e pátio frontal)', setback: 2, maxYard: 6, raise: [0.15, 0.45], stoop: 1, drive: 0.1, driveW: 3.0,
    path: 1, pathW: 1.4, ground: { gravel: 2, pavers: 2, lawn: 1 }, bed: 0.8, plants: 0.8, tree: 0.15, planters: 0.4,
    fence: { rail: 4, low: 2, none: 2 }, fenceH: [0.9, 1.3], fenceC: ['#2a2b2e', '#3a3d42'], gate: 'bars', gateC: ['#1f1f22'], side: 0,
    C: { drive: [LC.pavers, LC.granite], path: [LC.granite, LC.pavers], paved: [LC.pavers, LC.granite], gravel: [LC.gravel], step: [LC.stone, LC.granite] } },
  eu_house: { n: 'Casa europeia (cerca, cascalho)', setback: 5, maxYard: 10, raise: [0.15, 0.4], drive: 0.75, driveW: 3.0, dbl: 0.15, carport: 0.25, car: 0.55,
    path: 0.8, pathW: 1.0, ground: { lawn: 4, gravel: 2 }, bed: 0.8, plants: 1, tree: 0.4, planters: 0.2,
    fence: { picket: 2, hedge: 3, low: 2, rail: 1, none: 1 }, fenceH: [0.9, 1.4], fenceC: ['#6e5a44', '#f2f0ea', '#3a3d42', '#8a8478'], gate: 'bars', gateC: ['#3a3d42', '#6e5a44'], side: 1,
    C: { drive: [LC.gravel, LC.pavers, LC.granite], path: [LC.pavers, LC.gravel, LC.stone], lawn: [LC.lawn], gravel: [LC.gravel], step: [LC.stone, LC.granite] } },
  nordic: { n: 'Casa nórdica (gramado, cerca de ripas)', setback: 5, maxYard: 12, raise: [0.3, 0.5], drive: 0.7, driveW: 3.0, car: 0.5,
    path: 0.7, pathW: 1.0, ground: { lawn: 5, gravel: 2 }, bed: 0.6, plants: 0.6, tree: 0.5, fence: { picket: 3, none: 3, hedge: 1 }, fenceH: [0.9, 1.1], fenceC: ['#f2f0ea', '#8a3a2a', '#c9b58a'], gate: 'bars', gateC: ['#f2f0ea'], side: 1,
    C: { drive: [LC.gravel], path: [LC.gravel, LC.stone], lawn: [LC.lawn], gravel: [LC.gravel], step: ['#7a6a58', LC.stone] } },
  med_house: { n: 'Casa mediterrânea (muro caiado, vasos)', setback: 3, maxYard: 8, raise: [0.1, 0.3], drive: 0.45, driveW: 2.8, car: 0.4,
    path: 0.7, pathW: 1.1, ground: { paved: 3, gravel: 2, lawn: 1 }, bed: 0.6, fenceBed: 0.6, plants: 0.8, tree: 0.4, planters: 0.7,
    fence: { wall: 4, low: 2, rail: 1 }, fenceH: [1.2, 2.0], fenceC: 'wall', gate: 'bars', gateC: ['#2f4f6f', '#3a3d42', '#2f4f3f'], side: 1,
    C: { drive: [LC.terra, LC.conc], path: [LC.terra, LC.stone], paved: [LC.terra, LC.stone], gravel: [LC.sand], bed: ['#7a5a3f'], step: [LC.terra, LC.stone] } },
  mena: { n: 'Casa do Oriente Médio / África (muro alto, pátio)', setback: 3, maxYard: 9, raise: [0.1, 0.4], drive: 0.55, driveW: 3.0, car: 0.5,
    path: 0.5, pathW: 1.2, ground: { paved: 4, gravel: 2, lawn: 0.3 }, bed: 0.5, fenceBed: 0.5, plants: 0.5, tree: 0.35, planters: 0.4,
    fence: { wall: 7, rail: 1 }, fenceH: [2.0, 3.0], fenceC: 'wall', gate: 'solid', gateC: ['#3a3d42', '#6a4a35', '#2f4f6f', '#7a6a3a'], side: 1,
    C: { drive: [LC.sand, LC.conc], path: [LC.stone, LC.tile], paved: [LC.sand, LC.tile], gravel: [LC.sand], bed: ['#7a5a3f'], step: [LC.stone, LC.tile] } },
  jp_house: { n: 'Casa japonesa (muro de blocos, vaga na frente)', setback: 1.5, maxYard: 5, raise: [0.25, 0.45], stoop: 1, drive: 0.75, driveW: 2.6, car: 0.65,
    path: 0.8, pathW: 0.9, ground: { gravel: 3, paved: 2, lawn: 0.5 }, bed: 0.5, fenceBed: 0.4, plants: 0.8, tree: 0.35, planters: 0.8,
    fence: { low: 4, wall: 2, hedge: 1, none: 1 }, fenceH: [1.0, 1.5], fenceC: ['#a8a59e', '#c9c5bc', '#8f8a84'], gate: 'bars', gateC: ['#4a4540', '#2a2b2e'], side: 1,
    C: { drive: [LC.conc], path: [LC.stone, LC.granite], paved: [LC.conc], gravel: ['#b8b2a6'], step: [LC.granite, LC.conc] } },
  au_house: { n: 'Casa australiana (gramado, carport)', setback: 6, maxYard: 12, raise: [0.2, 0.5], drive: 0.9, driveW: 3.0, dbl: 0.4, carport: 0.45, car: 0.6,
    path: 0.7, pathW: 1.0, ground: { lawn: 4, gravel: 1 }, bed: 1.0, plants: 0.8, tree: 0.5, fence: { low: 2, picket: 2, none: 3, hedge: 1 }, fenceH: [0.6, 1.2], fenceC: 'brick', gate: 'none', side: 1, mailbox: 0.5,
    C: { drive: [LC.conc, LC.pavers], path: [LC.conc], lawn: [LC.lawn, LC.lawnDry], bed: ['#6a4a35'], step: [LC.conc] } },
  res_block: { n: 'Bloco residencial (gramado aberto, marquise)', setback: 6, maxYard: 18, raise: [0.15, 0.5], drive: 0.4, driveW: 3.2, dbl: 0.6, car: 0.5,
    path: 1, pathW: 2.0, ground: { lawn: 5, paved: 1 }, bed: 1.0, plants: 0.6, tree: 0.6, planters: 0.2,
    fence: { none: 4, rail: 2, hedge: 1 }, fenceH: [1.0, 1.6], fenceC: ['#3a3d42', '#5a6066'], gate: 'none', side: 0, canopy: 0.6,
    C: { drive: [LC.asph, LC.conc], path: [LC.conc, LC.pavers], paved: [LC.pavers], lawn: [LC.lawn], step: [LC.conc, LC.granite] } },
  com_front: { n: 'Comércio / escritório (piso, vasos, vagas)', setback: 2, maxYard: 16, raise: [0, 0.15], drive: 0, path: 0, ground: { paved: 1 }, bed: 0, plants: 0.4, tree: 0.15, planters: 0.6,
    fence: { none: 1 }, canopy: 0.3, stalls: 1, car: 0.55,
    C: { paved: [LC.conc, LC.pavers, LC.tile, LC.granite], step: [LC.granite, LC.conc] } },
  bigbox: { n: 'Hipermercado / shopping (estacionamento)', setback: 6, maxYard: 60, raise: [0, 0.1], drive: 0, path: 0, ground: { paved: 1 }, bed: 0, plants: 0.3, tree: 0.25, planters: 0.5,
    fence: { none: 1 }, canopy: 0.5, stalls: 1, car: 0.6,
    C: { paved: [LC.asph], step: [LC.conc] } },
  inst: { n: 'Escola / hospital / público (grade, gramado)', setback: 5, maxYard: 20, raise: [0.15, 0.6], drive: 0.3, driveW: 3.5, dbl: 0.5, car: 0.4,
    path: 1, pathW: 2.4, ground: { lawn: 4, paved: 1 }, bed: 1.2, plants: 0.6, tree: 0.6, planters: 0.3,
    fence: { rail: 4, mesh: 2, none: 2 }, fenceH: [1.6, 2.2], fenceC: ['#3a3d42', '#2f4f3f', '#5a6066'], gate: 'bars', gateC: ['#2f3236'], side: 0, canopy: 0.7, guard: 0.3,
    C: { drive: [LC.asph, LC.conc], path: [LC.conc, LC.pavers], paved: [LC.conc], lawn: [LC.lawn], step: [LC.conc, LC.granite] } },
  industrial: { n: 'Indústria / galpão (pátio, alambrado)', setback: 8, maxYard: 40, raise: [0, 0.1], drive: 0, path: 0.4, pathW: 1.2, ground: { paved: 4, gravel: 1 }, bed: 0, plants: 0.2, tree: 0.15,
    fence: { mesh: 5, wall: 2, none: 1 }, fenceH: [2.0, 2.6], fenceC: ['#7e858b', '#5a6066'], gate: 'bars', gateC: ['#4a5056', '#c9a227'], side: 1, guard: 0.35, stalls: 0.3, car: 0.4,
    C: { paved: [LC.conc, '#a9a69e', LC.asph], path: [LC.conc], gravel: ['#a49e92'], step: [LC.conc] } },
  none: { n: 'Sem lote', off: 1 },
};
// tipo de lote de cada estilo: um id ou { uso: id, _: id }
export const LOT_OF = {
  uk_victorian_terrace: 'uk_terrace', uk_semi: 'uk_semi', uk_georgian: { res: 'uk_terrace', _: 'eu_town' }, nl_canal: 'eu_town', fr_haussmann: 'eu_town', fr_maison: 'eu_house',
  de_altbau: 'eu_town', de_haus: 'eu_house', med_house: 'med_house', med_block: { res: 'eu_town', _: 'com_front' }, nordic_wood: 'nordic', eeu_panel: 'res_block', eeu_house: 'eu_house',
  us_suburban: 'us_suburb', us_brownstone: 'us_row', us_walkup: { res: 'us_row', _: 'com_front' }, us_artdeco: 'com_front',
  br_casa: 'br_casa', br_sobrado: { com: 'com_front', _: 'br_casa' }, br_predio_sp: 'br_apto', br_neoclassico: 'br_apto', br_modernista: { res: 'br_apto', inst: 'inst', _: 'com_front' }, br_auto: 'br_casa',
  latam_colonial: { com: 'com_front', _: 'latam_casa' }, mx_casa: { com: 'com_front', _: 'latam_casa' }, jp_house: 'jp_house', jp_mansion: 'res_block', jp_zakkyo: 'none',
  cn_tower: 'res_block', cn_shophouse: 'com_front', in_block: { com: 'com_front', _: 'mena' }, mena_house: { com: 'com_front', _: 'mena' }, mena_tower: 'res_block', af_house: { com: 'com_front', _: 'mena' },
  au_bungalow: 'au_house', intl_house: 'eu_house', intl_res_block: 'res_block', intl_res_tower: 'res_block', intl_glass_tower: 'com_front', intl_office: { inst: 'inst', _: 'com_front' },
  intl_shop: 'com_front', intl_bigbox: 'bigbox', intl_institutional: 'inst',
  ind_shed_gable: { com: 'com_front', _: 'industrial' }, ind_sawtooth: 'industrial', ind_barrel: { com: 'bigbox', _: 'industrial' }, ind_logistics: 'industrial', ind_brick_factory: 'industrial', util_shed: 'none',
};

// Controles do painel. `def` é o valor que NÃO muda nada (os estilos valem como estão escritos acima).
export const PARAMS = [
  { id: 'style', group: 'Estilo', name: 'Estilo', desc: 'Automático sorteia por região, uso e porte. Escolher um aplica o mesmo estilo a TODOS os prédios, para ver como ele se adapta a cada planta e altura.', type: 'select', def: 'auto',
    options: [['auto', 'Automático (região + uso + porte)'], ...Object.entries(STYLES).map(([k, s]) => [k, s.n])] },
  { id: 'region', group: 'Estilo', name: 'Região', desc: 'De que parte do mundo saem os estilos. Automático usa o lugar do mapa.', type: 'select', def: 'auto', options: [['auto', 'Automática (lugar do mapa)'], ...REGIONS] },
  { id: 'seed', group: 'Estilo', name: 'Semente', desc: 'Troca o sorteio de estilos, cores e detalhes.', type: 'range', min: 0, max: 99, step: 1, def: 0 },
  { id: 'fhMul', group: 'Andares', name: 'Pé-direito', desc: 'Multiplica a altura do andar-tipo: com a mesma altura do prédio, menor = mais andares.', type: 'range', min: 0.6, max: 1.6, step: 0.05, def: 1, unit: '×' },
  { id: 'ghMul', group: 'Andares', name: 'Altura do térreo', desc: 'Multiplica a altura do térreo.', type: 'range', min: 0.6, max: 1.8, step: 0.05, def: 1, unit: '×' },
  { id: 'floorsAdd', group: 'Andares', name: 'Andares a mais', desc: 'Acrescenta (ou tira) andares de todos os prédios.', type: 'range', min: -3, max: 12, step: 1, def: 0 },
  { id: 'bayMul', group: 'Fachada', name: 'Largura do vão', desc: 'Menor = mais janelas na mesma parede.', type: 'range', min: 0.5, max: 2, step: 0.05, def: 1, unit: '×' },
  { id: 'winW', group: 'Fachada', name: 'Largura da janela', desc: '', type: 'range', min: 0.4, max: 1.8, step: 0.05, def: 1, unit: '×' },
  { id: 'winH', group: 'Fachada', name: 'Altura da janela', desc: '', type: 'range', min: 0.4, max: 1.6, step: 0.05, def: 1, unit: '×' },
  { id: 'glass', group: 'Fachada', name: 'Vidro', desc: 'Soma ao tom do vidro: negativo escurece, positivo clareia.', type: 'range', min: -0.4, max: 0.5, step: 0.05, def: 0 },
  { id: 'frames', group: 'Fachada', name: 'Molduras e montantes', desc: 'Moldura clara em volta da janela e linha de laje, nos estilos que têm.', type: 'bool', def: true },
  { id: 'relief', group: 'Fachada', name: 'Frisos e cornijas', desc: 'Multiplica a saliência de frisos, cornijas e socos (0 tira).', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'units', group: 'Fachada', name: 'Unidades geminadas', desc: 'Divide a parede comprida em casas (porta, cor e chaminé por unidade).', type: 'bool', def: true },
  { id: 'shops', group: 'Fachada', name: 'Lojas no térreo', desc: 'Multiplica a chance de vitrine no térreo virado para a rua.', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'bayWin', group: 'Fachada', name: 'Bay windows', desc: 'Multiplica a chance de bay window.', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'balcP', group: 'Varandas', name: 'Prédios com varanda', desc: 'Multiplica a chance de o prédio ter varandas (0 tira todas).', type: 'range', min: 0, max: 4, step: 0.1, def: 1, unit: '×' },
  { id: 'balcEvery', group: 'Varandas', name: 'Uma a cada N vãos', desc: '0 = o que o estilo diz.', type: 'range', min: 0, max: 4, step: 1, def: 0 },
  { id: 'balcDepth', group: 'Varandas', name: 'Profundidade', desc: '', type: 'range', min: 0.4, max: 2.5, step: 0.05, def: 1, unit: '×' },
  { id: 'balcMode', group: 'Varandas', name: 'Forma', desc: '', type: 'select', def: 'auto', options: [['auto', 'A do estilo'], ['bay', 'Uma por vão'], ['cont', 'Corrida']] },
  { id: 'balcAll', group: 'Varandas', name: 'Em todas as fachadas', desc: 'Varandas também nas paredes que não dão para a rua.', type: 'bool', def: false },
  { id: 'roof', group: 'Telhado', name: 'Tipo', desc: 'Automático sorteia entre os tipos do estilo.', type: 'select', def: 'auto', options: [['auto', 'O do estilo'], ...ROOFS] },
  { id: 'pitchMul', group: 'Telhado', name: 'Inclinação', desc: '', type: 'range', min: 0.3, max: 2.2, step: 0.05, def: 1, unit: '×' },
  { id: 'eaveMul', group: 'Telhado', name: 'Beiral', desc: '', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'parapetMul', group: 'Telhado', name: 'Platibanda', desc: '', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'extras', group: 'Telhado', name: 'Extras no telhado', desc: 'Chaminés, caixas d\'água, casa de máquinas, ar-condicionado (multiplica as chances).', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'tiers', group: 'Telhado', name: 'Torres escalonadas', desc: 'Recuos no topo das torres, nos estilos que têm.', type: 'bool', def: true },
  { id: 'sat', group: 'Cores', name: 'Saturação', desc: '', type: 'range', min: 0, max: 1.8, step: 0.05, def: 1, unit: '×' },
  { id: 'light', group: 'Cores', name: 'Claridade', desc: '', type: 'range', min: 0.5, max: 1.5, step: 0.05, def: 1, unit: '×' },
  { id: 'vari', group: 'Cores', name: 'Variação entre prédios', desc: '', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'osmMix', group: 'Cores', name: 'Cor do OSM', desc: 'Quanto a cor marcada no mapa (quando existe) entra na parede.', type: 'range', min: 0, max: 1, step: 0.05, def: 0.4 },
  { id: 'lots', group: 'Lote e jardim', name: 'Lotes', desc: 'Recuo da frente: entrada de carro, rampa da garagem, caminho, degraus, muro/cerca e jardim (só no bloco detalhado).', type: 'bool', def: true },
  { id: 'lotType', group: 'Lote e jardim', name: 'Tipo de lote', desc: 'Automático segue o estilo, o uso e a região. Escolher um aplica o mesmo tipo a todos os prédios.', type: 'select', def: 'auto',
    options: [['auto', 'Automático (estilo + uso)'], ...Object.entries(LOTS).map(([k, s]) => [k, s.n])] },
  { id: 'driveP', group: 'Lote e jardim', name: 'Entradas de carro', desc: 'Multiplica a chance de vaga/entrada de carro em cada unidade.', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'rampP', group: 'Lote e jardim', name: 'Rampas de garagem', desc: 'Multiplica a chance de rampa para o subsolo nos prédios (precisa de recuo ≥ 6 m).', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'raiseMul', group: 'Lote e jardim', name: 'Altura da soleira', desc: 'Multiplica quanto a porta fica acima do chão (mais degraus).', type: 'range', min: 0, max: 2.5, step: 0.05, def: 1, unit: '×' },
  { id: 'pathW', group: 'Lote e jardim', name: 'Largura dos caminhos', desc: '', type: 'range', min: 0.5, max: 2, step: 0.05, def: 1, unit: '×' },
  { id: 'fence', group: 'Lote e jardim', name: 'Muro / cerca', desc: 'Automático = o do tipo de lote.', type: 'select', def: 'auto',
    options: [['auto', 'O do tipo de lote'], ['none', 'Nenhum'], ['wall', 'Muro'], ['low', 'Mureta'], ['rail', 'Mureta com grade'], ['picket', 'Cerca de ripas'], ['mesh', 'Alambrado'], ['hedge', 'Cerca viva']] },
  { id: 'fenceH', group: 'Lote e jardim', name: 'Altura do muro', desc: '', type: 'range', min: 0.3, max: 2, step: 0.05, def: 1, unit: '×' },
  { id: 'garden', group: 'Lote e jardim', name: 'Plantas', desc: 'Multiplica canteiros, arbustos, flores e vasos.', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'treeP', group: 'Lote e jardim', name: 'Árvores no recuo', desc: '', type: 'range', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'carP', group: 'Lote e jardim', name: 'Carros nas vagas', desc: 'Com a camada "Carros estacionados" ligada.', type: 'range', min: 0, max: 2, step: 0.1, def: 1, unit: '×' },
];

// Campos numéricos de um estilo que o painel deixa ajustar quando ele está selecionado (ficam em P.ov[estilo])
export const STYLE_FIELDS = [
  ['fh', 'Pé-direito (m)', 2.2, 6, 0.05], ['gh', 'Térreo (m)', 2.2, 8, 0.05], ['bay', 'Vão (m)', 1, 8, 0.1],
  ['win.0', 'Janela: largura', 0, 1, 0.02], ['win.1', 'Janela: base', 0, 0.9, 0.02], ['win.2', 'Janela: topo', 0.1, 1, 0.02],
  ['glass', 'Tom do vidro', 0, 0.95, 0.05], ['plinth', 'Soco (m)', 0, 2, 0.05], ['band', 'Friso (m)', 0, 0.6, 0.01], ['cornice', 'Cornija (m)', 0, 0.8, 0.01],
  ['parapet', 'Platibanda (m)', 0, 2, 0.05], ['pitch', 'Inclinação (°)', 5, 65, 1], ['eave', 'Beiral (m)', 0, 1.2, 0.05], ['unitW', 'Unidade geminada (m)', 0, 12, 0.1],
  ['bayWin', 'Bay window (chance)', 0, 1, 0.05], ['shop', 'Loja (chance)', 0, 1, 0.05], ['chimney', 'Chaminé (chance)', 0, 1, 0.05], ['tank', 'Caixa d\'água (chance)', 0, 1, 0.05],
  ['balc.p', 'Varanda (chance)', 0, 1, 0.05], ['balc.depth', 'Varanda: profundidade (m)', 0.3, 3, 0.05], ['balc.every', 'Varanda: a cada N vãos', 1, 4, 1], ['balc.wf', 'Varanda: largura', 0.3, 1, 0.05],
];

export function archiDefaults() { const o = { ov: {} }; for (const d of PARAMS) o[d.id] = d.def; return o; }
