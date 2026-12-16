// Vida (grupo de camadas "Vida"): trânsito e sinalização sobre a rede de vias do motor.
//
// Tudo sai de UMA rede: os eixos das vias de cada bloco próximo, que o worker do mundo manda junto com as malhas
// quando a opção `life` está ligada (engine/roads.js → packNet). A simulação inteira — grafo da rede (net.js),
// veículos, trens, tempos dos semáforos e a geometria da sinalização — roda num Web Worker (sim.js, sim-worker.js):
// a cada quadro a página manda a câmera, recebe as matrizes prontas e só as copia para as malhas instanciadas.
// O que é dividido entre os dois lados (parâmetros, tabelas, país, medidas dos veículos) está em common.js.
//
// Para tirar do projeto: apagar esta pasta e as linhas marcadas com "life" em app.js, engine/world.js,
// engine/worker.js e engine/roads.js. Desligadas, as camadas não custam nada.
//
// Os números que dá para mexer com a simulação rodando estão em TP (tabela TP_DEFS em common.js); quem mostra e
// muda é o painel de trânsito (life/traffic-panel.js).

import * as THREE from 'three';
import { fetchRoute } from './trip.js';
import { tag } from '../debug/inspect.js';
import { MAXV, MAXC, TP_DEFS, tpDefaults, regionOf, VTYPES, RAILT, RAIL_KEYS, LAMP, GB as GB0 } from './common.js';

const TP_STORE = 'mapsgame.traffic.v1';
const TP = tpDefaults();
try {
  const sv = JSON.parse(globalThis.localStorage?.getItem(TP_STORE) || '{}');
  for (const d of TP_DEFS) if (typeof sv[d.id] === typeof d.def) TP[d.id] = d.type === 'bool' ? sv[d.id] : Math.min(d.max, Math.max(d.min, sv[d.id]));
} catch { /* sem armazenamento */ }

// ------------------------------------------------------------------------------------------------ malhas
// vetores crus (de GB, aqui ou do worker) → geometria do three
function toGeo(a) {
  const g = new THREE.BufferGeometry(); if (!a) return g;
  g.setAttribute('position', new THREE.BufferAttribute(a.p, 3)); g.setAttribute('normal', new THREE.BufferAttribute(a.n, 3)); g.setAttribute('color', new THREE.BufferAttribute(a.c, 3));
  if (a.u) g.setAttribute('uv', new THREE.BufferAttribute(a.u, 2));
  return g;
}
class GB extends GB0 { build() { return toGeo(this.arrays()); } }

const WHITE = [1, 1, 1], TRIM = [0.3, 0.3, 0.31], GLASS = [0.05, 0.065, 0.085], TIRE = [0.02, 0.02, 0.022], DARK = [0.035, 0.035, 0.04];
const LAMP_F = [0.92, 0.9, 0.78], LAMP_R = [0.55, 0.03, 0.02], CARGO = [0.72, 0.72, 0.7];

// faróis, lanternas e o facho no asfalto (malha aditiva, só à noite)
// `part`: 1 = só a frente (faróis e facho), 2 = só as lanternas de trás — as duas peças da carreta
function glowGeo(L, W, one = false, part = 0) {
  const g = new GB(), z = L / 2 + 0.03, y = 0.68;
  const HL = [3.2, 2.9, 2.2], TL = [1.6, 0.06, 0.03], P0 = [0.6, 0.55, 0.4], P1 = [0, 0, 0];
  for (const sx of one ? [0] : [-1, 1]) {
    const x = sx * (W / 2 - 0.32);
    if (part !== 2) g.quad([x - 0.17, y - 0.1, z], [x + 0.17, y - 0.1, z], [x + 0.17, y + 0.1, z], [x - 0.17, y + 0.1, z], [0, 0, 1], HL);
    if (part !== 1) g.quad([x - 0.15, y - 0.07, -z], [x + 0.15, y - 0.07, -z], [x + 0.15, y + 0.11, -z], [x - 0.15, y + 0.11, -z], [0, 0, -1], TL);
  }
  const w0 = one ? 0.5 : W / 2, w1 = w0 + 1.5;
  if (part !== 2) g.quad([-w0, 0.1, z + 0.4], [w0, 0.1, z + 0.4], [w1, 0.1, z + 15], [-w1, 0.1, z + 15], [0, 1, 0], [P0, P0, P1, P1]);
  return g.build();
}

