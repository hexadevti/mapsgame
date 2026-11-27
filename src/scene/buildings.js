// Prédios próprios do modo carro, gerados a partir do OpenStreetMap + foto de satélite.
//
// - Forma: contorno OSM (com partes e pátios internos), altura por height/building:levels
//   ou estimada pelo tipo e área.
// - Telhado: cor tirada da foto de satélite; casas com telhado cerâmico (cor de barro na foto)
//   ganham telhado de 2 ou 4 águas; os demais são lajes com casa de máquinas e caixa d'água.
// - Fachada: texturas fotográficas (reboco, pastilha, tijolo, concreto, painéis) e janelas
//   desenhadas por shader em escala real (andar = 2,9–4 m), em vários estilos: janelas
//   simples com persianas, varandas, faixas de janela, pele de vidro, casas. No térreo:
//   lojas voltadas para a rua (mercado, roupas, farmácia, padaria/bar, banco, oficina...: tipo pelas
//   tags/POIs do OSM ou sorteado) com letreiro de texto, portarias envidraçadas; casas com grade,
//   venezianas, porta de madeira, portão de garagem e às vezes alpendre.
import * as THREE from 'three';
import { texture, textureMean } from './textures.js';
import { sampleRegion, pointInRing } from './satellite.js';
import { seeded } from './world.js';
import { SHOP_TYPES, SHOP_GLSL, signAtlas, shopTypeFromTags, shopTypeIndex, randomShopType, awningColor, packShopTypes } from './shopsigns.js';

const DEG = Math.PI / 180;

