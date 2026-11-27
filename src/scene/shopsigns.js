// Comércio do térreo: tipos de loja, letreiros com texto (atlas desenhado em canvas) e a tabela
// que o shader de fachada (buildings.js) usa para desenhar cada tipo.
//
// Famílias (como o interior/vitrine é desenhado no shader):
//   0 loja genérica (prateleiras)   1 mercado (produtos coloridos, porta automática)
//   2 roupas/calçados (manequins, araras)   3 interior claro (farmácia, clínica, açougue)
//   4 comida (interior quente, cardápio, mesas)   5 banco (granito, vidro, caixa eletrônico)
//   6 porta de enrolar aberta (oficina, autopeças, materiais)
// Nomes genéricos (nunca marcas reais).
import * as THREE from 'three';

// cores do letreiro: [fundo, letra]
const C = {
  red: ['#b3261e', '#ffffff'], redY: ['#c62828', '#ffd54a'], yellow: ['#f2c230', '#7a1d12'], green: ['#1f7a3d', '#ffffff'],
  greenY: ['#2e7d32', '#fff176'], blue: ['#1d4f91', '#ffffff'], navy: ['#14284b', '#f2d27a'], black: ['#1b1b1d', '#ffffff'],
  blackG: ['#1b1b1d', '#d9b45a'], white: ['#f4f2ee', '#1b1b1d'], whiteR: ['#f4f2ee', '#c62828'], whiteG: ['#f4f2ee', '#1f7a3d'],
  whiteB: ['#f4f2ee', '#1d4f91'], beige: ['#e6dac4', '#4a3426'], wine: ['#6d1b2c', '#f4e7d0'], brown: ['#5a3a22', '#f6e3b8'],
  orange: ['#e0701c', '#ffffff'], pink: ['#d94f8a', '#ffffff'], purple: ['#5b2a86', '#ffffff'], teal: ['#16766f', '#ffffff'],
  grey: ['#4b4f54', '#ffffff'], cream: ['#f3e5c0', '#8a2a1a'],
};
const AW = {
  red: '#b8312f', blue: '#2b5f8a', green: '#2f7d4f', yellow: '#d9a21b', wine: '#6b2f3b', beige: '#c8c2b4',
  navy: '#1f3b5a', terra: '#a4472a', teal: '#3d7f7a', stripe: '#c9453a', orange: '#d0681f', grey: '#5a5f63',
};