// carro de passeio: carroceria + cabine de vidro; retorna as duas malhas (pintura / detalhes)
function carGeo({ L, W, H, belt, hood, trunk, rakeF, rakeR, clr = 0.22, wr = 0.31 }) {
  const p = new GB(), d = new GB(), zf = L / 2 - hood, zb = -L / 2 + trunk;
  p.box(0, (clr + belt) / 2, 0, W / 2, (belt - clr) / 2, L / 2, WHITE);
  d.frustum(belt, W / 2 - 0.05, zf, zb, H - 0.05, W / 2 - 0.2, zf - rakeF, zb + rakeR, GLASS);
  p.box(0, H - 0.025, (zf - rakeF + zb + rakeR) / 2, W / 2 - 0.19, 0.03, (zf - rakeF - zb - rakeR) / 2 + 0.03, WHITE);
  for (const sx of [-1, 1]) { // colunas
    p.box(sx * (W / 2 - 0.125), (belt + H) / 2 - 0.02, (zf + zb) / 2 + (rakeR - rakeF) / 4, 0.085, (H - belt) / 2, 0.05, WHITE);
    d.box(sx * (W / 2 - 0.3), belt - 0.16, L / 2, 0.2, 0.08, 0.02, LAMP_F);
    d.box(sx * (W / 2 - 0.26), belt - 0.14, -L / 2, 0.2, 0.07, 0.02, LAMP_R);
    for (const sz of [-1, 1]) d.wheel(sx * (W / 2 - 0.09), wr, sz * (L / 2 - 0.82), wr, 0.11, TIRE);
  }
  d.box(0, clr + 0.12, L / 2, W / 2 - 0.04, 0.1, 0.03, TRIM); d.box(0, clr + 0.12, -L / 2, W / 2 - 0.04, 0.1, 0.03, TRIM);
  d.box(0, belt - 0.17, L / 2, W / 2 - 0.55, 0.06, 0.025, DARK);
  return [p.build(), d.build()];
}
function vanGeo(L, W, H) {
  const p = new GB(), d = new GB(), cab = 1.25;
  p.box(0, 0.65, 0, W / 2, 0.4, L / 2, WHITE);
  p.box(0, (1.05 + H) / 2, -cab / 2, W / 2, (H - 1.05) / 2, (L - cab) / 2, WHITE);
  d.frustum(1.05, W / 2 - 0.03, L / 2 - 0.12, L / 2 - cab, H - 0.04, W / 2 - 0.12, L / 2 - 0.75, L / 2 - cab, GLASS);
  p.box(0, H - 0.02, L / 2 - cab + 0.25, W / 2 - 0.12, 0.02, 0.27, WHITE);
  for (const sx of [-1, 1]) {
    d.box(sx * (W / 2 - 0.3), 0.82, L / 2, 0.2, 0.09, 0.02, LAMP_F); d.box(sx * (W / 2 - 0.14), 1.1, -L / 2, 0.09, 0.22, 0.02, LAMP_R);
    for (const sz of [-1, 1]) d.wheel(sx * (W / 2 - 0.09), 0.34, sz * (L / 2 - 0.95), 0.34, 0.12, TIRE);
  }
  d.box(0, 0.36, L / 2, W / 2 - 0.03, 0.1, 0.03, TRIM); d.box(0, 0.36, -L / 2, W / 2 - 0.03, 0.1, 0.03, TRIM);
  return [p.build(), d.build()];
}
function busGeo(L, W) {
  const p = new GB(), d = new GB(), H = 3.15;
  p.box(0, (0.38 + H) / 2, 0, W / 2, (H - 0.38) / 2, L / 2, WHITE);
  for (const sx of [-1, 1]) {
    d.box(sx * (W / 2 + 0.012), 1.95, -0.2, 0.012, 0.45, L / 2 - 0.9, GLASS);          // janelas laterais
    for (let k = 0; k < 9; k++) p.box(sx * (W / 2 + 0.02), 1.95, -L / 2 + 1.0 + k * ((L - 2.2) / 8), 0.012, 0.45, 0.05, WHITE);
    d.box(sx * (W / 2 - 0.35), 0.75, L / 2 + 0.012, 0.22, 0.1, 0.012, LAMP_F); d.box(sx * (W / 2 - 0.25), 0.9, -L / 2 - 0.012, 0.14, 0.2, 0.012, LAMP_R);
    for (const z of [L / 2 - 2.4, -L / 2 + 3.2]) d.wheel(sx * (W / 2 - 0.1), 0.5, z, 0.5, 0.15, TIRE);
  }
  d.box(0, 2.0, L / 2 + 0.012, W / 2 - 0.12, 0.62, 0.012, GLASS);                       // para-brisa
  d.box(0, 2.84, L / 2 + 0.014, W / 2 - 0.35, 0.14, 0.012, [0.9, 0.55, 0.08]);          // letreiro
  d.box(0, 2.1, -L / 2 - 0.012, W / 2 - 0.2, 0.4, 0.012, GLASS);
  d.box(0, 0.48, L / 2 + 0.01, W / 2, 0.13, 0.03, TRIM); d.box(0, 0.48, -L / 2 - 0.01, W / 2, 0.13, 0.03, TRIM);
  d.box(0, H + 0.1, -1.5, 0.7, 0.1, 1.2, [0.55, 0.55, 0.56]);                            // ar-condicionado
  return [p.build(), d.build()];
}
// ônibus de dois andares (Reino Unido e Irlanda): ~4,4 m de altura, duas faixas de janelas, letreiro entre os andares
function deckerGeo(L, W) {
  const p = new GB(), d = new GB(), H = 4.35, y1 = 1.75, y2 = 3.5, nP = 8;
  p.box(0, (0.35 + H) / 2, 0, W / 2, (H - 0.35) / 2, L / 2, WHITE);
  for (const sx of [-1, 1]) {
    d.box(sx * (W / 2 + 0.012), y1, -0.3, 0.012, 0.42, L / 2 - 1.2, GLASS);             // janelas de baixo (atrás da porta)
    d.box(sx * (W / 2 + 0.012), y2, 0, 0.012, 0.4, L / 2 - 0.35, GLASS);                // janelas de cima
    for (let k = 0; k <= nP; k++) {                                                    // colunas dos dois andares
      const z = -L / 2 + 0.6 + k * ((L - 1.2) / nP);
      p.box(sx * (W / 2 + 0.02), y2, z, 0.012, 0.4, 0.05, WHITE);
      if (z < L / 2 - 1.5) p.box(sx * (W / 2 + 0.02), y1, z, 0.012, 0.42, 0.05, WHITE);
    }
    d.box(sx * (W / 2 - 0.35), 0.72, L / 2 + 0.012, 0.22, 0.1, 0.012, LAMP_F); d.box(sx * (W / 2 - 0.22), 0.95, -L / 2 - 0.012, 0.12, 0.22, 0.012, LAMP_R);
    for (const z of [L / 2 - 2.3, -L / 2 + 3.0]) d.wheel(sx * (W / 2 - 0.1), 0.5, z, 0.5, 0.15, TIRE);
  }
  // porta da frente do lado da calçada (mão inglesa: à esquerda, que no modelo é +x)
  d.box(W / 2 + 0.014, 1.3, L / 2 - 0.85, 0.012, 0.95, 0.5, GLASS);
  d.box(0, 1.6, L / 2 + 0.012, W / 2 - 0.1, 0.7, 0.012, GLASS);                          // para-brisa
  d.box(0, 2.62, L / 2 + 0.014, W / 2 - 0.3, 0.17, 0.012, [0.9, 0.55, 0.08]);           // letreiro
  d.box(0, y2, L / 2 + 0.012, W / 2 - 0.12, 0.4, 0.012, GLASS);                          // janela da frente, em cima
  d.box(0, y2, -L / 2 - 0.012, W / 2 - 0.3, 0.32, 0.012, GLASS);                         // janela de trás, em cima
  d.box(0, 1.15, -L / 2 - 0.014, W / 2 - 0.35, 0.35, 0.012, DARK);                       // grade do motor
  d.box(0, 0.45, L / 2 + 0.01, W / 2, 0.12, 0.03, TRIM); d.box(0, 0.45, -L / 2 - 0.01, W / 2, 0.12, 0.03, TRIM);
  return [p.build(), d.build()];
}
function truckGeo(L, W, semi) {
  const p = new GB(), d = new GB(), b = new GB(), cab = semi ? 2.5 : 2.0, zc = L / 2 - cab / 2, top = semi ? 3.9 : 3.3;
  p.box(0, 1.25, zc, W / 2 - 0.05, 0.75, cab / 2, WHITE);                                // cabine
  d.frustum(2.0, W / 2 - 0.07, L / 2 - 0.02, L / 2 - cab + 0.15, 2.85, W / 2 - 0.14, L / 2 - 0.3, L / 2 - cab + 0.15, GLASS);
  p.box(0, 2.88, zc - 0.07, W / 2 - 0.13, 0.04, cab / 2 - 0.2, WHITE);
  const zr = -L / 2, zfBox = L / 2 - cab - (semi ? 0.9 : 0.25);
  // baú e chassi: peça à parte, sem a cor da cabine e desenhada a qualquer distância (o resto dos detalhes só de perto)
  b.box(0, (1.15 + top) / 2, (zr + zfBox) / 2, W / 2, (top - 1.15) / 2, (zfBox - zr) / 2, CARGO); // baú
  b.box(0, 0.85, (zr + zfBox) / 2 + 0.3, W / 2 - 0.35, 0.3, (zfBox - zr) / 2 + 0.3, DARK);         // chassi
  const axles = semi ? [L / 2 - 1.3, L / 2 - 4.0, L / 2 - 5.2, -L / 2 + 3.4, -L / 2 + 2.2, -L / 2 + 1.0] : [L / 2 - 1.2, -L / 2 + 2.6, -L / 2 + 1.5];
  for (const sx of [-1, 1]) {
    d.box(sx * (W / 2 - 0.35), 0.8, L / 2 + 0.012, 0.2, 0.1, 0.012, LAMP_F); d.box(sx * (W / 2 - 0.25), 1.0, zr - 0.012, 0.18, 0.09, 0.012, LAMP_R);
    for (const z of axles) d.wheel(sx * (W / 2 - 0.12), 0.5, z, 0.5, 0.17, TIRE);
  }
  d.box(0, 0.55, L / 2 + 0.01, W / 2 - 0.05, 0.15, 0.03, TRIM);
  d.box(0, 1.1, L / 2 + 0.012, W / 2 - 0.6, 0.22, 0.012, DARK);
  return [p.build(), d.build(), b.build()];
}
// CARRETA em duas peças, cada uma com a origem no pino de engate (kp m à frente do meio do conjunto): o cavalo
// [cabine na cor do veículo, detalhes, chassi] e a carreta [baú e chassi, que aparecem a qualquer distância; rodas e lanternas]
function semiGeo(trailer, kp) {
  const L = 15.5, W = 2.6, cab = 2.5, top = 3.9, zf = L / 2, zr = -L / 2, zc = zf - cab / 2, zfBox = zf - cab - 0.9;
  const p = new GB(), d = new GB(), b = new GB();
  if (trailer) {
    p.box(0, (1.15 + top) / 2, (zr + zfBox) / 2, W / 2, (top - 1.15) / 2, (zfBox - zr) / 2, CARGO);   // baú
    p.box(0, 0.95, (zr + zfBox) / 2 - 0.3, W / 2 - 0.35, 0.2, (zfBox - zr) / 2 - 0.3, DARK);          // chassi
    p.box(0, 0.6, zr + 2.2, W / 2 - 0.3, 0.2, 1.9, DARK);                                             // truque dos eixos
    for (const sx of [-1, 1]) {
      d.box(sx * (W / 2 - 0.25), 1.0, zr - 0.012, 0.18, 0.09, 0.012, LAMP_R);
      d.box(sx * (W / 2 - 0.5), 0.45, zfBox - 2.6, 0.06, 0.45, 0.06, DARK);                           // pés de apoio
      for (const z of [zr + 3.4, zr + 2.2, zr + 1.0]) d.wheel(sx * (W / 2 - 0.12), 0.5, z, 0.5, 0.17, TIRE);
    }
    d.box(0, 0.5, zr - 0.01, W / 2 - 0.1, 0.07, 0.03, TRIM);                                          // para-choque
  } else {
    p.box(0, 1.25, zc, W / 2 - 0.05, 0.75, cab / 2, WHITE);                                           // cabine
    d.frustum(2.0, W / 2 - 0.07, zf - 0.02, zf - cab + 0.15, 2.85, W / 2 - 0.14, zf - 0.3, zf - cab + 0.15, GLASS);
    p.box(0, 2.88, zc - 0.07, W / 2 - 0.13, 0.04, cab / 2 - 0.2, WHITE);
    b.box(0, 0.8, (zf + kp - 1.3) / 2, W / 2 - 0.35, 0.25, (zf - kp + 1.3) / 2, DARK);                // chassi, até atrás dos eixos
    b.box(0, 1.08, kp, 0.5, 0.04, 0.5, DARK);                                                         // quinta roda
    for (const sx of [-1, 1]) {
      d.box(sx * (W / 2 - 0.35), 0.8, zf + 0.012, 0.2, 0.1, 0.012, LAMP_F);
      for (const z of [zf - 1.3, kp + 0.6, kp - 0.6]) d.wheel(sx * (W / 2 - 0.12), 0.5, z, 0.5, 0.17, TIRE);
    }
    d.box(0, 0.55, zf + 0.01, W / 2 - 0.05, 0.15, 0.03, TRIM);
    d.box(0, 1.1, zf + 0.012, W / 2 - 0.6, 0.22, 0.012, DARK);
  }
  const out = [p.build().translate(0, 0, -kp), d.build().translate(0, 0, -kp)];
  if (!trailer) out.push(b.build().translate(0, 0, -kp));
  return out;
}
function motoGeo(bag) {
  const p = new GB(), d = new GB();
  d.wheel(0, 0.3, 0.68, 0.3, 0.06, TIRE); d.wheel(0, 0.3, -0.66, 0.3, 0.07, TIRE);
  d.box(0, 0.5, 0, 0.11, 0.17, 0.55, DARK);                         // motor e quadro
  p.box(0, 0.78, 0.2, 0.14, 0.1, 0.27, WHITE);                      // tanque
  d.box(0, 0.75, -0.35, 0.13, 0.05, 0.32, [0.02, 0.02, 0.02]);      // banco
  d.box(0, 0.95, 0.62, 0.3, 0.025, 0.025, DARK);                    // guidão
  d.box(0, 0.82, 0.7, 0.07, 0.07, 0.03, LAMP_F); d.box(0, 0.72, -0.72, 0.06, 0.04, 0.02, LAMP_R);
  d.box(0, 1.12, -0.12, 0.2, 0.3, 0.13, [0.06, 0.065, 0.08], [1, 0, 0], [0, 0.94, 0.34], [0, -0.34, 0.94]); // piloto inclinado
  for (const sx of [-1, 1]) {
    d.box(sx * 0.15, 0.62, -0.02, 0.07, 0.07, 0.25, [0.05, 0.06, 0.1]);                 // coxas
    d.box(sx * 0.16, 0.38, 0.18, 0.06, 0.2, 0.07, [0.05, 0.06, 0.1]);
    d.box(sx * 0.25, 1.12, 0.28, 0.045, 0.045, 0.26, [0.06, 0.065, 0.08], [1, 0, 0], [0, 0.9, -0.44], [0, 0.44, 0.9]); // braços
  }
  p.box(0, 1.56, 0.02, 0.125, 0.135, 0.145, WHITE);                 // capacete
  d.box(0, 1.57, 0.165, 0.1, 0.06, 0.01, GLASS);
  if (bag) d.box(0, 1.08, -0.72, 0.22, 0.22, 0.22, [0.6, 0.07, 0.05]);
  return [p.build(), d.build()];
}