// ------------------------------------------------------------------ shader da fachada
const FACADE_GLSL = /* glsl */ `
#define SHOP_GARAGE ${shopTypeIndex('oficina').toFixed(1)}
float fHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// 1 dentro de [a,b] com borda suavizada pelo tamanho do pixel (antisserrilhado)
float fBox(float t, float a, float b, float w) { return clamp((t - a) / w + 0.5, 0.0, 1.0) * clamp((b - t) / w + 0.5, 0.0, 1.0); }
float fRect(vec2 p, vec4 r, vec2 w) { return fBox(p.x, r.x, r.z, w.x) * fBox(p.y, r.y, r.w, w.y); }
// tom saturado médio a partir de um número em [0,1) (produtos, roupas)
vec3 fHue(float h) { return 0.5 + 0.42 * cos(6.2832 * (h + vec3(0.0, 0.33, 0.67))); }

// tipo de loja do módulo si (16 por aresta, 4 por componente de vShop, 5 bits cada; ver packShopTypes)
int shopTypeAt(float si) {
  float i = mod(si, 16.0);
  float c = floor(i / 4.0), k = i - c * 4.0;
  float pk = c < 0.5 ? vShop.x : c < 1.5 ? vShop.y : c < 2.5 ? vShop.z : vShop.w;
  float d = k < 0.5 ? 1.0 : k < 1.5 ? 32.0 : k < 2.5 ? 1024.0 : 32768.0;
  float t = mod(floor((pk + 0.5) / d), 32.0);
  return int(clamp(t, 0.0, float(SHOP_N - 1)) + 0.5);
}

// máscara do texto (0..1) da palavra "word" do atlas, centrada no retângulo r (x0,y0,x1,y1) em metros
float signText(vec2 p, vec4 r, float word, vec2 gx, vec2 gy) {
  vec2 sz = r.zw - r.xy;
  float tW = min(sz.y * SIGN_ASPECT, sz.x);
  float tH = tW / SIGN_ASPECT;
  vec2 t = (p - (r.xy + r.zw) * 0.5) / vec2(tW, tH) + 0.5;
  if (t.x < 0.0 || t.x > 1.0 || t.y < 0.0 || t.y > 1.0) return 0.0;
  float col = mod(word, SIGN_COLS), row = floor(word / SIGN_COLS);
  vec2 cell = vec2(1.0 / SIGN_COLS, 1.0 / SIGN_ROWS);
  // canvas com flipY: linha 0 do atlas fica em cima (v perto de 1)
  vec2 uv = vec2((col + t.x) * cell.x, 1.0 - (row + 1.0 - t.y) * cell.y);
  vec2 k = cell / vec2(tW, tH);
  return textureGrad(uSignAtlas, uv, gx * k, gy * k).r;
}

// manequim de vitrine com o centro em x (pés em 0,3 m)
float fManeq(vec2 p, float x, vec2 w) {
  float head = 1.0 - smoothstep(0.1 - w.x, 0.1 + w.x, length((p - vec2(x, 1.8)) * vec2(1.0, 0.85)));
  float body = fRect(p, vec4(x - 0.2, 1.0, x + 0.2, 1.62), w) + fRect(p, vec4(x - 0.04, 1.6, x + 0.04, 1.72), w);
  float legs = fRect(p, vec4(x - 0.16, 0.36, x - 0.02, 1.0), w) + fRect(p, vec4(x + 0.02, 0.36, x + 0.16, 1.0), w);
  float base = fRect(p, vec4(x - 0.2, 0.3, x + 0.2, 0.36), w);
  return clamp(head + body + legs + base, 0.0, 1.0);
}

vec3 shutterColor(float r) {
  if (r < 0.25) return vec3(0.1, 0.27, 0.13);   // verde
  if (r < 0.45) return vec3(0.08, 0.18, 0.36);  // azul
  if (r < 0.7) return vec3(0.3, 0.16, 0.07);    // madeira
  if (r < 0.85) return vec3(0.8, 0.78, 0.73);   // branca
  return vec3(0.42, 0.09, 0.07);                // vermelho colonial
}

// janela com caixilho, peitoril e persiana; devolve cor e "quanto é vidro"
vec3 fWindow(vec3 col, vec3 trim, vec2 p, vec4 r, vec2 w, float rnd, float rnd2, inout float glass) {
  float frame = fRect(p, r + vec4(-0.07, -0.07, 0.07, 0.07), w);
  float sill = fRect(p, vec4(r.x - 0.1, r.y - 0.12, r.z + 0.1, r.y - 0.02), w);
  float pane = fRect(p, r, w);
  col = mix(col, trim, max(frame, sill));
  vec3 g = mix(vec3(0.10, 0.14, 0.18), vec3(0.22, 0.27, 0.32), rnd);
  // persiana/cortina descida até uma altura aleatória
  float blindTop = r.w, blindBot = mix(r.w, r.y, max(0.0, rnd2 - 0.35) * 1.4);
  float blind = fBox(p.y, blindBot, blindTop, w.y);
  vec3 bl = mix(vec3(0.62, 0.6, 0.55), vec3(0.75, 0.72, 0.66), fract(rnd * 7.3));
  // caixilho do meio
  float mull = fBox(p.x, (r.x + r.z) * 0.5 - 0.025, (r.x + r.z) * 0.5 + 0.025, w.x);
  vec3 pc = mix(g, bl, blind);
  pc = mix(pc, trim * 0.8, mull);
  // sombra do vão (janela recuada na parede): faixa escura no alto e num dos lados
  float reveal = max(fBox(p.y, r.w - 0.14, r.w + 0.01, w.y), fBox(p.x, r.x - 0.01, r.x + 0.09, w.x)) * pane;
  pc *= 1.0 - 0.45 * reveal;
  col = mix(col, pc, pane);
  glass = max(glass, pane * (1.0 - blind) * (1.0 - mull) * (1.0 - reveal));
  return col;
}

// janela de casa: venezianas coloridas (abertas dos lados ou fechadas) e/ou grade de ferro, pela semente da casa
vec3 fHouseWin(vec3 col, vec3 trim, vec2 p, vec4 r, vec2 w, float rnd, float rnd2, float seed, inout float glass) {
  float ww = r.z - r.x;
  bool shut = fract(seed * 3.71) < 0.4;
  vec3 sc = shutterColor(fract(seed * 11.3));
  float far = smoothstep(0.015, 0.045, max(w.x, w.y));
  vec3 slat = sc * mix(0.8 + 0.2 * smoothstep(0.3, 0.7, fract(p.y / 0.07)), 0.9, far);
  if (shut) {
    float sl = fRect(p, vec4(r.x - 0.07 - ww * 0.5, r.y, r.x - 0.07, r.w), w) + fRect(p, vec4(r.z + 0.07, r.y, r.z + 0.07 + ww * 0.5, r.w), w);
    col = mix(col, slat, clamp(sl, 0.0, 1.0));
  }
  float g0 = glass;
  col = fWindow(col, trim, p, r, w, rnd, rnd2, glass);
  float pane = fRect(p, r, w);
  if (shut && rnd2 > 0.82) {
    // veneziana fechada
    col = mix(col, slat, pane);
    glass = mix(glass, g0, pane);
  } else if (fract(seed * 7.13) < 0.5) {
    // grade: barras verticais a cada 13 cm e três travessas
    float bx = fBox(fract((p.x - r.x) / 0.13), 0.0, 0.16, w.x / 0.13);
    float mid = (r.y + r.w) * 0.5;
    float by = fBox(p.y, r.y + 0.04, r.y + 0.07, w.y) + fBox(p.y, r.w - 0.07, r.w - 0.04, w.y) + fBox(p.y, mid - 0.015, mid + 0.015, w.y);
    float bars = clamp(mix(bx, 0.16, far) + by, 0.0, 1.0) * pane;
    vec3 gc = fract(seed * 5.3) < 0.6 ? vec3(0.04) : vec3(0.8, 0.8, 0.78);
    col = mix(col, gc, bars);
    glass *= 1.0 - bars;
  }
  return col;
}

vec3 facade(vec3 wall, inout float glass) {
  // derivadas antes de qualquer desvio (textureGrad do letreiro)
  vec2 gx = dFdx(vM), gy = dFdy(vM);
  float style = floor(vFac.x + 0.5);
  float u = vM.x, v = vM.y;
  vec2 w = max(abs(gx) + abs(gy), vec2(1e-4)) * 1.3;
  float ao = mix(0.55, 1.0, smoothstep(-0.4, 2.5, v));     // sujeira/sombra junto ao chão
  if (style < 0.5) return wall * ao;
  float fh = vFac.y, bay = vFac.z, seed = vFac.w;
  float gfT = floor(vExt.x + 0.5), gfH = vExt.y, roofH = vExt.z;
  vec3 trim = mix(wall, vec3(0.8, 0.78, 0.74), 0.6);
  vec3 col = wall;

  // platibanda / cornija no topo
  if (v > roofH - 0.45) return mix(wall, trim, fBox(v, roofH - 0.45, roofH - 0.15, w.y)) * ao;

  bool gf = v < gfH;
  float fl = gf ? -1.0 : floor((v - gfH) / fh);
  float FH = gf ? gfH : fh;
  float fy = gf ? v : (v - gfH) - fl * fh;
  if (!gf && gfH + (fl + 1.0) * fh > roofH - 0.25) return wall * ao; // sobra de andar
  float ci = floor(u / bay), cu = u - ci * bay;
  float r1 = fHash(vec2(ci, fl) + seed * 97.13);
  float r2 = fHash(vec2(fl * 1.31, ci * 1.7) + seed * 41.7);
  vec2 p = vec2(cu, fy);
  // de longe o desenho vira cor média (sem serrilhado nem moiré)
  float lod = smoothstep(0.1, 0.3, max(w.x / bay, w.y / FH));
  float cover = 0.3;
  vec3 gAvg = vec3(0.14, 0.18, 0.22);
  vec4 over = vec4(0.0); // letreiro: desenhado por cima, fora da cor média de longe

  if (gf && gfT > 0.5) {
    if (gfT < 1.5) {
      // lojas: o tipo de cada módulo vem de vShop (OSM ou sorteio; tabela em shopsigns.js)
      float wide = vExt.w;                 // > 0: um comércio só na aresta toda (= comprimento)
      float sb = bay * max(1.0, floor(4.5 / bay + 0.5));
      float si = floor(u / sb), su = u - si * sb;
      float rk = wide > 0.5 ? 0.0 : si;
      float rs = fHash(vec2(rk, 7.0) + seed * 13.1);
      float rs2 = fHash(vec2(rk, 3.0) + seed * 5.7);
      int ti = shopTypeAt(si);
      float ty = float(ti), fam = SHOP_FAM[ti];
      vec2 q = vec2(su, fy);
      float pillar = 1.0 - fBox(su, 0.3, sb - 0.3, w.x);
      if (wide > 0.5) pillar = clamp(1.0 - fBox(u, 0.3, wide - 0.3, w.x) + fBox(su, 0.0, 0.1, w.x), 0.0, 1.0);
      float plinthH = 0.3, openTop = 2.9, gl = 0.0, door = 0.0;
      vec3 shop;
      float rh = fHash(vec2(floor(su * 3.0), floor(fy / 0.42)) + rs * 9.0);   // produto na prateleira
      float shelf = fBox(fract(fy / 0.42), 0.0, 0.1, w.y / 0.42) * (1.0 - smoothstep(0.03, 0.08, w.y));
      float far = smoothstep(0.02, 0.06, max(w.x, w.y));
      if (fam < 0.5) {
        // loja genérica: prateleiras (ou porta de enrolar fechada)
        if (rs < 0.18) {
          shop = vec3(0.32, 0.33, 0.34) * mix(0.85 + 0.15 * step(0.5, fract(fy * 7.0)), 0.92, far);
        } else {
          shop = mix(vec3(0.2, 0.17, 0.14), vec3(0.5, 0.44, 0.36), rs) * (0.65 + 0.5 * rh);
          shop = mix(shop, fHue(rh) * 0.5, 0.35 * step(0.55, rh));
          shop = mix(shop, vec3(0.08), shelf);
          gl = 0.75;
        }
      } else if (fam < 1.5) {
        // mercado: interior claro, gôndolas coloridas, cartazes de oferta, porta automática
        float gond = step(0.75, fy) * step(fy, 2.1);
        shop = mix(vec3(0.62, 0.62, 0.58), fHue(rh) * 0.75, 0.8 * gond);
        shop = mix(shop, vec3(0.3), shelf * gond);
        float dc = wide > 0.5 ? wide * 0.5 - si * sb : sb * 0.5;
        door = (wide > 0.5 || rs2 > 0.4) ? fRect(q, vec4(dc - 0.9, -1.0, dc + 0.9, 2.3), w) : 0.0;
        float leaves = fRect(q, vec4(dc - 0.85, -1.0, dc - 0.03, 2.25), w) + fRect(q, vec4(dc + 0.03, -1.0, dc + 0.85, 2.25), w);
        shop = mix(shop, vec3(0.15), clamp(door - leaves, 0.0, 1.0));
        float post = fRect(q, vec4(sb * 0.1, 1.4, sb * 0.1 + 0.6, 2.25), w) * step(rs2, 0.75) * (1.0 - door);
        shop = mix(shop, mix(vec3(0.95, 0.78, 0.08), vec3(0.8, 0.1, 0.05), step(1.95, fy)), post);
        gl = 0.7 * (1.0 - post);
      } else if (fam < 2.5) {
        // roupas/calçados: fundo claro ou escuro, arara com roupas, manequins
        bool light = rs2 < 0.55;
        shop = light ? vec3(0.78, 0.75, 0.7) : vec3(0.1, 0.1, 0.11);
        float rail = fBox(su, sb * 0.45, sb - 0.45, w.x);
        float cn = floor(su / 0.11);
        float hem = fBox(fy, 0.75 + 0.35 * fHash(vec2(cn, 9.0) + rs), 1.65, w.y);   // comprimentos diferentes
        vec3 cc = fHue(fHash(vec2(cn, si) + rs)) * (0.5 + 0.4 * fHash(vec2(cn, 3.1)));
        shop = mix(shop, mix(cc, vec3(0.45), far), rail * hem);
        shop = mix(shop, vec3(0.6), rail * fBox(fy, 1.65, 1.7, w.y));
        float man = fManeq(q, sb * 0.2, w);
        if (rs > 0.5) man = max(man, fManeq(q, sb * 0.2 + 0.6, w));
        vec3 body = fy > 1.62 ? vec3(0.9, 0.88, 0.85) : fy > 1.0 ? fHue(rs * 3.7) * 0.7 : (rs2 < 0.3 ? vec3(0.07, 0.1, 0.22) : vec3(0.14));
        shop = mix(shop, body, man);
        gl = 0.8;
      } else if (fam < 3.5) {
        // interior claro (farmácia, clínica, açougue): prateleiras brancas e balcão
        shop = vec3(0.85, 0.87, 0.88) * (0.88 + 0.12 * rh);
        shop = mix(shop, fHue(rh) * 0.8 + 0.2, 0.3 * step(0.9, fy) * step(fy, 2.2));
        shop = mix(shop, vec3(0.55), shelf);
        shop = mix(shop, vec3(0.72, 0.74, 0.76), fRect(q, vec4(sb * 0.5, -1.0, sb - 0.5, 1.05), w));
        gl = 0.65;
      } else if (fam < 4.5) {
        // comida: interior quente, balcão, cardápio, mesa com cadeiras, luminárias
        shop = mix(vec3(0.42, 0.27, 0.15), vec3(0.6, 0.45, 0.28), rs2) * (0.85 + 0.15 * rh);
        float menu = fRect(q, vec4(sb * 0.5, 1.9, sb - 0.5, 2.55), w);
        float lines = fBox(fract((fy - 1.9) / 0.12), 0.35, 0.7, w.y / 0.12) * step(0.3, fHash(vec2(floor(su / 0.3), floor(fy / 0.12)) + rs));
        shop = mix(shop, mix(vec3(0.06), vec3(0.85, 0.8, 0.6), mix(lines, 0.2, far)), menu);
        float counter = fRect(q, vec4(sb * 0.45, -1.0, sb - 0.4, 1.05), w);
        shop = mix(shop, mix(vec3(0.5, 0.5, 0.52), vec3(0.7), fBox(fy, 0.98, 1.05, w.y)), counter);
        float tx = sb * 0.22;
        float tbl = fRect(q, vec4(tx - 0.35, 0.72, tx + 0.35, 0.77), w) + fRect(q, vec4(tx - 0.03, 0.3, tx + 0.03, 0.72), w);
        float chr = fRect(q, vec4(tx - 0.65, 0.3, tx - 0.42, 0.47), w) + fRect(q, vec4(tx - 0.65, 0.47, tx - 0.6, 0.95), w)
                  + fRect(q, vec4(tx + 0.42, 0.3, tx + 0.65, 0.47), w) + fRect(q, vec4(tx + 0.6, 0.47, tx + 0.65, 0.95), w);
        shop = mix(shop, vec3(0.12, 0.08, 0.05), clamp(tbl + chr, 0.0, 1.0));
        float lamp = 1.0 - smoothstep(0.07, 0.07 + w.x * 1.5, length(vec2(fract(su / 1.2) * 1.2 - 0.6, fy - 2.62)));
        shop = mix(shop, vec3(1.3, 1.1, 0.7), lamp);
        if (rs2 > 0.65) {
          // boteco aberto: porta de enrolar recolhida, sem vitrine
          plinthH = 0.0; openTop = 3.0;
          shop = mix(shop, vec3(0.42, 0.43, 0.45), fBox(fy, 2.75, 3.0, w.y));
        } else gl = 0.7;
      } else if (fam < 5.5) {
        // banco: granito, vidro escuro e caixa eletrônico
        float gran = mix(0.8 + 0.4 * fHash(floor(vM * 22.0)), 1.0, far);
        vec3 granite = vec3(0.2, 0.19, 0.19) * gran;
        float gw = fRect(q, vec4(0.55, 0.9, sb - 0.55, 2.9), w);
        float atm = step(rs2, 0.45) * fRect(q, vec4(0.6, 0.3, 1.35, 2.0), w);
        shop = mix(granite, vec3(0.06, 0.08, 0.1) * (0.9 + 0.2 * rh), gw);
        shop = mix(shop, mix(vec3(0.55, 0.57, 0.6), vec3(0.05, 0.1, 0.25), fRect(q, vec4(0.75, 1.25, 1.2, 1.55), w)), atm);
        gl = 0.9 * gw * (1.0 - atm);
        plinthH = 0.0;
      } else {
        // porta de enrolar aberta (oficina, autopeças, materiais): interior escuro com pneus ou prateleiras
        plinthH = 0.0; openTop = 3.0;
        shop = vec3(0.16, 0.16, 0.17);
        if (abs(ty - SHOP_GARAGE) < 0.5) {
          vec2 tc = vec2(fract(su / 0.7) * 0.7 - 0.35, fract(fy / 0.62) * 0.62 - 0.31);
          float rr = length(tc);
          float zone = step(fy, 1.86) * step(0.5, su) * step(su, sb * 0.5);
          shop = mix(shop, vec3(0.025), fBox(rr, 0.1, 0.29, max(w.x, 0.01)) * zone);
          shop = mix(shop, vec3(0.4), fBox(rr, 0.0, 0.1, max(w.x, 0.01)) * zone);
        } else {
          shop = mix(shop, fHue(rh) * 0.45, step(0.4, rh) * step(fy, 2.3));
          shop = mix(shop, vec3(0.03), shelf);
        }
        float roll = rs2 < 0.3 ? 2.1 : 2.75;  // porta meio baixada em algumas
        shop = mix(shop, vec3(0.42, 0.43, 0.45) * mix(0.85 + 0.15 * step(0.5, fract(fy * 7.0)), 0.92, far), fBox(fy, roll, 3.0, w.y));
      }
      float plinth = plinthH > 0.0 ? fBox(fy, -9.0, plinthH, w.y) * (1.0 - door) : 0.0;
      float open = max(fBox(fy, plinthH, openTop, w.y), door) * (1.0 - pillar);
      col = mix(col, vec3(0.18, 0.18, 0.19), plinth);
      col = mix(col, shop, open);
      glass = max(glass, open * gl);
      cover = 0.6; gAvg = vec3(0.2, 0.17, 0.14);

      // letreiro com o nome (atlas de texto) e cores do tipo
      vec4 sr = wide > 0.5 ? vec4(0.3, 3.0, wide - 0.3, 3.9) : vec4(si * sb + 0.15, 3.0, (si + 1.0) * sb - 0.15, 3.7);
      vec2 sq = vec2(u, fy);
      float sgn = fRect(sq, sr, w);
      if (sgn > 0.0) {
        float nc = SHOP_CN[ti];
        int pc = int(SHOP_C0[ti] + min(floor(rs * nc), nc - 1.0) + 0.5);
        vec3 bg = SIGN_BG[pc], fg = SIGN_FG[pc];
        float word = SHOP_W0[ti] + min(floor(rs2 * SHOP_WN[ti]), SHOP_WN[ti] - 1.0);
        float sh = sr.w - sr.y;
        bool pharma = abs(ty - SHOP_PHARMA) < 0.5;
        vec4 tr = sr + vec4(0.1, 0.07, -0.1, -0.07);
        if (pharma) tr.z -= sh;
        vec3 sc = mix(bg, fg, signText(sq, tr, word, gx, gy));
        float border = clamp(sgn - fRect(sq, sr + vec4(0.04, 0.04, -0.04, -0.04), w), 0.0, 1.0);
        sc = mix(sc, bg * 0.6, border);
        if (pharma) {
          // cruz verde num quadrado branco na ponta do letreiro
          vec2 cc = vec2(sr.z - sh * 0.5, (sr.y + sr.w) * 0.5);
          float a = sh * 0.11, b = sh * 0.33;
          float crs = max(fRect(sq, vec4(cc.x - a, cc.y - b, cc.x + a, cc.y + b), w), fRect(sq, vec4(cc.x - b, cc.y - a, cc.x + b, cc.y + a), w));
          sc = mix(sc, vec3(0.9), fRect(sq, vec4(cc - sh * 0.42, cc + sh * 0.42), w));
          sc = mix(sc, vec3(0.02, 0.5, 0.12), crs);
        }
        over = vec4(sc, sgn);
      }
    } else if (gfT < 2.5) {
      // portaria/hall envidraçado sobre base de granito
      float plinth = fBox(fy, -9.0, 0.5, w.y);
      float gl = fBox(fy, 0.5, gfH - 0.6, w.y);
      float m = fBox(fract(u / 1.5) * 1.5, 0.0, 0.08, w.x);
      col = mix(col, vec3(0.08, 0.08, 0.09), plinth);
      col = mix(col, mix(vec3(0.12, 0.15, 0.17), vec3(0.05), m), gl);
      glass = max(glass, gl * (1.0 - m));
      cover = 0.7;
    } else if (gfT < 3.5) {
      // frente de casa: portão de garagem, porta de madeira ou janela
      float far = smoothstep(0.02, 0.06, max(w.x, w.y));
      if (r1 < 0.25) {
        // portão: basculante de lâminas, grade ou tábuas de madeira
        float gate = fRect(p, vec4(0.25, -1.0, bay - 0.25, 2.4), w);
        float gt = fract(seed * 2.9);
        vec3 gc;
        if (gt < 0.45) {
          vec3 base = fract(seed * 4.1) < 0.5 ? vec3(0.6, 0.6, 0.58) : vec3(0.28, 0.18, 0.1);
          gc = base * mix(0.8 + 0.2 * smoothstep(0.2, 0.8, fract(fy / 0.12)), 0.9, far);
        } else if (gt < 0.75) {
          float bars = fBox(fract(cu / 0.11), 0.0, 0.25, w.x / 0.11);
          gc = mix(vec3(0.05, 0.05, 0.06), vec3(0.16, 0.16, 0.17), mix(bars, 0.25, far));
          gc = mix(gc, vec3(0.16, 0.16, 0.17), fBox(fy, 1.1, 1.16, w.y));
        } else {
          float pl = fBox(fract(cu / 0.16), 0.0, 0.1, w.x / 0.16);
          gc = vec3(0.34, 0.2, 0.1) * (0.9 + 0.2 * fHash(vec2(floor(cu / 0.16), 1.0) + seed)) * (1.0 - 0.35 * mix(pl, 0.1, far));
        }
        col = mix(col, trim * 0.8, fRect(p, vec4(0.15, -1.0, bay - 0.15, 2.5), w));
        col = mix(col, gc, gate);
      } else if (r1 < 0.45) {
        // porta de madeira com almofadas e bandeira de vidro em cima
        float dc = bay * 0.5;
        col = mix(col, trim, fRect(p, vec4(dc - 0.55, -1.0, dc + 0.55, 2.6), w));
        vec3 wood = mix(vec3(0.3, 0.16, 0.07), vec3(0.45, 0.27, 0.12), fract(seed * 6.7));
        float pan = fRect(p, vec4(dc - 0.32, 1.15, dc + 0.32, 1.95), w) + fRect(p, vec4(dc - 0.32, 0.2, dc + 0.32, 0.95), w);
        wood *= 1.0 - 0.22 * pan * (1.0 - far);
        col = mix(col, wood, fRect(p, vec4(dc - 0.45, -1.0, dc + 0.45, 2.1), w));
        float tg = fRect(p, vec4(dc - 0.45, 2.17, dc + 0.45, 2.5), w);
        col = mix(col, vec3(0.12, 0.15, 0.18), tg);
        glass = max(glass, tg);
      } else {
        float ww = min(bay * 0.55, 1.5);
        col = fHouseWin(col, trim, p, vec4((bay - ww) * 0.5, 1.0, (bay + ww) * 0.5, 2.1), w, r1, r2, seed, glass);
      }
    } else {
      // base sem aberturas (muro/garagem)
      col = mix(col, col * 0.7, fBox(fy, -9.0, 0.6, w.y));
      cover = 0.0;
    }
  } else if (style < 1.5 || style > 4.5) {
    // janelas simples (prédios baixos e médios, casas)
    float ww = min(bay * 0.52, style > 4.5 ? 1.4 : 1.7);
    float top = min(FH - 0.45, 2.25);
    vec4 wr = vec4((bay - ww) * 0.5, 0.95, (bay + ww) * 0.5, top);
    if (r1 > 0.07) col = style > 4.5 ? fHouseWin(col, trim, p, wr, w, r1, r2, seed, glass) : fWindow(col, trim, p, wr, w, r1, r2, glass);
    cover = ww * (top - 0.95) / (bay * FH);
  } else if (style < 2.5) {
    // faixa contínua de janelas (escritórios anos 60–80)
    float band = fBox(fy, 1.0, FH - 0.35, w.y);
    float m = fBox(fract(u / (bay * 0.5)) * bay * 0.5, 0.0, 0.07, w.x);
    vec3 g = mix(vec3(0.1, 0.14, 0.17), vec3(0.2, 0.25, 0.28), r1);
    col = mix(col, mix(g, vec3(0.12), m), band);
    glass = max(glass, band * (1.0 - m));
    cover = (FH - 1.35) / FH;
  } else if (style < 3.5) {
    // pele de vidro: a cor da "parede" é a cor do vidro
    float m = fBox(cu, 0.0, 0.06, w.x) + fBox(cu, bay - 0.06, bay, w.x);
    float spandrel = fBox(fy, FH - 0.85, FH + 1.0, w.y);
    float transom = fBox(fy, FH - 0.9, FH - 0.82, w.y);
    vec3 g = wall * (0.85 + 0.3 * r1 * r1);
    g = mix(g, wall * 0.55, spandrel);
    col = mix(g, vec3(0.42, 0.44, 0.46), clamp(m + transom, 0.0, 1.0));
    glass = max(glass, (1.0 - clamp(m + transom, 0.0, 1.0)) * mix(1.0, 0.7, spandrel));
    cover = 1.0; gAvg = wall * 0.85;
  } else {
    // varandas: porta-janela, guarda-corpo de vidro e laje aparente
    float ww = bay * 0.72;
    float door = fRect(p, vec4((bay - ww) * 0.5, 0.12, (bay + ww) * 0.5, FH - 0.38), w);
    vec3 g = mix(vec3(0.09, 0.12, 0.15), vec3(0.2, 0.24, 0.28), r1);
    float curtain = fBox(fy, mix(FH - 0.38, 0.5, r2 * r2), FH - 0.38, w.y);
    g = mix(g, vec3(0.6, 0.58, 0.52), curtain * step(0.4, r2));
    col = mix(col, g, door);
    glass = max(glass, door * (1.0 - curtain * step(0.4, r2)));
    col *= 1.0 - 0.35 * smoothstep(FH - 1.2, FH - 0.2, fy);      // sombra da laje de cima
    float rail = fBox(fy, 0.12, 1.05, w.y) * fBox(cu, 0.1, bay - 0.1, w.x);
    col = mix(col, mix(col, vec3(0.45, 0.55, 0.58), 0.35), rail);
    col = mix(col, trim, fBox(fy, 0.98, 1.06, w.y) * fBox(cu, 0.1, bay - 0.1, w.x));
    col = mix(col, trim * 1.05, fBox(fy, -1.0, 0.12, w.y));      // borda da laje
    cover = 0.55;
  }
  col = mix(col, mix(wall, gAvg, cover), lod);
  glass = mix(glass, cover * 0.6, lod);
  // o letreiro fica de pé de longe (borda já suavizada pelo pixel; texto pelo mipmap)
  col = mix(col, over.rgb, over.a);
  glass *= 1.0 - over.a;
  return col * ao;
}
`;