// fam: família; words: letreiros possíveis; colors: pares de cor; awn: toldos (vazio = sem toldo); w: peso no sorteio
export const SHOP_TYPES = [
  { key: 'loja', fam: 0, w: 0.16, words: ['LOJA', 'PRESENTES', 'VARIEDADES', 'UTILIDADES', 'BAZAR'], colors: [C.red, C.blue, C.green, C.yellow, C.white, C.purple], awn: [AW.red, AW.blue, AW.green, AW.yellow, AW.navy, AW.teal] },
  { key: 'eletronicos', fam: 0, w: 0.05, words: ['CELULARES', 'INFORMÁTICA', 'ELETRÔNICOS'], colors: [C.black, C.blue, C.orange], awn: [] },
  { key: 'mercado', fam: 1, w: 0.1, words: ['MERCADO', 'MERCADINHO', 'HORTIFRUTI', 'EMPÓRIO'], colors: [C.redY, C.green, C.yellow, C.greenY], awn: [AW.red, AW.green, AW.yellow] },
  { key: 'supermercado', fam: 1, w: 0.015, words: ['SUPERMERCADO', 'ATACADO'], colors: [C.redY, C.blue, C.green, C.orange], awn: [] },
  { key: 'conveniencia', fam: 1, w: 0.0, words: ['CONVENIÊNCIA'], colors: [C.red, C.blue, C.green], awn: [] },
  { key: 'bebidas', fam: 1, w: 0.02, words: ['BEBIDAS', 'ADEGA'], colors: [C.wine, C.black, C.blue], awn: [AW.wine] },
  { key: 'moda', fam: 2, w: 0.1, words: ['MODA', 'BOUTIQUE', 'CONFECÇÕES', 'MODA FEMININA', 'MODA MASCULINA', 'JEANS'], colors: [C.black, C.white, C.beige, C.blackG, C.pink, C.wine], awn: [AW.beige, AW.navy] },
  { key: 'calcados', fam: 2, w: 0.03, words: ['CALÇADOS', 'SAPATARIA'], colors: [C.black, C.brown, C.white], awn: [] },
  { key: 'farmacia', fam: 3, w: 0.05, words: ['FARMÁCIA', 'DROGARIA'], colors: [C.green, C.whiteG, C.red, C.whiteR], awn: [] },
  { key: 'clinica', fam: 3, w: 0.015, words: ['CLÍNICA', 'ODONTO', 'LABORATÓRIO'], colors: [C.whiteB, C.teal, C.blue], awn: [] },
  { key: 'acougue', fam: 3, w: 0.02, words: ['AÇOUGUE', 'CASA DE CARNES'], colors: [C.red, C.whiteR], awn: [AW.red] },
  { key: 'padaria', fam: 4, w: 0.05, words: ['PADARIA', 'CONFEITARIA', 'PANIFICADORA'], colors: [C.brown, C.cream, C.yellow, C.wine], awn: [AW.terra, AW.yellow, AW.wine, AW.stripe] },
  { key: 'lanchonete', fam: 4, w: 0.08, words: ['LANCHONETE', 'LANCHES', 'PASTELARIA', 'SALGADOS'], colors: [C.redY, C.yellow, C.orange, C.red], awn: [AW.red, AW.yellow, AW.orange, AW.stripe] },
  { key: 'cafe', fam: 4, w: 0.02, words: ['CAFÉ', 'CAFETERIA'], colors: [C.brown, C.black, C.cream], awn: [AW.terra, AW.beige, AW.navy] },
  { key: 'restaurante', fam: 4, w: 0.04, words: ['RESTAURANTE', 'SELF-SERVICE', 'CHURRASCARIA'], colors: [C.wine, C.brown, C.green, C.navy], awn: [AW.wine, AW.green, AW.terra] },
  { key: 'pizzaria', fam: 4, w: 0.02, words: ['PIZZARIA'], colors: [C.red, C.green, C.cream], awn: [AW.red, AW.green] },
  { key: 'bar', fam: 4, w: 0.05, words: ['BAR', 'BOTECO', 'CHOPERIA', 'BAR E LANCHES'], colors: [C.yellow, C.red, C.black, C.blue], awn: [AW.yellow, AW.red, AW.stripe] },
  { key: 'sorveteria', fam: 4, w: 0.02, words: ['SORVETERIA', 'AÇAÍ'], colors: [C.pink, C.purple, C.teal], awn: [AW.teal, AW.stripe] },
  { key: 'banco', fam: 5, w: 0.015, words: ['BANCO', 'AGÊNCIA'], colors: [C.navy, C.blue, C.red, C.green], awn: [] },
  { key: 'oficina', fam: 6, w: 0.04, words: ['AUTO PEÇAS', 'OFICINA', 'BORRACHARIA', 'MECÂNICA'], colors: [C.yellow, C.blue, C.red, C.grey], awn: [] },
  { key: 'materiais', fam: 6, w: 0.03, words: ['MATERIAIS', 'FERRAGENS', 'TINTAS', 'CONSTRUÇÃO'], colors: [C.orange, C.blue, C.yellow, C.green], awn: [] },
  { key: 'otica', fam: 0, w: 0.02, words: ['ÓTICA'], colors: [C.black, C.whiteB, C.blue], awn: [] },
  { key: 'pet', fam: 0, w: 0.02, words: ['PET SHOP', 'AGROPECUÁRIA'], colors: [C.teal, C.orange, C.green], awn: [AW.teal, AW.green] },
  { key: 'papelaria', fam: 0, w: 0.02, words: ['PAPELARIA', 'LIVRARIA', 'XEROX'], colors: [C.blue, C.yellow, C.red], awn: [AW.blue] },
  { key: 'salao', fam: 0, w: 0.04, words: ['SALÃO', 'BARBEARIA', 'ESTÉTICA'], colors: [C.pink, C.black, C.purple, C.white], awn: [AW.navy, AW.wine] },
];