function radialTex(stops) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const x = cv.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [o, c] of stops) gr.addColorStop(o, c);
  x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function railCarGeo({ L, W, H, fl }) {
  const p = new GB(), d = new GB(), hw = W / 2, hl = L / 2, ym = (fl + H) / 2, hy = (H - fl) / 2;
  p.box(0, ym, 0, hw, hy, hl - 0.25, WHITE);                                               // caixa
  p.box(0, H + 0.08, 0, hw - 0.35, 0.09, hl - 0.6, [0.78, 0.78, 0.78]);                     // teto
  d.box(0, fl - 0.22, 0, hw - 0.12, 0.2, hl - 0.5, DARK);                                   // estrado
  d.box(0, H + 0.3, 0, 0.75, 0.14, Math.min(3.2, hl * 0.4), [0.5, 0.5, 0.52]);              // ar-condicionado
  d.box(0, fl + 0.2, 0, 0.5, 0.25, hl, DARK);                                               // engate / sanfona
  const wy = fl + (H - fl) * 0.6, wh = (H - fl) * 0.2, nd = L > 14 ? 4 : 2, sp = (L - 1.2) / nd;
  for (const sx of [-1, 1]) {
    d.box(sx * (hw + 0.012), wy, 0, 0.012, wh, hl - 0.9, GLASS);                            // faixa de janelas
    for (let k = 0; k < nd; k++) {                                                          // portas
      const z = -hl + 0.6 + sp * (k + 0.5);
      d.box(sx * (hw + 0.022), fl + (H - fl) * 0.47, z, 0.012, (H - fl) * 0.42, 0.68, [0.62, 0.64, 0.66]);
      d.box(sx * (hw + 0.03), wy + 0.05, z, 0.012, wh, 0.5, GLASS);
    }
    for (const z of [hl * 0.64, -hl * 0.64]) {                                              // truques
      if (fl > 0.6) d.box(sx * (hw - 0.45), 0.45, z, 0.12, 0.2, 1.5, DARK);
      for (const dz of [-0.95, 0.95]) d.wheel(sx * 0.72, 0.43, z + dz, 0.43, 0.07, [0.16, 0.16, 0.17]);
    }
  }
  for (const sz of [-1, 1]) {                                                               // testeiras: para-brisa e faróis
    d.box(0, wy + 0.05, sz * (hl - 0.25 + 0.012), hw - 0.3, wh + 0.12, 0.012, GLASS);
    for (const sx of [-1, 1]) d.box(sx * (hw - 0.45), fl + 0.42, sz * (hl - 0.25 + 0.014), 0.13, 0.08, 0.012, LAMP_F);
  }
  return [p.build(), d.build()];
}

// ------------------------------------------------------------------------------------------------ sinalização
const CELLS = 4;
function signAtlas(R, speeds) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 512;
  const x = cv.getContext('2d'), S = 128;
  const at = (i) => [(i % CELLS) * S + S / 2, Math.floor(i / CELLS) * S + S / 2];
  const poly = (cx, cy, r, n, rot) => { x.beginPath(); for (let i = 0; i < n; i++) { const a = rot + (i / n) * 2 * Math.PI; x[i ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * r, cy + Math.sin(a) * r); } x.closePath(); };
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
  const BACK = '#8d9094';
  { // 0 PARE / STOP / ALTO; 2 verso
    const [cx, cy] = at(0);
    poly(cx, cy, 60, 8, Math.PI / 8); x.fillStyle = '#f4f4f2'; x.fill();
    poly(cx, cy, 54, 8, Math.PI / 8); x.fillStyle = '#c1121f'; x.fill();
    x.fillStyle = '#fff'; x.font = '900 36px Arial, sans-serif'; x.fillText(R.stop, cx, cy + 2, 92);
    const [bx, by] = at(2); poly(bx, by, 60, 8, Math.PI / 8); x.fillStyle = BACK; x.fill();
  }
  { // 1 dê a preferência; 3 verso
    const [cx, cy] = at(1);
    poly(cx, cy - 8, 62, 3, Math.PI / 2); x.fillStyle = '#c1121f'; x.fill();
    poly(cx, cy - 8, 40, 3, Math.PI / 2); x.fillStyle = '#f4f4f2'; x.fill();
    const [bx, by] = at(3); poly(bx, by - 8, 62, 3, Math.PI / 2); x.fillStyle = BACK; x.fill();
  }
  const [bx, by] = at(4);
  if (R.rect) { x.fillStyle = BACK; x.fillRect(bx - 46, by - 60, 92, 120); } else { poly(bx, by, 60, 28, 0); x.fillStyle = BACK; x.fill(); }
  speeds.forEach((v, i) => {
    const [cx, cy] = at(5 + i);
    if (R.rect) {
      x.fillStyle = '#111'; x.fillRect(cx - 46, cy - 60, 92, 120); x.fillStyle = '#f4f4f2'; x.fillRect(cx - 42, cy - 56, 84, 112);
      x.fillStyle = '#111'; x.font = '700 17px Arial, sans-serif'; x.fillText(R.id === 'ca' ? 'MAXIMUM' : 'SPEED', cx, cy - 40, 78); if (R.id !== 'ca') x.fillText('LIMIT', cx, cy - 22, 78);
      x.font = '900 58px Arial, sans-serif'; x.fillText(String(v), cx, cy + 22, 78);
    } else {
      poly(cx, cy, 60, 28, 0); x.fillStyle = '#c1121f'; x.fill(); poly(cx, cy, 46, 28, 0); x.fillStyle = '#f4f4f2'; x.fill();
      x.fillStyle = '#111'; x.font = `900 ${v >= 100 ? 46 : 56}px Arial, sans-serif`; x.fillText(String(v), cx, cy + 3, 84);
    }
  });
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