function facadeMaterial(kind) {
  const { map, normalMap } = texture(kind);
  const m = new THREE.MeshStandardMaterial({
    map, normalMap, normalScale: new THREE.Vector2(0.6, 0.6),
    vertexColors: true, roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
  });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uSignAtlas = signAtlas();
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aFac;
attribute vec4 aExt;
attribute vec4 aShop;
varying vec4 vFac;
varying vec4 vExt;
flat varying vec4 vShop;
varying vec2 vM;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
vFac = aFac; vExt = aExt; vShop = aShop; vM = uv;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec4 vFac;
varying vec4 vExt;
flat varying vec4 vShop;
varying vec2 vM;
uniform sampler2D uSignAtlas;
${SHOP_GLSL}
${FACADE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float fGlass = 0.0;
diffuseColor.rgb = facade(diffuseColor.rgb, fGlass);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.05, fGlass);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
metalnessFactor = mix(metalnessFactor, 0.6, fGlass);`);
  };
  m.customProgramCacheKey = () => 'facade-v3';
  return m;
}

function roofMaterial(kind) {
  const { map, normalMap } = texture(kind);
  return new THREE.MeshStandardMaterial({
    map, normalMap, normalScale: new THREE.Vector2(0.8, 0.8),
    vertexColors: true, roughness: kind === 'clay' ? 0.75 : 0.95, metalness: 0, side: THREE.DoubleSide,
  });
}

// ------------------------------------------------------------------ geometria
class Geo {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.f = []; this.e = []; this.s = []; }
  vert(x, y, z, n, u, v, col, fac, ext, shop) {
    this.p.push(x, y, z); this.n.push(n[0], n[1], n[2]); this.uv.push(u, v);
    this.c.push(col.r, col.g, col.b); this.f.push(...fac); this.e.push(...ext); this.s.push(...shop);
  }
  /** Triângulo com a normal dada (pontos: [x,y,z,u,v]). */
  tri(a, b, c, n, col, fac = F0, ext = E0, shop = S0) {
    for (const q of [a, b, c]) this.vert(q[0], q[1], q[2], n, q[3], q[4], col, fac, ext, shop);
  }
  get empty() { return this.p.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aFac', new THREE.Float32BufferAttribute(this.f, 4));
    g.setAttribute('aExt', new THREE.Float32BufferAttribute(this.e, 4));
    g.setAttribute('aShop', new THREE.Float32BufferAttribute(this.s, 4));
    g.computeBoundingSphere();
    return g;
  }
}
const F0 = [0, 3, 3, 0];
const E0 = [0, 0, 999, 0];
const S0 = [0, 0, 0, 0];

// triângulo com normal calculada; vira a ordem se a normal não apontar para `want`
function triAuto(geo, a, b, c, col, want, fac, ext) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const l = Math.hypot(...n) || 1;
  n = n.map((k) => k / l);
  if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) {
    geo.tri(a, c, b, n.map((k) => -k), col, fac, ext);
  } else geo.tri(a, b, c, n, col, fac, ext);
}

/** Parede vertical de (x0,y0) a (x1,y1), normal para fora (anel anti-horário). */
function wallQuad(geo, x0, y0, x1, y1, z0, z1, zRef, col, fac, ext, shop = S0) {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
  if (len < 0.05) return;
  const n = [dy / len, -dx / len, 0];
  const a = [x0, y0, z0, 0, z0 - zRef], b = [x1, y1, z0, len, z0 - zRef];
  const c = [x1, y1, z1, len, z1 - zRef], d = [x0, y0, z1, 0, z1 - zRef];
  geo.tri(a, b, c, n, col, fac, ext, shop);
  geo.tri(a, c, d, n, col, fac, ext, shop);
}

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return a / 2; // > 0 = anti-horário
}

function cleanRing(r) {
  const out = [];
  for (const p of r) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.05) out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) < 0.05) out.pop();
  return out;
}

// junta pedaços de linha (membros de multipolígono) em anéis fechados
function joinRings(lines) {
  const same = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
  const pool = lines.map((l) => l.slice());
  const rings = [];
  while (pool.length) {
    let cur = pool.shift();
    for (let guard = 0; guard < 500 && !same(cur[0], cur.at(-1)); guard++) {
      const i = pool.findIndex((l) => same(cur.at(-1), l[0]) || same(cur.at(-1), l.at(-1)));
      if (i < 0) break;
      const l = pool.splice(i, 1)[0];
      cur = cur.concat(same(cur.at(-1), l[0]) ? l.slice(1) : l.slice(0, -1).reverse());
    }
    if (cur.length >= 4 && same(cur[0], cur.at(-1))) rings.push(cur);
  }
  return rings;
}

// menor retângulo envolvente (testando a direção de cada aresta)
function obb(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length];
    if (Math.hypot(x1 - x0, y1 - y0) < 0.5) continue;
    const ang = Math.atan2(y1 - y0, x1 - x0), c = Math.cos(ang), s = Math.sin(ang);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, y] of ring) {
      const a = x * c + y * s, b = -x * s + y * c;
      a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best.area) {
      const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
      best = { area, ang, cx: ca * c - cb * s, cy: ca * s + cb * c, hx: (a1 - a0) / 2, hy: (b1 - b0) / 2 };
    }
  }
  return best;
}

// ------------------------------------------------------------------ dados OSM
const num = (v) => {
  if (v == null) return null;
  const m = String(v).replace(',', '.').match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
};

function osmColor(v) {
  if (!v) return null;
  const s = v.trim().toLowerCase().replace(/[\s_-]/g, '');
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(s)) return new THREE.Color(s);
  if (s in THREE.Color.NAMES) return new THREE.Color(THREE.Color.NAMES[s]);
  return null;
}

const SMALL = new Set(['garage', 'garages', 'shed', 'carport', 'kiosk', 'hut', 'cabin', 'toilets', 'service', 'container', 'guardhouse']);
const HOUSE = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'farm', 'villa']);
const OFFICE = new Set(['office', 'commercial', 'bank', 'government', 'hotel']);
const RESID = new Set(['apartments', 'residential', 'dormitory']);
const SHOPS = new Set(['retail', 'supermarket', 'shop', 'kiosk', 'mall']);
const INDUSTRIAL = new Set(['industrial', 'warehouse', 'factory', 'manufacture', 'hangar', 'storage_tank', 'parking']);
const MAIN_ROADS = new Set(['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'trunk', 'trunk_link']);

// paletas (sRGB) por tipo de prédio
const PAL = {
  tower: ['#efece4', '#e8e0d0', '#d9cbb3', '#cdb9a0', '#e3c7b4', '#c9a88f', '#d4d4cf', '#b8b4ab', '#e6dcc0', '#c2b6a8', '#a7a39b', '#d8ccbd'],
  house: ['#f2eee4', '#efe3c2', '#e9d2a0', '#f1c9a5', '#dfa98a', '#cfe0e3', '#b9d0b8', '#e8c86f', '#f4f1ea', '#d9b9c9', '#c9b08f', '#e7ded0'],
  office: ['#cfd1d2', '#b9bcbd', '#a9a39a', '#d7d2c8', '#8f9294', '#c3b8a5'],
  glass: ['#5f8aa6', '#4f7f86', '#7a8d9a', '#6b6a5f', '#3f5468', '#8aa4b4', '#5c7365', '#9aa0a6'],
  brick: ['#ffffff', '#f2e6e0', '#e8d8d0'],
  industrial: ['#c9c6bd', '#b7b6b0', '#d8d3c6', '#a8aaa8'],
};
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length) % arr.length];

// ------------------------------------------------------------------ montagem
export function buildBuildings(data, world) {
  const t0 = performance.now();
  const { toLocal } = world;
  const loc = (g) => g.map((p) => toLocal(p.lon, p.lat));

  // 1) contornos
  const items = [];
  let pushedCount = 0;
  for (const el of data.elements ?? []) {
    const tags = el.tags ?? {};
    const part = !!tags['building:part'] && !tags.building;
    if (!tags.building && !part) continue;
    if (tags.building === 'no' || tags['building:part'] === 'no') continue;
    if (tags.location === 'underground' || tags.layer < 0) continue;
    let outers = [], holes = [];
    if (el.type === 'way' && el.geometry) {
      outers = [loc(el.geometry)];
    } else if (el.type === 'relation') {
      const lines = (role) => (el.members ?? []).filter((m) => m.type === 'way' && m.geometry && (m.role || 'outer') === role).map((m) => loc(m.geometry));
      outers = joinRings(lines('outer'));
      holes = joinRings(lines('inner'));
    }
    // prédio no térreo não pode avançar sobre calçada/pista (marquises e passagens elevadas podem)
    const elevated = tags.building === 'roof' || parseFloat(tags.min_height) > 2.5 || parseFloat(tags['building:min_level']) > 0;
    for (let o of outers) {
      o = cleanRing(o);
      if (o.length < 3) continue;
      if (ringArea(o) < 0) o.reverse();
      if (world.ground && !elevated) {
        const pushed = world.ground.pushRing(o);
        if (pushed && pushed !== o) {
          const c = cleanRing(pushed);
          if (c.length >= 3 && Math.abs(ringArea(c)) > 0.6 * ringArea(o)) { o = c; if (ringArea(o) < 0) o.reverse(); pushedCount++; }
        }
      }
      const area = ringArea(o);
      if (area < 6 || area > 300000) continue;
      const hs = holes.map(cleanRing).filter((h) => h.length >= 3 && pointInRing(h[0][0], h[0][1], o))
        .map((h) => (ringArea(h) > 0 ? h.reverse() : h));
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cx = 0, cy = 0;
      for (const [x, y] of o) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); cx += x; cy += y; }
      items.push({ id: el.id, type: el.type, tags, part, outer: o, holes: hs, area, bbox: [x0, y0, x1, y1], cx: cx / o.length, cy: cy / o.length });
    }
  }

  // 2) prédios que têm "partes" mapeadas: desenha só as partes
  const G = 32, grid = new Map();
  const cellsOf = (b) => {
    const out = [];
    for (let i = Math.floor(b[0] / G); i <= Math.floor(b[2] / G); i++) for (let j = Math.floor(b[1] / G); j <= Math.floor(b[3] / G); j++) out.push(`${i},${j}`);
    return out;
  };
  const outlines = items.filter((b) => !b.part);
  for (const b of outlines) for (const k of cellsOf(b.bbox)) (grid.get(k) ?? grid.set(k, []).get(k)).push(b);
  for (const p of items) {
    if (!p.part) continue;
    for (const b of grid.get(`${Math.floor(p.cx / G)},${Math.floor(p.cy / G)}`) ?? []) {
      if (b.hasParts || p.cx < b.bbox[0] || p.cx > b.bbox[2] || p.cy < b.bbox[1] || p.cy > b.bbox[3]) continue;
      if (pointInRing(p.cx, p.cy, b.outer)) b.hasParts = true;
    }
  }

  // 2b) comércios do OSM (nós/áreas com shop/amenity, sem building) → prédio que os contém ou o mais perto (até 5 m)
  const pgrid = new Map();
  for (const b of items) if (!b.hasParts) for (const k of cellsOf(b.bbox)) (pgrid.get(k) ?? pgrid.set(k, []).get(k)).push(b);
  let poiCount = 0;
  for (const el of world.osm?.elements ?? []) {
    const tags = el.tags;
    if (!tags || tags.building || tags['building:part']) continue;
    const st = shopTypeFromTags(tags);
    if (st == null) continue;
    let x, y;
    if (el.type === 'node') [x, y] = toLocal(el.lon, el.lat);
    else if (el.geometry?.length) {
      const ps = loc(el.geometry);
      x = ps.reduce((a, p) => a + p[0], 0) / ps.length; y = ps.reduce((a, p) => a + p[1], 0) / ps.length;
    } else continue;
    let best = null, bd = 5;
    for (const k of cellsOf([x - 5, y - 5, x + 5, y + 5])) {
      for (const b of pgrid.get(k) ?? []) {
        if (x < b.bbox[0] - 5 || x > b.bbox[2] + 5 || y < b.bbox[1] - 5 || y > b.bbox[3] + 5) continue;
        const d = pointInRing(x, y, b.outer) ? -1 / b.area : ringDist(x, y, b.outer); // dentro: o menor prédio
        if (d < bd) { bd = d; best = b; }
      }
    }
    if (best && !(best.pois ??= []).some((p) => p.x === x && p.y === y)) { best.pois.push({ x, y, type: st }); poiCount++; }
  }

  // 2c) cobertura de posto de gasolina mapeada como prédio comum (ex.: import da prefeitura, que mede
  // a cobertura como um bloco baixo de ~6 m): sai da lista e vira a cobertura aberta de fuel.js
  world.fuelCanopies = [];
  for (const el of world.osm?.elements ?? []) {
    if (el.tags?.amenity !== 'fuel') continue;
    let x, y, ring = null;
    if (el.type === 'node') [x, y] = toLocal(el.lon, el.lat);
    else if (el.geometry?.length > 3) {
      ring = loc(el.geometry);
      x = ring.reduce((a, p) => a + p[0], 0) / ring.length; y = ring.reduce((a, p) => a + p[1], 0) / ring.length;
    } else continue;
    let best = null, bd = Infinity;
    for (const k of cellsOf([x - 25, y - 25, x + 25, y + 25])) {
      for (const b of pgrid.get(k) ?? []) {
        if (b.part || b.fuelCanopy || b.tags.name || b.tags.shop || b.tags.amenity && b.tags.amenity !== 'fuel') continue;
        const ty = b.tags.building, h = num(b.tags.height), lv = num(b.tags['building:levels']);
        const roofish = ty === 'roof' || ty === 'canopy' || b.tags.amenity === 'fuel';
        if (!roofish && (!['yes', 'retail', 'commercial', 'service'].includes(ty) || h == null || h < 3.5 || h > 8 || lv > 1)) continue;
        if (b.area < 40 || b.area > 1500) continue;
        const inside = ring ? pointInRing(b.cx, b.cy, ring) : pointInRing(x, y, b.outer);
        const d = inside ? -b.area : ringDist(x, y, b.outer);
        if (!ring && !inside && d > 12) continue;
        if (ring && !inside) continue;
        const score = d - (roofish ? 1e4 : 0);
        if (score < bd) { bd = score; best = b; }
      }
    }
    if (!best) continue;
    best.fuelCanopy = true;
    const h = num(best.tags.height) ?? 5.5;
    world.fuelCanopies.push({ station: el.id, ring: best.outer, cx: best.cx, cy: best.cy, h: Math.max(4.5, Math.min(7.5, h)) });
  }

  // 3) ruas de carro por perto (para saber que lado do prédio é a frente)
  const RG = 24, roads = new Map();
  for (const s of world.surface.segs) {
    if (s.way.kind !== 'drive' || s.way.struct === 'tunnel') continue;
    const x0 = Math.min(s.ax, s.bx), x1 = Math.max(s.ax, s.bx), y0 = Math.min(s.ay, s.by), y1 = Math.max(s.ay, s.by);
    for (let i = Math.floor(x0 / RG); i <= Math.floor(x1 / RG); i++) for (let j = Math.floor(y0 / RG); j <= Math.floor(y1 / RG); j++) {
      const k = `${i},${j}`;
      (roads.get(k) ?? roads.set(k, []).get(k)).push(s);
    }
  }
  // rua mais próxima na frente da aresta (até ~14 m da calçada)
  const streetAt = (mx, my, nx, ny) => {
    let best = null;
    const gi = Math.floor(mx / RG), gj = Math.floor(my / RG);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const s of roads.get(`${gi + a},${gj + b}`) ?? []) {
        const dx = s.bx - s.ax, dy = s.by - s.ay, l2 = dx * dx + dy * dy || 1;
        const f = Math.max(0, Math.min(1, ((mx - s.ax) * dx + (my - s.ay) * dy) / l2));
        const px = s.ax + dx * f - mx, py = s.ay + dy * f - my;
        if (px * nx + py * ny < 0.5) continue;
        const d = Math.hypot(px, py) - s.way.hw;
        if (d < 14 && (!best || d < best.d)) best = { d, cls: s.way.cls };
      }
    }
    return best;
  };

  const kinds = ['plaster', 'tiles', 'brick', 'concrete', 'panel'];
  const walls = Object.fromEntries(kinds.map((k) => [k, new Geo()]));
  const roofFlat = new Geo(), roofClay = new Geo();
  const mean = Object.fromEntries([...kinds, 'roof', 'clay'].map((k) => [k, textureMean(k)]));
  const tint = (kind, hex) => {
    const c = typeof hex === 'string' ? new THREE.Color(hex) : hex.clone();
    const m = mean[kind];
    return new THREE.Color(Math.min(3, c.r / m.r), Math.min(3, c.g / m.g), Math.min(3, c.b / m.b));
  };

  const detail = new Geo(), glassGeo = new Geo();
  const budget = { balcony: 9000, awning: 4000, ac: 9000, porch: 1500 };
  const colliders = new Map(); // grade → prédios sólidos (colisão do carro e árvores)
  let count = 0, pitched = 0, satRoofs = 0;

  for (const b of items) {
    if (b.hasParts || b.fuelCanopy) continue;
    const t = b.tags;
    const type = t.building && t.building !== 'yes' ? t.building : (t['building:part'] !== 'yes' && t['building:part']) || 'yes';
    const rnd = seeded(b.id * 7 + Math.round(b.cx * 13) + Math.round(b.cy * 7));
    rnd(); rnd();

    // ---- alturas
    const lv = num(t['building:levels']);
    const roofLv = num(t['roof:levels']) ?? 0;
    let h = num(t.height) ?? num(t['building:height']);
    if (h == null && lv != null) h = lv * 3 + roofLv * 2.6 + 0.6;
    let estimated = false;
    if (h == null) {
      estimated = true;
      if (SMALL.has(type)) h = 3;
      else if (HOUSE.has(type)) h = 6.2;
      else if (type === 'roof') h = 5;
      else if (type === 'church' || type === 'cathedral') h = 14;
      else if (INDUSTRIAL.has(type)) h = 9;
      else if (RESID.has(type)) h = 15;
      else if (SHOPS.has(type) || OFFICE.has(type)) h = 9;
      else h = b.area < 90 ? 5.5 : b.area < 250 ? 7 : b.area < 1200 ? 9.5 : 11;
      h *= 0.9 + rnd() * 0.25;
    }
    h = Math.max(2.5, Math.min(h, 600));
    let minH = num(t.min_height) ?? (num(t['building:min_level']) != null ? num(t['building:min_level']) * 3 : 0);
    if (type === 'roof') minH = Math.max(minH, h - 0.8);
    if (minH >= h - 0.3) minH = Math.max(0, h - 1);

    // ---- terreno
    let gMin = Infinity, gMax = -Infinity;
    for (const [x, y] of b.outer) {
      const z = world.terrainAt(x, y);
      if (z == null) continue;
      gMin = Math.min(gMin, z); gMax = Math.max(gMax, z);
    }
    if (!Number.isFinite(gMin)) continue;
    const zRef = gMin + GROUND_LIFT, zTop = zRef + h, zBot = minH > 0 ? zRef + minH : gMin - 1.5;

    // ---- caráter do prédio
    const tagType = shopTypeFromTags(t); // comércio marcado no próprio prédio
    const pois = b.pois ?? [];
    const isHouse = HOUSE.has(type) ||
      (estimated && h < 8.5 && b.area < 260 && !OFFICE.has(type) && !SHOPS.has(type) && tagType == null && !pois.length);
    const isIndustrial = INDUSTRIAL.has(type) || SMALL.has(type) || type === 'roof';
    let mainRoad = false;
    const edges = [];
    const allRings = [b.outer, ...b.holes];
    for (const ring of allRings) {
      for (let i = 0; i < ring.length; i++) {
        const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length];
        const len = Math.hypot(x1 - x0, y1 - y0);
        const e = { x0, y0, x1, y1, len, street: null, outer: ring === b.outer };
        if (ring === b.outer && len > 3) {
          e.street = streetAt((x0 + x1) / 2, (y0 + y1) / 2, (y1 - y0) / len, -(x1 - x0) / len);
          if (e.street && MAIN_ROADS.has(e.street.cls)) mainRoad = true;
        }
        edges.push(e);
      }
    }
    const office = !isHouse && !isIndustrial && (OFFICE.has(type) || (h > 45 && !RESID.has(type) && (mainRoad ? rnd() < 0.75 : rnd() < 0.3)));
    // _lot (world.js): casa que pode ter muro na frente; não vira loja por sorteio
    const shops = !isHouse && !isIndustrial && h < 50 && (SHOPS.has(type) || t.shop || (t.amenity && !t.amenity.startsWith('place')) || pois.length ||
      (mainRoad && rnd() < (h < 20 ? 0.85 : 0.45)) || (!mainRoad && !t._lot && h < 15 && rnd() < 0.25));

    let style, kind, color, fh, bay, gfH, gfStreet, gfOther;
    const mat = t['building:material'];
    if (isIndustrial) {
      style = 0; kind = rnd() < 0.5 ? 'concrete' : 'plaster'; color = pick(rnd, PAL.industrial); fh = 4; bay = 4;
    } else if (isHouse) {
      style = 5; kind = rnd() < 0.18 ? 'brick' : 'plaster'; color = kind === 'brick' ? pick(rnd, PAL.brick) : pick(rnd, PAL.house);
      fh = 3; bay = 3.6 + rnd() * 0.8;
    } else if (office) {
      const r = rnd();
      if (r < 0.45) { style = 3; kind = 'panel'; color = pick(rnd, PAL.glass); bay = 1.5; }
      else if (r < 0.85) { style = 2; kind = rnd() < 0.5 ? 'concrete' : 'panel'; color = pick(rnd, PAL.office); bay = 3.2; }
      else { style = 1; kind = 'concrete'; color = pick(rnd, PAL.office); bay = 2.6; }
      fh = 3.7 + rnd() * 0.3;
    } else if (h >= 15) {
      style = rnd() < 0.55 ? 4 : 1;
      const r = rnd();
      kind = r < 0.45 ? 'tiles' : r < 0.9 ? 'plaster' : 'concrete';
      color = pick(rnd, PAL.tower); fh = 2.9; bay = style === 4 ? 3.4 + rnd() * 0.6 : 3 + rnd() * 0.5;
    } else {
      style = 1; kind = rnd() < 0.15 ? 'brick' : rnd() < 0.2 ? 'tiles' : 'plaster';
      color = kind === 'brick' ? pick(rnd, PAL.brick) : pick(rnd, rnd() < 0.5 ? PAL.house : PAL.tower);
      fh = 3; bay = 3 + rnd() * 0.6;
    }
    if (mat === 'brick') { kind = 'brick'; color = pick(rnd, PAL.brick); }
    else if (mat === 'glass' || mat === 'mirror') { style = 3; kind = 'panel'; color = pick(rnd, PAL.glass); bay = 1.5; }
    else if (mat === 'concrete') kind = 'concrete';
    else if (mat === 'plaster') kind = 'plaster';
    const tagged = osmColor(t['building:colour']);
    if (tagged) color = tagged;
    if (lv > 0 && !estimated && style !== 0) fh = Math.max(2.6, Math.min(4.6, (h - roofLv * 2.6) / (lv + roofLv * 0)));
    if (isHouse) { gfH = fh; gfStreet = 3; gfOther = 0; }
    else if (shops) { gfH = Math.max(fh, 4.2); gfStreet = 1; gfOther = 4; }
    else if (office || (h >= 15 && style !== 0)) { gfH = Math.max(fh, office ? 5 : 3.6); gfStreet = 2; gfOther = 4; }
    else { gfH = 0; gfStreet = 0; gfOther = 0; }
    const wallCol = tint(kind, color instanceof THREE.Color ? color : new THREE.Color(color));
    if (style === 3) {
      // vidro: a cor vai direto (sem a textura dominar)
      const c = color instanceof THREE.Color ? color : new THREE.Color(color);
      wallCol.copy(c).multiplyScalar(1 / Math.max(0.2, (mean.panel.r + mean.panel.g + mean.panel.b) / 3));
    }
    const seedF = rnd();

    // ---- comércio: tipo de cada módulo de loja (tags do prédio, POIs ou sorteio) e letreiro corrido
    for (const e of edges) e.gf = e.street ? gfStreet : gfOther;
    if (gfStreet === 1) {
      let se = edges.filter((e) => e.gf === 1 && e.len > 3);
      if (!se.length && pois.length) {
        // POI num prédio sem frente para rua de carro: a aresta mais perto dele vira vitrine
        const cand = edges.filter((e) => e.outer && e.len > 3);
        if (cand.length) {
          const d = (e) => segProj(pois[0].x, pois[0].y, e).d;
          const e = cand.reduce((a, c) => (d(c) < d(a) ? c : a));
          e.gf = 1; se = [e];
        }
      }
      se.forEach((e, ei) => {
        const eb = e.len / Math.max(1, Math.round(e.len / bay));
        e.sb = eb * Math.max(1, Math.floor(4.5 / eb + 0.5));
        const M = Math.max(1, Math.min(16, Math.ceil(e.len / e.sb - 0.01)));
        e.types = Array.from({ length: M }, (_, si) => (tagType != null ? tagType : randomShopType(hash01(b.id * 13 + ei, si * 7 + 1))));
      });
      for (const p of pois) {
        let best = null;
        for (const e of se) { const q = segProj(p.x, p.y, e); if (!best || q.d < best.d) best = { ...q, e }; }
        if (best) best.e.types[Math.max(0, Math.min(best.e.types.length - 1, Math.floor(best.u / best.e.sb)))] = p.type;
      }
      // supermercado/banco ocupando o prédio: um letreiro só, na aresta toda
      const only = tagType ?? (pois.length === 1 && b.area < 2500 ? pois[0].type : null);
      if (only != null && (WIDE_SHOPS.has(only) || (only === MARKET && b.area > 500))) {
        for (const e of se) if (e.len >= 6 && e.len <= 60) { e.types.fill(only); e.wide = e.len; }
      }
    }

    // ---- telhado: cor pela foto
    const sat = sampleRegion(world, b.outer);
    let roofCol = new THREE.Color('#9a9790');
    let clayLike = false;
    if (sat) {
      satRoofs++;
      const [r, g, bb] = sat;
      clayLike = r > bb * 1.25 && r > g * 1.06 && r - bb > 22;
      roofCol = new THREE.Color().setRGB(Math.min(1, r * 1.15 / 255), Math.min(1, g * 1.15 / 255), Math.min(1, bb * 1.15 / 255), THREE.SRGBColorSpace);
      if (h > 35) roofCol.lerp(new THREE.Color('#9a9790'), 0.5); // foto "tomba" prédios altos
      // telhas/mantas brancas estouram na foto: limita o brilho e a saturação
      const lum = 0.2126 * roofCol.r + 0.7152 * roofCol.g + 0.0722 * roofCol.b;
      if (lum > 0.42) roofCol.multiplyScalar(0.42 / lum);
      const grey = (roofCol.r + roofCol.g + roofCol.b) / 3;
      roofCol.lerp(new THREE.Color(grey, grey, grey), 0.25);
    }
    const tShape = t['roof:shape'];
    const box = obb(b.outer);
    const rect = box ? b.area / (4 * box.hx * box.hy) : 0;
    let roofShape = 'flat';
    if (box && !b.holes.length && b.outer.length <= 14 && minH < 1 && rect > 0.8 && Math.min(box.hx, box.hy) < 12) {
      if (['gabled', 'hipped', 'pyramidal', 'half-hipped'].includes(tShape)) roofShape = tShape === 'gabled' ? 'gabled' : 'hipped';
      else if (!tShape && clayLike && h < 13 && b.area < 700) roofShape = rnd() < 0.6 ? 'hipped' : 'gabled';
    }
    const flat = roofShape === 'flat';
    const parapet = flat && !isIndustrial && h > 5 ? 0.9 : 0.15;

    // ---- paredes
    const ext = (gf, wide = 0) => [gf, gfH, h, wide];
    for (const e of edges) {
      const n = Math.max(1, Math.round(e.len / bay));
      const eb = e.len / n;
      const st = e.len < 1.6 ? 0 : style;
      wallQuad(walls[kind], e.x0, e.y0, e.x1, e.y1, zBot, zTop + (flat ? parapet : 0), zRef, wallCol, [st, fh, eb, seedF],
        ext(e.gf, e.wide ?? 0), e.types ? packShopTypes(e.types) : S0);
    }

    // ---- detalhes 3D
    if (flat && parapet > 0.5) parapetDetail(walls[kind], detail, allRings, zTop, zTop + parapet, zRef, wallCol);
    let porch = false;
    for (const e of edges) {
      if (e.len < 3) continue;
      const n = Math.max(1, Math.round(e.len / bay)), eb = e.len / n;
      const ux = (e.x1 - e.x0) / e.len, uy = (e.y1 - e.y0) / e.len, nx = uy, ny = -ux; // nx,ny: para fora
      const at = (u, o) => [e.x0 + ux * u + nx * o, e.y0 + uy * u + ny * o];
      const floors = [];
      for (let fl = 0; fl < 200; fl++) {
        const z0 = gfH + fl * fh;
        if (z0 + fh > h - 0.25) break;
        floors.push(z0);
      }
      // varandas: laje em balanço e guarda-corpo de vidro em cada andar (fachadas para a rua)
      if (style === 4 && e.street && e.len > 5 && budget.balcony > floors.length) {
        const dep = 1.1 + seedF * 0.4;
        const slab = wallCol.clone().lerp(new THREE.Color(0.85, 0.84, 0.8), 0.55);
        for (const z0 of floors) {
          if (z0 < 2.5) continue;
          const zb = zRef + z0;
          prism(detail, [at(0.15, 0), at(e.len - 0.15, 0), at(e.len - 0.15, dep), at(0.15, dep)], zb - 0.12, zb + 0.05, slab);
          glassPanel(glassGeo, at(0.2, dep - 0.04), at(e.len - 0.2, dep - 0.04), zb + 0.05, zb + 1.1);
          glassPanel(glassGeo, at(0.2, 0), at(0.2, dep - 0.04), zb + 0.05, zb + 1.1);
          glassPanel(glassGeo, at(e.len - 0.2, dep - 0.04), at(e.len - 0.2, 0), zb + 0.05, zb + 1.1);
          // corrimão
          prism(detail, [at(0.2, dep - 0.08), at(e.len - 0.2, dep - 0.08), at(e.len - 0.2, dep), at(0.2, dep)], zb + 1.08, zb + 1.14, slab);
          budget.balcony--;
        }
      }
      // toldos sobre as lojas (mesmo módulo de loja do shader; cor conforme o tipo, alguns tipos não têm)
      if (e.gf === 1 && e.types && !e.wide && e.len > 3.5 && budget.awning > 0) {
        const sb = e.sb;
        for (let si = 0; (si + 1) * sb <= e.len + 0.01; si++) {
          const ty = e.types[si % e.types.length];
          const r = hash01(b.id, si);
          if (r > (SHOP_TYPES[ty].fam === 4 ? 0.8 : 0.45)) continue;
          const hex = awningColor(ty, hash01(si, b.id));
          if (!hex) continue;
          const c = new THREE.Color(hex);
          const u0 = si * sb + 0.3, u1 = (si + 1) * sb - 0.3, out = 0.9 + r * 0.6;
          const zt = zRef + 3.0, zd = zt - 0.55;
          const A = [...at(u0, 0), zt], B = [...at(u1, 0), zt], C = [...at(u1, out), zd], D = [...at(u0, out), zd];
          const P = (q) => [q[0], q[1], q[2], 0, 0];
          triAuto(detail, P(A), P(B), P(C), c, [nx, ny, 1]); triAuto(detail, P(A), P(C), P(D), c, [nx, ny, 1]);
          // sanefa (aba vertical na frente) e laterais
          const C2 = [C[0], C[1], zd - 0.25], D2 = [D[0], D[1], zd - 0.25];
          triAuto(detail, P(D), P(C), P(C2), c, [nx, ny, 0]); triAuto(detail, P(D), P(C2), P(D2), c, [nx, ny, 0]);
          triAuto(detail, P(A), P(D), P(D2), c, [-ux, -uy, 0]);
          triAuto(detail, P(B), P(C), P(C2), c, [ux, uy, 0]);
          budget.awning--;
        }
      }
      // alpendre: laje fina sobre dois pilares na frente de algumas casas (só se couber no lote)
      const fr = world.ground?.frontage;
      if (isHouse && e.street && !porch && fr && e.len > 6 && h > 3.4 && budget.porch > 0 && hash01(b.id, 77) < 0.3) {
        const W = Math.min(4, e.len * 0.45), dep = 1.5;
        const u0 = 0.3 + (e.len - W - 0.6) * hash01(b.id, 78), u1 = u0 + W;
        if ([at(u0, dep), at(u1, dep), at((u0 + u1) / 2, dep)].every(([x, y]) => fr(x, y) > 0.2)) {
          const base = color instanceof THREE.Color ? color.clone() : new THREE.Color(color);
          const zs = zRef + Math.min(2.7, h - 0.6);
          prism(detail, [at(u0, 0), at(u1, 0), at(u1, dep), at(u0, dep)], zs - 0.12, zs, base.clone().lerp(WHITE, 0.6));
          for (const uc of [u0 + 0.08, u1 - 0.26]) {
            prism(detail, [at(uc, dep - 0.26), at(uc + 0.18, dep - 0.26), at(uc + 0.18, dep - 0.08), at(uc, dep - 0.08)], zRef - 0.3, zs - 0.12, base);
          }
          porch = true; budget.porch--;
        }
      }
      // ar-condicionado sob algumas janelas (prédios com janelas simples)
      if ((style === 1 || (style === 4 && !e.street)) && !isHouse && budget.ac > 0) {
        const acCol = new THREE.Color('#d9d9d4');
        for (let fi = 0; fi < floors.length && budget.ac > 0; fi++) {
          if (floors[fi] < 2.5) continue;
          for (let ci = 0; ci < n; ci++) {
            if (hash01(b.id * 31 + ci, fi * 17 + 3) > 0.09) continue;
            const uc = (ci + 0.5) * eb + (hash01(ci, fi) - 0.5) * eb * 0.3;
            const zb = zRef + floors[fi] + 0.2;
            prism(detail, [at(uc - 0.4, 0), at(uc + 0.4, 0), at(uc + 0.4, 0.42), at(uc - 0.4, 0.42)], zb, zb + 0.5, acCol);
            prism(detail, [at(uc - 0.3, 0), at(uc + 0.3, 0), at(uc + 0.3, 0.45), at(uc - 0.3, 0.45)], zb - 0.06, zb, DARK);
            if (--budget.ac <= 0) break;
          }
        }
      }
    }

    // ---- telhado
    const up = [0, 0, 1];
    const satTint = (k, c) => {
      const m = mean[k];
      if (k === 'clay') {
        const l = (c.r + c.g + c.b) / (m.r + m.g + m.b);
        return new THREE.Color(1, 1, 1).multiplyScalar(Math.max(0.6, Math.min(1.4, l)));
      }
      return new THREE.Color(Math.min(3, c.r / m.r), Math.min(3, c.g / m.g), Math.min(3, c.b / m.b));
    };
    if (flat) {
      const contour = b.outer.map(([x, y]) => new THREE.Vector2(x, y));
      const holes = b.holes.map((r) => r.map(([x, y]) => new THREE.Vector2(x, y)));
      const all = [...b.outer, ...b.holes.flat()];
      const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
      const rc = satTint('roof', roofCol);
      for (const [i, j, k] of faces) {
        const P = (q) => [all[q][0], all[q][1], zTop, all[q][0], all[q][1]];
        triAuto(roofFlat, P(i), P(j), P(k), rc, up);
        if (minH > 0) {
          const Q = (q) => [all[q][0], all[q][1], zBot, all[q][0], all[q][1]];
          triAuto(roofFlat, Q(i), Q(j), Q(k), rc, [0, 0, -1]);
        }
      }
      // casa de máquinas + caixa d'água (prédios), caixa d'água azul (casas de laje)
      const cIn = pointInRing(b.cx, b.cy, b.outer);
      if (cIn && box && h >= 14 && b.area > 150 && !isIndustrial) {
        const s = Math.max(3, Math.min(9, Math.sqrt(b.area) * 0.22));
        const mc = wallCol.clone().multiplyScalar(0.92);
        roofBox(walls[kind], roofFlat, b.cx, b.cy, box.ang, s * 0.55, s * 0.4, zTop, zTop + 3.2, mc, rc, zTop);
        roofBox(walls[kind], roofFlat, b.cx + Math.cos(box.ang) * s * 0.1, b.cy + Math.sin(box.ang) * s * 0.1, box.ang, s * 0.42, s * 0.32, zTop + 3.2, zTop + 5.2, mc, rc, zTop);
        if (office) {
          for (let k = 0; k < 4; k++) {
            const ax = b.cx + (rnd() - 0.5) * box.hx * 1.2, ay = b.cy + (rnd() - 0.5) * box.hy * 1.2;
            if (!pointInRing(ax, ay, b.outer)) continue;
            roofBox(walls.concrete, roofFlat, ax, ay, box.ang, 0.7, 0.5, zTop, zTop + 0.9, tint('concrete', '#c8c8c4'), satTint('roof', new THREE.Color('#bcbcb8')), zTop);
          }
        }
      } else if (cIn && isHouse && rnd() < 0.6) {
        const blue = new THREE.Color('#2d6fb0');
        roofBox(walls.plaster, roofFlat, b.cx + (rnd() - 0.5) * 2, b.cy + (rnd() - 0.5) * 2, box?.ang ?? 0, 0.65, 0.65, zTop, zTop + 1.1,
          tint('plaster', blue), satTint('roof', blue), zTop);
      }
    } else {
      pitched++;
      buildPitched(roofClay, walls[kind], box, roofShape, zTop, satTint('clay', roofCol), wallCol, zRef);
    }

    // ---- colisão
    if (minH < 2.5 && type !== 'roof') {
      const solid = { ring: b.outer, bbox: b.bbox, zLow: zRef - 3, zHigh: zTop };
      for (const k of cellsOf(b.bbox)) (colliders.get(k) ?? colliders.set(k, []).get(k)).push(solid);
    }
    count++;
  }

  // ---- malhas
  const group = new THREE.Group();
  group.name = 'buildings';
  const materials = [];
  const add = (geo, mat) => {
    if (geo.empty) { mat.dispose(); return; }
    const mesh = new THREE.Mesh(geo.geometry(), mat);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    materials.push(mat);
  };
  for (const k of kinds) add(walls[k], facadeMaterial(k));
  add(roofFlat, roofMaterial('roof'));
  add(detail, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide }));
  if (!glassGeo.empty) {
    const gm = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.32,
      depthWrite: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(glassGeo.geometry(), gm);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    group.add(mesh);
    materials.push(gm);
  }
  add(roofClay, roofMaterial('clay'));

  // ---- consultas
  const near = (x, y) => colliders.get(`${Math.floor(x / G)},${Math.floor(y / G)}`) ?? [];
  const distToRing = (x, y, r) => {
    let d = Infinity;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [ax, ay] = r[j], [bx, by] = r[i];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const f = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      d = Math.min(d, Math.hypot(x - ax - dx * f, y - ay - dy * f));
    }
    return d;
  };
  /** O ponto (com folga r) está dentro de algum prédio? z opcional (túneis passam por baixo). */
  const hit = (x, y, r = 0, z = null) => {
    for (const s of near(x, y)) {
      if (x < s.bbox[0] - r || x > s.bbox[2] + r || y < s.bbox[1] - r || y > s.bbox[3] + r) continue;
      if (z != null && (z < s.zLow || z > s.zHigh)) continue;
      if (pointInRing(x, y, s.ring) || (r > 0 && distToRing(x, y, s.ring) < r)) return true;
    }
    return false;
  };
  return {
    group,
    hit,
    count,
    stats: { buildings: count, pitched, satRoofs, pushed: pushedCount, shopPois: poiCount, ms: Math.round(performance.now() - t0) },
    dispose() {
      group.traverse((o) => o.geometry?.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}

const GROUND_LIFT = 0.35; // chão das quadras (streets.js) fica 0,35 m acima do terreno
const DARK = new THREE.Color('#3a3c3f');
const GLASS = new THREE.Color('#9fc4cc');
const WHITE = new THREE.Color(1, 1, 1);
const WIDE_SHOPS = new Set([shopTypeIndex('supermercado'), shopTypeIndex('banco')]);
const MARKET = shopTypeIndex('mercado');

// distância de (x,y) ao anel
function ringDist(x, y, r) {
  let d = Infinity;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) d = Math.min(d, segProj(x, y, { x0: r[j][0], y0: r[j][1], x1: r[i][0], y1: r[i][1] }).d);
  return d;
}
// projeção de (x,y) na aresta e: u = posição ao longo dela (m), d = distância
function segProj(x, y, e) {
  const dx = e.x1 - e.x0, dy = e.y1 - e.y0, l2 = dx * dx + dy * dy || 1;
  const f = Math.max(0, Math.min(1, ((x - e.x0) * dx + (y - e.y0) * dy) / l2));
  return { u: f * Math.sqrt(l2), d: Math.hypot(x - e.x0 - dx * f, y - e.y0 - dy * f) };
}
const hash01 = (a, b) => {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

// prisma vertical sobre um quadrilátero (qualquer sentido: as normais se ajustam)
function prism(geo, P, z0, z1, col) {
  const ccw = ringArea(P) > 0;
  for (let k = 0; k < 4; k++) {
    const [x0, y0] = P[k], [x1, y1] = P[(k + 1) % 4];
    if (ccw) wallQuad(geo, x0, y0, x1, y1, z0, z1, z0, col, F0, E0);
    else wallQuad(geo, x1, y1, x0, y0, z0, z1, z0, col, F0, E0);
  }
  const T = (i, z) => [P[i][0], P[i][1], z, 0, 0];
  triAuto(geo, T(0, z1), T(1, z1), T(2, z1), col, [0, 0, 1]); triAuto(geo, T(0, z1), T(2, z1), T(3, z1), col, [0, 0, 1]);
  triAuto(geo, T(0, z0), T(1, z0), T(2, z0), col, [0, 0, -1]); triAuto(geo, T(0, z0), T(2, z0), T(3, z0), col, [0, 0, -1]);
}

function glassPanel(geo, a, b, z0, z1) {
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) return;
  wallQuad(geo, a[0], a[1], b[0], b[1], z0, z1, z0, GLASS, F0, E0);
}

// platibanda: face de dentro (recuada) e capa de concreto por cima
function parapetDetail(wallGeo, geo, rings, z0, z1, zRef, wallCol) {
  const inset = 0.22;
  const inner = wallCol.clone().multiplyScalar(0.8);
  const cap = wallCol.clone().lerp(new THREE.Color(0.8, 0.79, 0.76), 0.5);
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % n];
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len < 0.3) continue;
      const lx = (-(y1 - y0) / len) * inset, ly = ((x1 - x0) / len) * inset; // para dentro
      // face de dentro: normal voltada para o telhado (ordem invertida)
      wallQuad(wallGeo, x1 + lx, y1 + ly, x0 + lx, y0 + ly, z0, z1, zRef, inner, F0, E0);
      const P = (x, y) => [x, y, z1 + 0.02, 0, 0];
      triAuto(geo, P(x0, y0), P(x1, y1), P(x1 + lx, y1 + ly), cap, [0, 0, 1]);
      triAuto(geo, P(x0, y0), P(x1 + lx, y1 + ly), P(x0 + lx, y0 + ly), cap, [0, 0, 1]);
    }
  }
}

// caixa sobre a laje (casa de máquinas, caixa d'água, ar-condicionado)
function roofBox(wallGeo, roofGeo, cx, cy, ang, hx, hy, z0, z1, wallCol, topCol, zRef) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const P = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([u, v]) => [cx + u * c - v * s, cy + u * s + v * c]);
  for (let k = 0; k < 4; k++) {
    const [x0, y0] = P[k], [x1, y1] = P[(k + 1) % 4];
    wallQuad(wallGeo, x0, y0, x1, y1, z0, z1, zRef, wallCol, F0, E0);
  }
  const T = (i) => [P[i][0], P[i][1], z1, P[i][0], P[i][1]];
  triAuto(roofGeo, T(0), T(1), T(2), topCol, [0, 0, 1]);
  triAuto(roofGeo, T(0), T(2), T(3), topCol, [0, 0, 1]);
}

// telhado de 2 águas (gabled) ou 4 águas (hipped) sobre o retângulo envolvente
function buildPitched(roofGeo, wallGeo, box, shape, zTop, roofCol, wallCol, zRef) {
  let { cx, cy, ang, hx, hy } = box;
  if (hy > hx) { [hx, hy] = [hy, hx]; ang += Math.PI / 2; } // cumeeira no lado comprido
  const c = Math.cos(ang), s = Math.sin(ang);
  const W = (lx, ly, z, u, v) => [cx + lx * c - ly * s, cy + lx * s + ly * c, z, u, v];
  const ov = 0.45, slope = Math.tan(27 * DEG);
  const L = hx + ov, Wd = hy + ov;
  const zE = zTop - ov * slope, zR = zTop + hy * slope;
  const cosA = Math.cos(27 * DEG);
  const rx = shape === 'hipped' ? Math.max(0, L - Wd) : L;
  // águas principais (sul/norte do retângulo local)
  for (const sd of [-1, 1]) {
    const A = W(-L, sd * Wd, zE, -L, Wd / cosA), B = W(L, sd * Wd, zE, L, Wd / cosA);
    const C = W(rx, 0, zR, rx, 0), D = W(-rx, 0, zR, -rx, 0);
    const want = [-s * sd, c * sd, 1];
    triAuto(roofGeo, A, B, C, roofCol, want);
    if (rx > 0.01) triAuto(roofGeo, A, C, D, roofCol, want);
  }
  if (shape === 'hipped') {
    for (const sd of [-1, 1]) {
      const A = W(sd * L, -Wd, zE, -Wd, Wd / cosA), B = W(sd * L, Wd, zE, Wd, Wd / cosA), C = W(sd * rx, 0, zR, 0, 0);
      triAuto(roofGeo, A, B, C, roofCol, [c * sd, s * sd, 1]);
    }
  } else {
    // oitões (triângulos de parede nas pontas)
    for (const sd of [-1, 1]) {
      const A = W(sd * hx, -hy, zTop, -hy, zTop - zRef), B = W(sd * hx, hy, zTop, hy, zTop - zRef), C = W(sd * hx, 0, zR, 0, zR - zRef);
      triAuto(wallGeo, A, B, C, wallCol, [c * sd, s * sd, 0], F0, E0);
    }
  }
}