const TYPE_INDEX = Object.fromEntries(SHOP_TYPES.map((t, i) => [t.key, i]));
export const shopTypeIndex = (key) => TYPE_INDEX[key] ?? 0;

// tags do OSM → tipo
const BY_SHOP = {
  supermarket: 'supermercado', wholesale: 'supermercado', convenience: 'mercado', grocery: 'mercado', greengrocer: 'mercado',
  general: 'mercado', deli: 'mercado', farm: 'mercado', health_food: 'mercado', frozen_food: 'mercado',
  alcohol: 'bebidas', beverages: 'bebidas', wine: 'bebidas',
  clothes: 'moda', fashion: 'moda', boutique: 'moda', fabric: 'moda', tailor: 'moda', bag: 'moda', fashion_accessories: 'moda',
  shoes: 'calcados', chemist: 'farmacia', pharmacy: 'farmacia', medical_supply: 'farmacia', cosmetics: 'farmacia',
  bakery: 'padaria', pastry: 'padaria', confectionery: 'padaria', butcher: 'acougue', seafood: 'acougue',
  optician: 'otica', pet: 'pet', agrarian: 'pet', stationery: 'papelaria', books: 'papelaria', copyshop: 'papelaria',
  hardware: 'materiais', doityourself: 'materiais', building_materials: 'materiais', paint: 'materiais', trade: 'materiais',
  car_parts: 'oficina', car_repair: 'oficina', tyres: 'oficina', motorcycle: 'oficina', car: 'oficina',
  hairdresser: 'salao', beauty: 'salao', ice_cream: 'sorveteria',
  mobile_phone: 'eletronicos', electronics: 'eletronicos', computer: 'eletronicos', appliance: 'eletronicos',
};
const BY_AMENITY = {
  restaurant: 'restaurante', cafe: 'cafe', fast_food: 'lanchonete', bar: 'bar', pub: 'bar', pharmacy: 'farmacia',
  bank: 'banco', ice_cream: 'sorveteria', clinic: 'clinica', dentist: 'clinica', fuel: 'conveniencia',
};

/** Tipo de loja (índice) a partir das tags do OSM; null se não for comércio conhecido. */
export function shopTypeFromTags(t) {
  if (!t) return null;
  if (t.amenity === 'restaurant' && /pizza/.test(t.cuisine ?? '')) return TYPE_INDEX.pizzaria;
  if (t.amenity && BY_AMENITY[t.amenity]) return TYPE_INDEX[BY_AMENITY[t.amenity]];
  if (t.shop) return TYPE_INDEX[BY_SHOP[t.shop] ?? 'loja'];
  return null;
}

const CUM = (() => {
  let s = 0;
  const out = SHOP_TYPES.map((t) => (s += t.w));
  return out.map((v) => v / s);
})();
/** Sorteio ponderado de um tipo de loja (r em [0, 1)). */
export function randomShopType(r) {
  for (let i = 0; i < CUM.length; i++) if (r < CUM[i]) return i;
  return 0;
}

/** Cor do toldo para o tipo (null = esse tipo não usa toldo). */
export function awningColor(type, r) {
  const a = SHOP_TYPES[type]?.awn;
  if (!a?.length) return null;
  return a[Math.floor(r * a.length) % a.length];
}