// copia `n` matrizes do quadro do worker (a partir da instância `o`) para a malha, adiantando cada uma `ext` s pela
// velocidade dela, e manda para a placa de vídeo só o trecho usado (não a capacidade inteira da malha)
function put(attr, mat, vel, o, n, ext) {
  const A = attr.array; A.set(mat.subarray(o * 16, (o + n) * 16));
  if (ext > 0) for (let i = 0, v = o * 3; i < n; i++, v += 3) { const q = i * 16 + 12; A[q] += vel[v] * ext; A[q + 1] += vel[v + 1] * ext; A[q + 2] += vel[v + 2] * ext; }
  attr.clearUpdateRanges(); attr.addUpdateRange(0, n * 16); attr.needsUpdate = true;
}

// ------------------------------------------------------------------------------------------------ veículos (desenho)
const KP = VTYPES.find((t) => t.id === 'semi').kp;
const GEO = {
  hatch: () => carGeo({ L: 3.9, W: 1.72, H: 1.5, belt: 0.88, hood: 0.95, trunk: 0.12, rakeF: 0.55, rakeR: 0.25 }),
  sedan: () => carGeo({ L: 4.5, W: 1.78, H: 1.45, belt: 0.86, hood: 1.15, trunk: 0.95, rakeF: 0.6, rakeR: 0.5 }),
  suv: () => carGeo({ L: 4.6, W: 1.86, H: 1.72, belt: 1.0, hood: 1.1, trunk: 0.12, rakeF: 0.5, rakeR: 0.2, clr: 0.28, wr: 0.36 }),
  pickup: () => carGeo({ L: 5.2, W: 1.9, H: 1.78, belt: 1.02, hood: 1.25, trunk: 1.75, rakeF: 0.45, rakeR: 0.08, clr: 0.3, wr: 0.38 }),
  van: () => vanGeo(5.0, 1.95, 2.15),
  bus: () => busGeo(12, 2.55),
  truck: () => truckGeo(7.6, 2.4, false),
  semi: () => semiGeo(false, KP),
  trailer: () => semiGeo(true, KP),
  moto: () => motoGeo(false),
  motobox: () => motoGeo(true),
};

/** malhas [pintura, detalhes] de um tipo de veículo (id de VTYPES) e a textura da sombra: carros estacionados (parked.js) */
export const vehicleGeo = (id) => GEO[id]();
export const shadowTex = () => radialTex([[0, 'rgb(95,95,95)'], [0.45, 'rgb(120,120,120)'], [0.8, 'rgb(215,215,215)'], [1, 'rgb(255,255,255)']]);

class VehView {
  constructor(scene, region) {
    this.scene = scene; this.group = new THREE.Group(); scene.add(this.group);
    this.matPaint = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.matDetail = new THREE.MeshLambertMaterial({ vertexColors: true });
    // luzes: material próprio, sem luz nem sombra nem neblina do cenário — brilham sempre igual
    this.matGlow = new THREE.ShaderMaterial({
      uniforms: { uK: { value: 0 } }, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
      vertexShader: /* glsl */ `
        varying vec3 vC;
        void main() { vC = color; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uK; varying vec3 vC;
        void main() {
          gl_FragColor = vec4(vC * uK, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.matShadow = new THREE.MeshBasicMaterial({
      map: radialTex([[0, 'rgb(95,95,95)'], [0.45, 'rgb(120,120,120)'], [0.8, 'rgb(215,215,215)'], [1, 'rgb(255,255,255)']]), transparent: true, premultipliedAlpha: true,
      blending: THREE.MultiplyBlending, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    // mesma ordem de VTYPES: o worker manda as matrizes de cada tipo nessa sequência
    this.types = VTYPES.map((t) => {
      const T = { ...t, geo: t.id === 'bus' && region?.dd ? deckerGeo(t.L, t.W) : GEO[t.id]() };
      const mk = (geo, mat) => { const m = new THREE.InstancedMesh(geo, mat, MAXV); m.count = 0; m.frustumCulled = false; m.visible = false; this.group.add(m); return m; };
      T.paint = mk(T.geo[0], this.matPaint); T.detail = mk(T.geo[1], this.matDetail); T.glow = mk(T.kp ? glowGeo(T.L, T.W, false, T.part ? 2 : 1).translate(0, 0, -T.kp) : glowGeo(T.L, T.W, T.moto), this.matGlow);
      tag(T.paint, 'veh:' + t.id); tag(T.detail, 'veh:' + t.id); tag(T.glow, 'veh:glow');
      if (T.geo[2]) { T.body = mk(T.geo[2], this.matDetail); tag(T.body, 'veh:' + t.id); T.body.instanceMatrix = T.paint.instanceMatrix; T.body.receiveShadow = true; }   // sem cor por veículo, em todos (perto e longe)
      T.paint.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAXV * 3), 3);
      T.detail.instanceMatrix = T.paint.instanceMatrix; T.glow.instanceMatrix = T.paint.instanceMatrix;
      T.paint.receiveShadow = true; T.detail.receiveShadow = true; T.glow.renderOrder = 3;
      return T;
    });
    this.shadow = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.matShadow, MAXV);
    this.shadow.count = 0; this.shadow.frustumCulled = false; this.shadow.renderOrder = 2; this.shadow.visible = false; this.group.add(this.shadow);
    tag(this.shadow, 'veh:shadow');
  }
  dispose() {
    this.scene.remove(this.group);
    for (const T of this.types) { for (const g of T.geo) g.dispose(); T.glow.geometry.dispose(); T.paint.dispose(); T.detail.dispose(); T.glow.dispose(); T.body?.dispose(); }
    this.shadow.geometry.dispose(); this.shadow.dispose(); this.matShadow.map.dispose();
    for (const m of [this.matPaint, this.matDetail, this.matGlow, this.matShadow]) m.dispose();
  }
  // `ext` = segundos de simulação desde o quadro do worker: cada veículo é adiantado pela velocidade dele
  apply(f, ext) {
    const { mat, col, sh, vel, shv } = f.bufs, night = f.night; let o = 0;
    this.types.forEach((T, ti) => {
      const nAll = f.cnt[ti * 2], nNear = f.cnt[ti * 2 + 1];
      if (nAll) {
        put(T.paint.instanceMatrix, mat, vel, o, nAll, ext);
        const C = T.paint.instanceColor; C.array.set(col.subarray(o * 3, (o + nAll) * 3)); C.clearUpdateRanges(); C.addUpdateRange(0, nAll * 3); C.needsUpdate = true;
      }
      o += nAll;
      T.paint.count = T.glow.count = nAll; T.detail.count = nNear;
      T.glow.visible = night > 0.02 && nAll > 0;
      T.paint.visible = nAll > 0; T.detail.visible = nNear > 0;
      if (T.body) { T.body.count = nAll; T.body.visible = nAll > 0; }
    });
    this.matGlow.uniforms.uK.value = night * 1.6;
    if (f.nSh) put(this.shadow.instanceMatrix, sh, shv, 0, f.nSh, ext);
    this.shadow.count = f.nSh; this.shadow.visible = f.nSh > 0 && night < 0.9;
  }
}

// ------------------------------------------------------------------------------------------------ trens (desenho)
class TrainView {
  constructor(scene) {
    this.scene = scene; this.group = new THREE.Group(); scene.add(this.group);
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.M = RAIL_KEYS.map((k) => {
      const T = RAILT[k], geo = railCarGeo(T);
      const mk = (g) => { const m = new THREE.InstancedMesh(g, this.mat, MAXC); m.count = 0; m.frustumCulled = false; m.receiveShadow = true; m.visible = false; this.group.add(m); return m; };
      const paint = mk(geo[0]), detail = mk(geo[1]);
      tag(paint, 'train:' + k); tag(detail, 'train:' + k);
      paint.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAXC * 3), 3); detail.instanceMatrix = paint.instanceMatrix;
      return { geo, paint, detail };
    });
  }
  dispose() {
    this.scene.remove(this.group);
    for (const m of this.M) { for (const g of m.geo) g.dispose(); m.paint.dispose(); m.detail.dispose(); }
    this.mat.dispose();
  }
  apply(f, ext) {
    const { tmat, tcol, tvel } = f.bufs;
    this.M.forEach((m, ci) => {
      const n = f.tcnt[ci], o = ci * MAXC;
      if (n) {
        put(m.paint.instanceMatrix, tmat, tvel, o, n, ext);
        const C = m.paint.instanceColor; C.array.set(tcol.subarray(o * 3, (o + n) * 3)); C.clearUpdateRanges(); C.addUpdateRange(0, n * 3); C.needsUpdate = true;
      }
      m.paint.count = m.detail.count = n; m.paint.visible = m.detail.visible = n > 0;
    });
  }
}

// ------------------------------------------------------------------------------------------------ sinalização (desenho)
const DBG_SIG = [[0.05, 1, 0.15], [1, 0.8, 0], [1, 0.03, 0.03]]; // verde, amarelo, vermelho
class FurnView {
  constructor(scene, R) {
    this.scene = scene; this.group = new THREE.Group(); scene.add(this.group);
    this.matPole = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.matMark = new THREE.MeshLambertMaterial({ color: '#e4e4df', polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    this.matSign = new THREE.MeshLambertMaterial({ map: signAtlas(R, R.speeds), alphaTest: 0.5 });
    this.texDisc = radialTex([[0, '#fff'], [0.8, '#fff'], [0.86, 'rgba(255,255,255,0)'], [1, 'rgba(255,255,255,0)']]);
    this.texGlow = radialTex([[0, 'rgb(255,255,255)'], [0.18, 'rgb(150,150,150)'], [0.5, 'rgb(34,34,34)'], [1, 'rgb(0,0,0)']]);
    this.matLamp = new THREE.MeshBasicMaterial({ map: this.texDisc, vertexColors: true, alphaTest: 0.5, transparent: true, fog: false });
    this.matHalo = new THREE.MeshBasicMaterial({ map: this.texGlow, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false });
    // depuração (camada "Mapa das vias"): chapado, por cima de tudo
    this.matDbg = new THREE.MeshBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide, transparent: true, opacity: 0.95 });
    this.meshes = []; this.lamps = null; this.halo = null; this.dlive = null; this.ver = -1; this.heads = null; this.dheads = null; this.codes = null; this.dcodes = null; this.count = null;
  }
  clear() { for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); } this.meshes = []; this.lamps = this.halo = this.dlive = null; }
  dispose() { this.clear(); this.scene.remove(this.group); this.matSign.map.dispose(); this.texDisc.dispose(); this.texGlow.dispose(); for (const m of [this.matPole, this.matMark, this.matSign, this.matLamp, this.matHalo, this.matDbg]) m.dispose(); }
  // geometria nova, feita no worker
  load(f) {
    this.clear(); this.ver = f.ver; this.heads = f.heads; this.dheads = f.dheads; this.codes = new Int16Array(f.nCtl).fill(-1); this.dcodes = new Int16Array(f.nCtl).fill(-1); this.count = f.count;
    if (!f.geo) return;
    const add = (a, mat, shadow, key) => { if (!a) return null; const m = new THREE.Mesh(toGeo(a), mat); tag(m, key); m.frustumCulled = false; m.receiveShadow = shadow; this.group.add(m); this.meshes.push(m); return m; };
    add(f.geo.poles, this.matPole, true, 'furn:poles'); add(f.geo.marks, this.matMark, true, 'furn:marks'); add(f.geo.signs, this.matSign, true, 'furn:signs');
    this.lamps = add(f.geo.lamps, this.matLamp, false, 'furn:lamps'); this.halo = add(f.geo.halo, this.matHalo, false, 'furn:halo');
    if (this.halo) this.halo.renderOrder = 3;
    const dbg = add(f.geo.dbg, this.matDbg, false, 'furn:dbg'); if (dbg) dbg.renderOrder = 1000;
    this.dlive = add(f.geo.dlive, this.matDbg, false, 'furn:dlive'); if (this.dlive) this.dlive.renderOrder = 1001;
  }
  // acende as luzes conforme o estado de cada semáforo (só os que mudaram)
  apply(sig, ver, night) {
    if (ver !== this.ver) return;
    if (this.dlive) { // depuração: barra e disco de cada aproximação na cor do tempo dela
      const DC = this.dlive.geometry.attributes.color, H = this.dheads, C = this.dcodes; let dirty = false;
      for (let j = 0; j < H.length; j += 4) {
        const ci = H[j], code = sig[ci];
        if (code === C[ci]) continue;
        const st = H[j + 1] === 0 ? (code / 3) | 0 : code % 3, c = DBG_SIG[st];
        for (let v = H[j + 2], e = v + H[j + 3]; v < e; v++) DC.setXYZ(v, c[0], c[1], c[2]);
        dirty = true;
      }
      if (dirty) { for (let i = 0; i < C.length; i++) C[i] = sig[i]; DC.needsUpdate = true; }
    }
    if (!this.lamps) return;
    const LC = this.lamps.geometry.attributes.color, HC = this.halo.geometry.attributes.color, H = this.heads, C = this.codes; let dirty = false;
    for (let j = 0; j < H.length; j += 3) {
      const ci = H[j], code = sig[ci];
      if (code === C[ci]) continue;
      const st = H[j + 1] === 0 ? (code / 3) | 0 : code % 3, on = 2 - st; // estado 0 verde → luz 2 (de baixo)
      for (let i = 0; i < 3; i++) {
        const c = LAMP[i], k = i === on ? 1 : 0.1, g = i === on ? 0.8 : 0;
        for (let v = 0; v < 6; v++) { const o = H[j + 2] + i * 6 + v; LC.setXYZ(o, c[0] * k, c[1] * k, c[2] * k); HC.setXYZ(o, c[0] * g, c[1] * g, c[2] * g); }
      }
      dirty = true;
    }
    if (dirty) { for (let i = 0; i < C.length; i++) C[i] = sig[i]; LC.needsUpdate = true; HC.needsUpdate = true; }
    this.halo.visible = night > 0.05;
  }
}

// ------------------------------------------------------------------------------------------------ caminho do veículo escolhido (depuração)
// Fita chapada por cima do 3D: laranja = por onde ele já passou, verde = o que ele planejou; setas no rumo; anel no veículo.
// Placa ou semáforo escolhido: faixa amarela sobre as pistas (via e sentido) a que ele vale, setas no rumo, anel na placa.
const PATH_MAX = 9000;
class PathView {
  constructor(scene) {
    this.scene = scene; this.n = 0;
    this.pos = new Float32Array(PATH_MAX * 3); this.col = new Float32Array(PATH_MAX * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.MeshBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 1002; this.mesh.visible = false; scene.add(this.mesh);
    tag(this.mesh, 'path');
  }
  dispose() { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.mat.dispose(); }
  tri(a, b, c, col) { if (this.n + 3 > PATH_MAX) return; for (const p of [a, b, c]) { const o = this.n++ * 3; this.pos[o] = p[0]; this.pos[o + 1] = p[1]; this.pos[o + 2] = p[2]; this.col[o] = col[0]; this.col[o + 1] = col[1]; this.col[o + 2] = col[2]; } }
  set(sel) {
    if (!sel) { this.mesh.visible = false; return; }
    const P = sel.pts, N = P.length / 3, DY = 0.9, HW = sel.hw || 0.45, AR = Math.max(1, HW / 1.6); this.n = 0; // placa: faixa da largura das pistas do sentido
    const run = (i0, i1, col) => {
      let acc = 6;
      for (let i = i0; i < i1 - 1; i++) {
        const ax = P[i * 3], ay = P[i * 3 + 1] + DY, az = P[i * 3 + 2], bx = P[i * 3 + 3], by = P[i * 3 + 4] + DY, bz = P[i * 3 + 5];
        let dx = bx - ax, dz = bz - az; const l = Math.hypot(dx, dz); if (l < 1e-3) continue; dx /= l; dz /= l;
        const A0 = [ax - dz * HW, ay, az + dx * HW], A1 = [ax + dz * HW, ay, az - dx * HW], B0 = [bx - dz * HW, by, bz + dx * HW], B1 = [bx + dz * HW, by, bz - dx * HW];
        this.tri(A0, B0, B1, col); this.tri(A0, B1, A1, col);
        if ((acc += l) >= 12 && l > 1.5) { // seta no rumo
          acc = 0; const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
          const ac = sel.hw ? [0.05, 0.05, 0.05] : col, f = 1.6 * AR, b = 0.9 * AR, w = (sel.hw ? 0.8 : 1.4) * AR;
          this.tri([mx + dx * f, my + 0.02, mz + dz * f], [mx - dx * b - dz * w, my + 0.02, mz - dz * b + dx * w], [mx - dx * b + dz * w, my + 0.02, mz - dz * b - dx * w], ac);
        }
      }
    };
    run(0, sel.nPast, [1, 0.45, 0]); run(sel.nPast, N, sel.hw ? [1, 0.85, 0.05] : [0.15, 1, 0.3]);
    const v = sel.nPast * 3, R = sel.ring, cx = R ? R[0] : P[v], cy = R ? R[1] : P[v + 1] + DY, cz = R ? R[2] : P[v + 2], W = [1, 1, 1], k = R ? 0.45 : 1; // anel no veículo / na placa
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2, b = ((i + 1) / 16) * Math.PI * 2, q = (t, r) => [cx + Math.cos(t) * r, cy, cz + Math.sin(t) * r];
      this.tri(q(a, 2.6 * k), q(b, 2.6 * k), q(b, 3.1 * k), W); this.tri(q(a, 2.6 * k), q(b, 3.1 * k), q(a, 3.1 * k), W);
    }
    const g = this.mesh.geometry; g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true; g.setDrawRange(0, this.n); this.mesh.visible = true;
  }
}
// clique (botão esquerdo, sem arrastar) num veículo com alguma depuração ligada: escolhe; no vazio: solta
const debugOn = () => life.kinds.has('dbg') || !!life.ctx?.world.opts?.roadMap;
function installPick(ctx) {
  if (life.pickEl) return;
  const el = (life.pickEl = ctx.renderer.domElement), ray = new THREE.Raycaster(), v = new THREE.Vector2(); let down = null;
  el.addEventListener('pointerdown', (e) => { down = e.button === 0 ? [e.clientX, e.clientY] : null; });
  el.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5 || (ctx.active && !ctx.active())) { down = null; return; }
    down = null;
    const r = el.getBoundingClientRect(); v.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(v, ctx.camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    post({ type: 'pick', o: [o.x, o.y, o.z], d: [d.x, d.y, d.z] });
    life.pickWait = life.busy ? 2 : 1; // o quadro com a escolha: o passo em andamento (se houver) ainda é de antes do clique
  });
}

// ------------------------------------------------------------------------------------------------ conjunto
// A simulação roda no worker (life/sim-worker.js); aqui ficam as malhas, o painel e a ponte com o mundo.
const life = { parts: new Set(), kinds: new Set(), ctx: null, region: null, originKey: '', syncT: 0, veh: null, furn: null, trains: null,
  worker: null, busy: false, acc: 0, clk: 0, frame: null, spare: [], sent: new Map(), furnMsg: null, stats: null, sel: null, path: null, pickEl: null, frustum: new THREE.Frustum(), pm: new THREE.Matrix4(), planes: new Float32Array(24) };
const ORDER = ['veh', 'furn', 'trains'];
// cada item liga e desliga sozinho; a parte (desenho) existe enquanto houver algum item dela ligado
const PART = { cars: 'veh', motos: 'veh', bus: 'veh', trucks: 'veh', sig: 'furn', signs: 'furn', marks: 'furn', dbg: 'furn', rail: 'trains' };
const KINDS = Object.keys(PART);
const post = (m, tr) => life.worker?.postMessage(m, tr);

function startWorker() {
  if (life.worker) return;
  const w = (life.worker = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' }));
  w.onerror = (e) => { console.error('life worker', e.message || e); life.busy = false; };
  w.onmessage = ({ data: m }) => {
    if (m.type === 'furn') { life.furnMsg = m; life.furn?.load(m); return; }
    if (m.type !== 'frame') return;
    life.busy = false; life.stats = m.stats;
    if (life.frame) life.spare.push(life.frame.bufs); // o quadro anterior volta para o worker no próximo passo
    life.frame = m;
    life.furn?.apply(m.sig, m.furnVer, m.night);
    life.sel = m.sel || null;
    if (life.pickWait && !--life.pickWait) life.picked = !!life.sel?.info?.pose; // clique acertou um veículo (placa não tem pose)
    tripWatch();
  };
  post({ type: 'init', tp: { ...TP } });
}

function enable(kind, ctx) {
  const part = PART[kind];
  life.ctx = ctx; life.kinds.add(kind); life.parts.add(part);
  startWorker(); installPick(ctx); post({ type: 'kinds', list: [...life.kinds] });
  ctx.world.setOption('lifeZ', TP.netZ); // até que zoom os blocos trazem a rede (antes de ligar: refaz os blocos uma vez só)
  ctx.world.setOption('life', true); // os blocos próximos passam a trazer a rede de vias
}
function disable(kind) {
  const part = PART[kind];
  life.kinds.delete(kind); post({ type: 'kinds', list: [...life.kinds] });
  if (!life.kinds.size && life.ctx) life.ctx.world.hot = []; // sem trânsito ninguém atualiza os pontos de interesse
  if (KINDS.some((k) => PART[k] === part && life.kinds.has(k))) return; // a parte continua: só este item sai (o worker refaz)
  life.parts.delete(part);
  if (life[part]) { life[part].dispose(); life[part] = null; }
  // a opção `life` do mundo fica ligada até recarregar: desligar refaria todos os blocos próximos à toa
}
// blocos com rede que o worker ainda não tem (ou que foram refeitos) e os que saíram de vista
// Só vai para a simulação a rede que a área viva alcança (raio + folga): o grafo, e a memória dele, ficam do
// tamanho do raio escolhido e não do que a tela mostra. Quem já está lá só sai mais longe, para não ficar
// entrando e saindo na borda.
function syncChunks(world, f) {
  const minZ = world.opts?.lifeZ ?? 16, seen = new Set(), add = [], remove = [], rIn = TP.radius + 400, rOut = TP.radius + 900, hot = world.hot;
  const dist = (b, p) => Math.hypot(Math.max(b.x0 - p.x, 0, p.x - b.x0 - b.S), Math.max(b.z0 - p.z, 0, p.z - b.z0 - b.S));
  for (const c of world.visible) {
    if (c.z < minZ || !c.net || !c.net.length) continue;
    const b = c.box, had = life.sent.has(c.key);
    if (dist(b, f) > (had ? rOut : rIn) && !hot.some((p) => dist(b, p) < (had ? 800 : 400))) continue; // fora da área viva e longe do caminho do veículo acompanhado
    seen.add(c.key);
    if (life.sent.get(c.key) !== c.net) { life.sent.set(c.key, c.net); add.push({ key: c.key, z: c.z, box: { x0: c.box.x0, z0: c.box.z0, S: c.box.S }, net: c.net }); }
  }
  for (const k of life.sent.keys()) if (!seen.has(k)) { life.sent.delete(k); remove.push(k); }
  if (add.length || remove.length) post({ type: 'chunks', add, remove }); // copiados: o bloco continua com a rede dele
}
// MAPA ADIANTADO PARA O VEÍCULO ACOMPANHADO (seguindo ou de dentro dele): o caminho que ele já planejou, e mais um
// trecho reto além do fim (o plano acaba onde a rede carregada acaba), viram pontos de interesse do mundo — os
// blocos em volta deles carregam detalhados, com a rede, antes de o veículo chegar. Sem isso ele alcançava a borda
// da rede e ficava sem saída.
const AHEAD = 1500; // m de caminho adiantados
function routeHot() {
  const tr = life.trip, ti = life.sel?.info?.trip;
  if (tr?.xz && ti) { // viagem: o caminho é conhecido até o destino — adianta por ele, seguindo ou não o veículo
    const out = [], q = tr.xz, c = tr.cum, pp = life.sel.info.pose, n = c.length;
    out.push({ x: pp[0], z: pp[2] });
    let i = 1; while (i < n - 1 && c[i] < ti.s) i++;
    for (let d = ti.s + 150; d <= ti.s + AHEAD; d += 150) {
      while (i < n - 1 && c[i] < d) i++;
      const u = c[i] > c[i - 1] ? Math.min(1, Math.max(0, (d - c[i - 1]) / (c[i] - c[i - 1]))) : 1;
      out.push({ x: q[i * 2 - 2] + (q[i * 2] - q[i * 2 - 2]) * u, z: q[i * 2 - 1] + (q[i * 2 + 1] - q[i * 2 - 1]) * u });
      if (d >= c[n - 1]) break;
    }
    return out;
  }
  const s = life.follow ? life.sel : null, p = s?.info?.pose, out = [];
  if (!p) return out;
  let lx = p[0], lz = p[2], dx = Math.sin(p[3]), dz = Math.cos(p[3]), tot = 0;
  out.push({ x: lx, z: lz });
  for (let q = s.pts, i = s.nPast * 3; i < q.length && tot < AHEAD; i += 3) {
    const ex = q[i] - lx, ez = q[i + 2] - lz, l = Math.hypot(ex, ez);
    if (l < 150 && i < q.length - 3) continue;
    if (l > 1) { dx = ex / l; dz = ez / l; }
    lx = q[i]; lz = q[i + 2]; tot += l; out.push({ x: lx, z: lz });
  }
  for (let d = 300; d <= 600 && tot + d <= AHEAD + 300; d += 300) out.push({ x: lx + dx * d, z: lz + dz * d });
  return out;
}
// BORDA DO MAPA: o veículo seguido chegou perto de onde a rede ainda não carregou (o caminho dele, ou o trecho reto
// além do fim do plano, entra num bloco sem detalhe ou cuja rede o worker ainda não tem). A simulação inteira para
// até o mapa de lá chegar — senão ele alcança a borda e fica sem saída, ou some.
const WAIT_AHEAD = 450; // m adiante do veículo que precisam estar carregados
function mapWait(world) {
  if (!life.follow || !life.sel?.info?.pose || !world.opts?.realRoads || !world.opts?.life) return false;
  const minZ = world.opts.lifeZ ?? 16, hot = world.hot, p0 = hot[0];
  const covered = (x, z) => {
    for (const c of world.visible) {
      const b = c.box;
      if (c.z < minZ || x < b.x0 || z < b.z0 || x > b.x0 + b.S || z > b.z0 + b.S) continue;
      if (!c.net || !c.net.length || life.sent.get(c.key) === c.net) return true; // bloco sem ruas também serve: lá não há para onde ir
    }
    return false;
  };
  for (const p of hot) {
    if (p !== p0 && Math.hypot(p.x - p0.x, p.z - p0.z) > WAIT_AHEAD) break;
    if (!covered(p.x, p.z)) return true;
  }
  return false;
}
/** a simulação está parada esperando o mapa carregar em volta do veículo seguido */
export function trafficWaiting() { return !!life.wait; }
/** Centro da visão: onde o eixo da câmera toca o chão. Perto do horizonte (ou olhando para cima)
 *  a distância é limitada ao raio da área viva, então o círculo sempre alcança a câmera. */
const _fd = new THREE.Vector3(), _fo = { x: 0, y: 0, z: 0 };
function viewFocus(ctx) {
  const p = ctx.camera.position, d = ctx.camera.getWorldDirection(_fd), w = ctx.world;
  const max = TP.radius, hl = Math.hypot(d.x, d.z);
  let g = w?.heightAt?.(p.x, p.z) ?? 0, t = max;
  for (let k = 0; k < 2; k++) { // 2ª passada usa a altura do chão no ponto atingido
    t = d.y < -1e-4 ? Math.max(0, (g - p.y) / d.y) : Infinity;
    if (!(t * hl <= max)) t = hl > 1e-6 ? max / hl : 0;
    g = w?.heightAt?.(p.x + d.x * t, p.z + d.z * t) ?? g;
  }
  _fo.x = p.x + d.x * t; _fo.y = g; _fo.z = p.z + d.z * t;
  return _fo;
}

// segundos de simulação entre o quadro `f` do worker e agora (f.ts e life.clk no mesmo relógio, o da simulação)
const extOf = (f) => Math.min(0.5, Math.max(0, Math.min(0.3, life.clk - f.ts) * TP.timeScale));

/** UM relógio só, avançado UMA vez por quadro, no começo dele (app.js), antes da câmera que segue o veículo e do
 *  desenho: os dois leem o mesmo instante. `clk` anda exatamente o tempo que vai para a simulação (o dt do quadro,
 *  já limitado pela página; nada com o veículo seguido esperando o mapa). Medir pelo relógio real fazia o veículo
 *  ir além do que a simulação andou num quadro lento e voltar; avançar só no meio do quadro deixava a câmera um
 *  quadro atrás do veículo, e ele tremia na tela. */
export function trafficFrame(dt) {
  if (!life.kinds.size) return;
  const add = life.wait ? 0 : Math.min(dt, 1 - life.acc);
  life.clk += add; life.acc += add;
}

function tick(kind, ctx, dt) {
  if (kind !== KINDS.find((k) => life.kinds.has(k))) return; // um passo por quadro, puxado pelo primeiro item ligado
  const world = ctx.world;
  if (world.K == null) return;
  const ok = world.lng0 + ',' + world.lat0;
  if (ok !== life.originKey) { // cenário novo: outra cidade, outras regras
    life.originKey = ok; life.region = regionOf(world.lat0, world.lng0); life.sent.clear(); life.furnMsg = null; life.stats = null; life.sel = null; life.syncT = 0; if (life.frame) { life.spare.push(life.frame.bufs); life.frame = null; }
    for (const p of ORDER) if (life[p]) { life[p].dispose(); life[p] = null; }
    post({ type: 'origin', lat: world.lat0, lng: world.lng0 });
    if (life.trip?.sent) life.trip = null; // a viagem era do cenário anterior
  }
  if (life.trip && !life.trip.sent) { const tr = life.trip; tr.sent = true; tripLine(tr, world); post({ type: 'trip', pts: tr.xz, vt: tr.vt }); }
  const scene = ctx.scene, on = (p) => life.parts.has(p);
  if (on('veh') && !life.veh) life.veh = new VehView(scene, life.region);
  if (on('furn') && !life.furn) { life.furn = new FurnView(scene, life.region); if (life.furnMsg) life.furn.load(life.furnMsg); }
  if (on('trains') && !life.trains) life.trains = new TrainView(scene);
  // caminho do veículo escolhido: só com a depuração ligada (desligou: solta o veículo)
  const dbg = debugOn() && !life.hideDbg; // o clique escolhe o veículo sempre (seguir, câmera); o caminho desenhado é só da depuração
  if (life.sel && dbg && !life.path) life.path = new PathView(scene);
  life.path?.set(dbg ? life.sel : null);
  if ((life.syncT -= dt) <= 0) { life.syncT = 0.4; world.hot = routeHot(); syncChunks(world, viewFocus(ctx)); life.wait = mapWait(world); } // no tempo real: a rede acompanha a câmera mesmo com a simulação parada
  // desenha TODO quadro da tela, a partir do último quadro do worker adiantado até agora: o movimento fica liso
  // mesmo quando a simulação anda mais devagar que a tela (muitos veículos, rede sendo refeita)
  const f = life.frame; // o relógio deste quadro já andou (trafficFrame, no começo do quadro)
  if (f) { const ext = extOf(f); life.veh?.apply(f, ext); life.trains?.apply(f, ext); }
  if (life.wait) return; // veículo seguido na borda do mapa: tudo parado (o desenho também) até a rede de lá chegar
  if (life.busy) return; // o worker ainda está no passo anterior: o tempo fica para o próximo
  const h = ctx.hour ? ctx.hour() : 12, cam = ctx.camera.position, focus = viewFocus(ctx), sunY = ctx.sunDir ? ctx.sunDir.y : 1;
  const night = Math.min(1, Math.max(0, (0.06 - sunY) / 0.14));
  life.frustum.setFromProjectionMatrix(life.pm.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse));
  life.frustum.planes.forEach((p, i) => { life.planes[i * 4] = p.normal.x; life.planes[i * 4 + 1] = p.normal.y; life.planes[i * 4 + 2] = p.normal.z; life.planes[i * 4 + 3] = p.constant; });
  const b = life.spare.pop() || null; life.busy = true;
  post({ type: 'step', dt: life.acc, ts: life.clk, h, cam: { x: cam.x, y: cam.y, z: cam.z }, focus: { x: focus.x, y: focus.y, z: focus.z }, planes: life.planes, night, bufs: b },
    b ? Object.values(b).map((a) => a.buffer) : []);
  life.acc = 0;
}


// estado inicial de um item novo: o da camada antiga que ele substitui, se o navegador tiver guardado
let old = {};
try { old = JSON.parse(localStorage.getItem('mapsgame.layers.v1') || '{}'); } catch { /* sem armazenamento */ }
const mk = (kind, was, name, desc, group = 'Trânsito') => ({ id: 'life-' + kind, group, name, desc, default: old[was] ?? true, enable: (ctx) => enable(kind, ctx), disable: () => disable(kind), update: (ctx, dt) => tick(kind, ctx, dt) });

export const lifeLayers = [
  mk('cars', 'life-veh', 'Carros', 'carros, SUVs, picapes e vans nas faixas, na mão do país; volume pela hora do dia, faróis à noite (precisa de "Ruas realistas")'),
  mk('motos', 'life-veh', 'Motos', 'motos e motoboys, no corredor onde é costume'),
  mk('bus', 'life-veh', 'Ônibus', 'ônibus nas avenidas e nos corredores exclusivos'),
  mk('trucks', 'life-veh', 'Caminhões', 'caminhões e carretas, mais fora do horário de pico'),
  mk('rail', 'life-rail', 'Trens e metrôs', 'trens, metrôs e bondes andando nos trilhos de superfície e elevados (o trecho subterrâneo não aparece)'),
  mk('sig', 'life-furn', 'Semáforos', 'semáforos funcionando nos cruzamentos importantes (desligado, os carros continuam obedecendo o sinal)', 'Sinalização e iluminação'),
  mk('signs', 'life-furn', 'Placas', 'placas de PARE, de preferência e de velocidade do país', 'Sinalização e iluminação'),
  mk('marks', 'life-furn', 'Faixas de pedestres', 'faixas de pedestres e linhas de retenção pintadas no asfalto', 'Sinalização e iluminação'),
];

/** depuração do trânsito por cima do 3D (semáforos ao vivo, PARE, preferência…): ligada pela camada "Mapa das vias" */
export const trafficDebug = { enable: (ctx) => enable('dbg', ctx), disable: () => disable('dbg'), update: (ctx, dt) => tick('dbg', ctx, dt) };

// ------------------------------------------------------------------------------------------------ painel de controle
// O que o painel de trânsito (life/traffic-panel.js) lê e muda. Os valores ficam em TP (guardados no navegador).
export const trafficDefs = TP_DEFS;
export const trafficParams = TP;
export function setTraffic(id, v) {
  const d = TP_DEFS.find((x) => x.id === id); if (!d) return;
  TP[id] = d.type === 'bool' ? !!v : Math.min(d.max, Math.max(d.min, +v));
  try { localStorage.setItem(TP_STORE, JSON.stringify(TP)); } catch { /* sem armazenamento */ }
  post({ type: 'tp', id, v: TP[id] });
  if (d.world && life.ctx) life.ctx.world.setOption('lifeZ', TP.netZ); // blocos refeitos aos poucos com (ou sem) a rede
}
export function resetTraffic() { for (const d of TP_DEFS) setTraffic(d.id, d.def); }
/** tira todos os veículos da rua; a rua enche de novo com as regras de agora */
export function respawnTraffic() { post({ type: 'respawn' }); }
/** escolhido com um clique na depuração: veículo { kind, kmh, blk, wt, ahead, end }, placa { sign, limit, mph, lanes, len, ow, ph } ou null */
/** esconde (sem desligar) os desenhos de depuração do trânsito: caminho do veículo, marcas dos cruzamentos e dos sinais */
export function trafficDebugHide(on) { life.hideDbg = !!on; if (life.furn) life.furn.matDbg.visible = !on; }
/** acompanhando o veículo escolhido (seguindo ou de dentro): o mapa carrega adiantado pelo caminho dele */
export function trafficFollow(on) { life.follow = !!on; if (!on) { life.wait = false; if (life.ctx) life.ctx.world.hot = []; } }
// VIAGEM (origem → destino escolhidos no mapa; app.js). coords = [[lng, lat], ...] do roteador; vt = tipo do veículo.
// O worker põe o veículo no começo do caminho, já escolhido, e ele o segue até o destino.
export function startTrip(coords, vt) { life.trip = { coords, vt, sent: false, seen: false, xz: null, cum: null, offT: 0, reT: 0, busy: false }; }
export function cancelTrip() { life.trip = null; }
function tripLine(tr, world) {
  const n = tr.coords.length, xz = new Float32Array(n * 2), cum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = world.fromLngLat(tr.coords[i][0], tr.coords[i][1]); xz[i * 2] = p.x; xz[i * 2 + 1] = p.z;
    if (i) cum[i] = cum[i - 1] + Math.hypot(p.x - xz[i * 2 - 2], p.z - xz[i * 2 - 1]);
  }
  tr.xz = xz; tr.cum = cum;
}
// a cada quadro do worker: a viagem acabou (chegou, ou o veículo se foi)? Está há tempo longe do caminho (a rua do
// roteador não existe no jogo, ou está fechada nele)? Então pede um caminho novo de onde ele está até o destino.
function tripWatch() {
  const tr = life.trip; if (!tr || !tr.sent) return;
  const info = life.sel?.info, ti = info?.trip, now = performance.now();
  if (!ti) { if (tr.seen) life.trip = null; return; }
  tr.seen = true;
  if (ti.off < 80 || ti.done) { tr.offT = now; return; }
  if (now - tr.offT < 20000 || now - tr.reT < 30000 || tr.busy || !life.ctx) return;
  const world = life.ctx.world, a = world.toLngLat(info.pose[0], info.pose[2]), d = tr.coords[tr.coords.length - 1];
  tr.busy = true; tr.reT = now;
  fetchRoute(a, { lng: d[0], lat: d[1] }).then((r) => {
    if (life.trip !== tr) return;
    tr.coords = r.coords; tripLine(tr, world); post({ type: 'trip', pts: tr.xz, keep: true });
  }).catch((e) => console.warn('[viagem] caminho novo:', e.message)).finally(() => { tr.busy = false; tr.offT = performance.now(); });
}
/** um clique acabou de escolher um veículo (true uma vez só, no quadro em que a escolha chega do worker) */
export function trafficTakePick() { const p = !!life.picked; life.picked = false; return p; }
export function trafficSelected() { return life.sel?.info || null; }
/** caminho do veículo escolhido, para o minimapa: { ahead: [x, z, …] (o que ele já planejou, coordenadas do mundo),
 *  trip: { xz, cum, s } (viagem: a rota inteira e quanto dela já foi andado) ou null; ver: muda a cada quadro do worker } */
export function trafficRoute() {
  const s = life.sel, ti = s?.info?.trip, tr = life.trip; if (!s?.info?.pose) return null;
  const ahead = [], q = s.pts;
  if (q) for (let i = (s.nPast || 0) * 3; i < q.length; i += 3) ahead.push(q[i], q[i + 2]);
  return { ver: s, ahead, trip: ti && tr?.xz ? { xz: tr.xz, cum: tr.cum, s: ti.s } : null };
}
/** onde está agora o veículo escolhido, adiantado como o desenho dele: { x, y, z, yaw, g (rampa), v, L, kind } ou null */
export function trafficSelectedPose() {
  const i = life.sel?.info, p = i?.pose, f = life.frame; if (!p) return null;
  const ext = f ? extOf(f) : 0, d = (p[5] * ext) / Math.hypot(1, p[4]);
  return { x: p[0] + Math.sin(p[3]) * d, y: p[1] + p[4] * d, z: p[2] + Math.cos(p[3]) * d, yaw: p[3], g: p[4], v: p[5], L: p[6], kind: i.kind };
}
/** números do último quadro do worker */
export function trafficStats() {
  const s = life.stats;
  if (s && life.veh) return s;
  return { ...(s || { trains: 0, rails: 0, edges: 0, nodes: 0, signals: 0, region: life.region?.id || '', mph: !!life.region?.mph, target: 0, drawn: 0, kmh: 0, stopped: 0, atSig: 0 }),
    on: false, count: 0, by: { cars: 0, motos: 0, bus: 0, trucks: 0 } };
}
if (typeof window !== 'undefined') window.life = life; // depuração no console