// ------------------------------------------------------------------ atlas dos letreiros
// Texto branco sobre preto (só a máscara): as cores de fundo/letra vêm do shader. 4 x 24 células de 512 x 96.
const WORDS = [];
const firstWord = SHOP_TYPES.map((t) => { const i = WORDS.length; WORDS.push(...t.words); return i; });
export const SIGN_COLS = 4, SIGN_ROWS = 24, CELL_W = 512, CELL_H = 96;
if (WORDS.length > SIGN_COLS * SIGN_ROWS) throw new Error('atlas de letreiros: palavras demais');

let atlas = null;
function drawAtlas() {
  const c = document.createElement('canvas');
  c.width = SIGN_COLS * CELL_W; c.height = SIGN_ROWS * CELL_H;
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  WORDS.forEach((word, i) => {
    const col = i % SIGN_COLS, row = Math.floor(i / SIGN_COLS);
    const cx = col * CELL_W + CELL_W / 2, cy = row * CELL_H + CELL_H / 2;
    const font = i % 3 === 1 ? 'Georgia, "Times New Roman", serif' : i % 3 === 2 ? '"Arial Black", Arial, sans-serif' : 'Arial, Helvetica, sans-serif';
    g.font = `bold 66px ${font}`;
    const wTxt = g.measureText(word).width;
    const k = Math.min(1, (CELL_W - 40) / wTxt); // palavra comprida: estreita a letra
    g.save();
    g.translate(cx, cy + 3);
    g.scale(k, 1);
    g.fillText(word, 0, 0);
    g.restore();
  });
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Uniform compartilhado por todos os materiais de fachada. */
export const SIGN_UNIFORM = { value: null };
export function signAtlas() {
  if (!atlas) atlas = drawAtlas();
  SIGN_UNIFORM.value = atlas;
  return SIGN_UNIFORM;
}

// ------------------------------------------------------------------ tabelas para o GLSL
const lin = (hex) => { const c = new THREE.Color(hex); return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`; };
const f1 = (v) => `${Number(v).toFixed(1)}`;
function glslTables() {
  const N = SHOP_TYPES.length;
  const pairs = [], c0 = [];
  for (const t of SHOP_TYPES) { c0.push(pairs.length); pairs.push(...t.colors); }
  const P = pairs.length;
  return /* glsl */ `
#define SHOP_N ${N}
#define SIGN_COLS ${f1(SIGN_COLS)}
#define SIGN_ROWS ${f1(SIGN_ROWS)}
#define SIGN_ASPECT ${(CELL_W / CELL_H).toFixed(4)}
#define SHOP_PHARMA ${f1(TYPE_INDEX.farmacia)}
#define SHOP_SUPER ${f1(TYPE_INDEX.supermercado)}
const float SHOP_FAM[${N}] = float[${N}](${SHOP_TYPES.map((t) => f1(t.fam)).join(', ')});
const float SHOP_W0[${N}] = float[${N}](${firstWord.map(f1).join(', ')});
const float SHOP_WN[${N}] = float[${N}](${SHOP_TYPES.map((t) => f1(t.words.length)).join(', ')});
const float SHOP_C0[${N}] = float[${N}](${c0.map(f1).join(', ')});
const float SHOP_CN[${N}] = float[${N}](${SHOP_TYPES.map((t) => f1(t.colors.length)).join(', ')});
const vec3 SIGN_BG[${P}] = vec3[${P}](${pairs.map((p) => lin(p[0])).join(', ')});
const vec3 SIGN_FG[${P}] = vec3[${P}](${pairs.map((p) => lin(p[1])).join(', ')});
`;
}
export const SHOP_GLSL = glslTables();

// Tipos por módulo de loja numa aresta: 16 módulos, 4 por float (5 bits cada; 32^4 < 2^24, exato em float).
export function packShopTypes(types) {
  const out = [0, 0, 0, 0];
  for (let i = 0; i < 16; i++) {
    const t = types.length ? types[i % types.length] : 0;
    out[i >> 2] += (t & 31) * 32 ** (i & 3);
  }
  return out;
}
