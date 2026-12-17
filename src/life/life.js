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
import { parkedPick, parkedBoxes, parkedObsKey, parkedTake } from './parked.js';
import { soundEnable, soundDisable, soundFrame, soundVolume } from './sound.js';
import { atmo, VL_MAX, SLP } from '../layers/atmosphere.js';
import { SH_W, SH_L, MAXV, MAXC, TP_DEFS, tpDefaults, regionOf, VTYPES, RAILT, RAIL_KEYS, LAMP, GB as GB0 } from './common.js';

const TP_STORE = 'mapsgame.traffic.v1';
const TP = tpDefaults();
try {
  const sv = JSON.parse(globalThis.localStorage?.getItem(TP_STORE) || '{}');
  for (const d of TP_DEFS) if (typeof sv[d.id] === typeof d.def) TP[d.id] = d.type === 'bool' ? sv[d.id] : Math.min(d.max, Math.max(d.min, sv[d.id]));
} catch { /* sem armazenamento */ }
// luzes (grupo "Luzes dos veículos"): o que não passa por VehView.lights vai direto para os uniforms
const GLOW_MATS = new Set();
function applyLights() {
  atmo.uPaint.value = TP.paint; SLP.I = TP.slI; SLP.near = TP.slNear;
  for (const m of GLOW_MATS) { m.uniforms.uHK.value = TP.haloK; m.uniforms.uHF.value = TP.haloFar; m.uniforms.uHV.value = TP.vlVar; m.uniforms.uHT.value = TP.vlTone; }
}
applyLights();

// ------------------------------------------------------------------------------------------------ malhas
// vetores crus (de GB, aqui ou do worker) → geometria do three
function toGeo(a) {
  const g = new THREE.BufferGeometry(); if (!a) return g;
  g.setAttribute('position', new THREE.BufferAttribute(a.p, 3)); g.setAttribute('normal', new THREE.BufferAttribute(a.n, 3)); g.setAttribute('color', new THREE.BufferAttribute(a.c, 3));
  if (a.u) g.setAttribute('uv', new THREE.BufferAttribute(a.u, 2));
  return g;
}
// RODA: pneu (banda e flancos), aro rebaixado com 5 raios e calota — os raios mostram o giro. `cx` = meio da roda
// no eixo x; a face de fora é a que aponta para longe do veículo (na moto, as duas).
const TAU = Math.PI * 2, RIM = [0.42, 0.43, 0.45], RIM_H = [0.6, 0.6, 0.58], WELL = [0.03, 0.03, 0.035];
function rimWheel(g, cx, cy, cz, r, hw, col) {
  const N = 12, wall = [col[0] + 0.03, col[1] + 0.03, col[2] + 0.035], rim = r >= 0.45 ? RIM_H : RIM, rr = r * 0.64, at = (x, a, q) => [x, cy + Math.cos(a) * q, cz + Math.sin(a) * q];
  for (let i = 0; i < N; i++) {
    const a0 = (i / N) * TAU, a1 = ((i + 1) / N) * TAU, am = (a0 + a1) / 2, o = [0, Math.cos(am), Math.sin(am)];
    g.quad(at(cx - hw, a0, r), at(cx + hw, a0, r), at(cx + hw, a1, r), at(cx - hw, a1, r), o, col);                     // banda
    for (const s of cx ? [Math.sign(cx)] : [-1, 1]) {
      const xo = cx + s * hw, xr = cx + s * (hw - 0.04);
      g.quad(at(xo, a0, r), at(xo, a1, r), at(xo, a1, rr), at(xo, a0, rr), [s, 0, 0], wall);                         // flanco
      g.quad(at(xo, a0, rr), at(xo, a1, rr), at(xr, a1, rr), at(xr, a0, rr), [0, -o[1], -o[2]], rim);                 // borda do aro
      g.quad(at(xr, a0, rr), at(xr, a1, rr), at(xr, a1, 0), at(xr, a0, 0), [s, 0, 0], WELL);                          // fundo do aro
    }
    if (cx) { const xi = cx - Math.sign(cx) * hw; g.quad(at(xi, a0, r), at(xi, a1, r), at(xi, a1, 0), at(xi, a0, 0), [-Math.sign(cx), 0, 0], wall); }   // lado de dentro
  }
  for (const s of cx ? [Math.sign(cx)] : [-1, 1]) {
    const xs = cx + s * (hw - 0.03), w0 = r * 0.1, w1 = r * 0.07;
    for (let k = 0; k < 5; k++) {                                                                                       // raios
      const a = (k / 5) * TAU, u = [0, Math.cos(a), Math.sin(a)], n = [0, -u[2], u[1]];
      const P = (q, w, sd) => [xs, cy + u[1] * q + n[1] * w * sd, cz + u[2] * q + n[2] * w * sd];
      g.quad(P(r * 0.12, w0, -1), P(r * 0.12, w0, 1), P(rr, w1, 1), P(rr, w1, -1), [s, 0, 0], rim);
    }
    const c = r * 0.15, xc = xs + s * 0.005;                                                                             // calota
    g.quad([xc, cy - c, cz - c], [xc, cy + c, cz - c], [xc, cy + c, cz + c], [xc, cy - c, cz + c], [s, 0, 0], rim);
  }
}
// Com WSINK ligado (veículos da simulação) as rodas de pneu vão para a malha de rodas, que gira e esterça; sem ele
// (estacionados) ficam paradas junto dos detalhes.
let WSINK = null, WREC = null;   // WREC: onde ficam os pneus (meio, raio, meia largura), para a sombra de cada roda
class GB extends GB0 {
  build() { return toGeo(this.arrays()); }
  wheel(cx, cy, cz, r, hw, col) { if (col === TIRE && WREC) WREC.push([cx, cy, cz, r, hw]); if (col !== TIRE) super.wheel(cx, cy, cz, r, hw, col); else if (WSINK) WSINK.wheel(cx, cy, cz, r, hw, col); else rimWheel(this, cx, cy, cz, r, hw, col); }
}
// malha das rodas: cada vértice sabe o meio da sua roda (aHub.xyz) e se ela esterça (aHub.w = 1: o eixo da frente)
class WheelGB extends GB0 {
  constructor() { super(); this.h = []; }
  wheel(cx, cy, cz, r, hw, col) { const n0 = this.p.length / 3; rimWheel(this, cx, cy, cz, r, hw, col); for (let i = n0; i < this.p.length / 3; i++) this.h.push(cx, cy, cz, 0); }
  build(dz, steer) {
    const a = this.arrays(), H = new Float32Array(this.h); if (!a) return null;
    let zf = -Infinity; for (let i = 2; i < H.length; i += 4) zf = Math.max(zf, H[i]);
    for (let i = 0; i < H.length; i += 4) { H[i + 3] = steer && H[i + 2] > zf - 0.3 ? 1 : 0; H[i + 2] += dz; }
    for (let i = 2; i < a.p.length; i += 3) a.p[i] += dz;
    const g = toGeo(a); g.setAttribute('aHub', new THREE.BufferAttribute(H, 4)); return g;
  }
}
// geometria de um tipo com as rodas à parte: [pintura, detalhes, (chassi)] e .wheels
function split(fn, dz = 0, steer = true) {
  WSINK = new WheelGB(); LSINK = new LightGB(); WREC = [];
  try {
    const out = fn(); out.wheels = WSINK.build(dz, steer); out.glow = LSINK.build(dz);
    out.wsh = wheelShadowGeo(WREC.map(([x, y, z, r, hw]) => [x, y, z + dz, r, hw])); return out;
  } finally { WSINK = null; LSINK = null; WREC = null; }
}

const WHITE = [1, 1, 1], TRIM = [0.3, 0.3, 0.31], GLASS = [0.05, 0.065, 0.085], TIRE = [0.02, 0.02, 0.022], DARK = [0.035, 0.035, 0.04];
const LAMP_F = [0.92, 0.9, 0.78], LAMP_R = [0.55, 0.03, 0.02], CARGO = [0.72, 0.72, 0.7];

// LUZES: cada lâmpada é uma caixa nos detalhes (a lente) e, com LSINK ligado (veículos da simulação), um quadrado na
// malha aditiva das luzes logo à frente da lente, com o tipo dela (aK): 0 farol, 1 lanterna (e freio), 2 brake-light
// alto (só freio), 3 seta do lado +x (esquerda do veículo), 4 seta do lado −x, 5 e 6 a seta lateral (repetidor no
// para-lama, mais fraca) do lado +x e −x. O shader acende cada uma pelo estado
// do veículo (aL: seta e freio, do worker) e pela noite. O facho no chão é luz de verdade (atmosphere.js, VehView.lights).
const AMBER = [0.78, 0.42, 0.04], LENS = [LAMP_F, LAMP_R, LAMP_R, AMBER];
const LGLOW = [[3.2, 2.9, 2.2], [1.6, 0.06, 0.03], [1.6, 0.06, 0.03], [2.4, 1.05, 0.05], [2.4, 1.05, 0.05], [0.9, 0.4, 0.02], [0.9, 0.4, 0.02]];
let LSINK = null;
// lente centrada em (x, y, z), meias-medidas hx·hy·hz, virada para sz (+1 frente, −1 trás)
function lamp(d, k, x, y, z, hx, hy, hz, sz) {
  d.box(x, y, z, hx, hy, hz, LENS[k]);
  if (LSINK) LSINK.lamp(k === 3 && x < 0 ? 4 : k, x, y, z + sz * (hz + 0.004), hx, hy, sz);
}
// seta lateral (repetidor): lente estreita no para-lama do lado sx (x = sx · hw, a lateral), centrada em (y, z),
// virada para fora; brilho mais fraco que as setas da frente e de trás e sem facho no chão
function sideLamp(d, sx, hw, y, z) {
  d.box(sx * (hw + 0.006), y, z, 0.006, 0.022, 0.065, AMBER);
  if (LSINK) LSINK.side(sx > 0 ? 5 : 6, sx * (hw + 0.014), y, z, 0.065, 0.022, sx);
}
// HALO de cada lâmpada (farol, lanterna, freio, setas): no plano da própria lente, com o formato dela — um retângulo
// do tamanho da lente, cheio, e em volta uma borda que esmaece em `m` m (cantos arredondados), mais forte de frente
// para ela: a lâmpada parece acesa, não só a luz que ela joga no chão. Montado no shader a partir do meio da lente:
// aHalo = canto (±1, ±1) e meias medidas da lente; aHM = largura da borda (0 = não é halo). Acende com a lente (aK).
const HALO_K = 0.4;
class LightGB extends GB0 {
  constructor() { super(); this.k = []; this.hl = []; this.hm = []; }
  mark(k) {
    const nv = this.p.length / 3;
    while (this.k.length < nv) this.k.push(k); while (this.hl.length < nv * 4) this.hl.push(0); while (this.hm.length < nv) this.hm.push(0);
  }
  lamp(k, x, y, z, hx, hy, sz) {
    this.quad([x - hx, y - hy, z], [x + hx, y - hy, z], [x + hx, y + hy, z], [x - hx, y + hy, z], [0, 0, sz], LGLOW[k]); this.mark(k);
    // só o farol tem o halo grande; lanterna, freio e setas (frente, trás e lateral): borda curta e fraca — quase só a lente acesa
    if (k === 0) this.halo(k, x, y, z + sz * 0.01, hx, hy, 0.12, [0, 0, sz], HALO_K);
    else this.halo(k, x, y, z + sz * 0.01, hx, hy, 0.05, [0, 0, sz], HALO_K * 0.25);
  }
  side(k, x, y, z, hz, hy, sx) {
    this.quad([x, y - hy, z - hz], [x, y - hy, z + hz], [x, y + hy, z + hz], [x, y + hy, z - hz], [sx, 0, 0], LGLOW[k]); this.mark(k);
    this.halo(k, x + sx * 0.01, y, z, hz, hy, 0.05, [sx, 0, 0], HALO_K * 0.25);
  }
  halo(k, x, y, z, hx, hy, m, nn, hk) {
    const C = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];   // o shader desenha dos dois lados
    for (const [cx, cy] of C) {
      this.p.push(x, y, z); this.n.push(nn[0], nn[1], nn[2]); this.c.push(LGLOW[k][0] * hk, LGLOW[k][1] * hk, LGLOW[k][2] * hk);
      if (this.u) this.u.push(0, 0);
      this.hl.push(cx, cy, hx, hy); this.hm.push(m);
    }
    this.mark(k);
  }
  build(dz) {
    const a = this.arrays(); if (!a) return null;
    for (let i = 2; i < a.p.length; i += 3) a.p[i] += dz;
    this.mark(0);
    const g = toGeo(a); g.setAttribute('aK', new THREE.BufferAttribute(new Float32Array(this.k), 1));
    g.setAttribute('aHalo', new THREE.BufferAttribute(new Float32Array(this.hl), 4)); g.setAttribute('aHM', new THREE.BufferAttribute(new Float32Array(this.hm), 1)); return g;
  }
}

// LATARIA COM CAIXA DE RODA: o bloco de baixo da carroceria (largura 2·hw, de y0 a y1, de z0 a z1) com um arco
// recortado em cima de cada eixo (`axles`: z do meio da roda), folga de 5 cm sobre o pneu — sobra curso para a
// suspensão. Dentro do arco: o teto da caixa e a parede do fundo (a `dep` m da lateral), escuros, e o assoalho
// inteiro por baixo também; o resto, na cor.
function archBody(p, hw, y0, y1, z0, z1, wr, axles, dep, col) {
  const ra = wr + 0.05, xi = hw - dep, NA = 10;
  const side = (za, ya, zb, yb) => { for (const s of [-1, 1]) p.quad([s * hw, ya, za], [s * hw, yb, zb], [s * hw, y1, zb], [s * hw, y1, za], [s, 0, 0], col); };
  const under = (za, zb, x, c) => p.quad([-x, y0, za], [x, y0, za], [x, y0, zb], [-x, y0, zb], [0, -1, 0], c);
  let cur = z0;
  for (const zc of [...axles].sort((a, b) => a - b)) {
    const a = zc - ra, b = zc + ra;
    if (a > cur) { side(cur, y0, a, y0); under(cur, a, hw, WELL); }
    const P = []; for (let i = 0; i <= NA; i++) { const t = Math.PI * (1 - i / NA); P.push([zc + ra * Math.cos(t), wr + ra * Math.sin(t)]); }
    for (let i = 0; i < NA; i++) {
      const [za, ya] = P[i], [zb, yb] = P[i + 1], ym = (ya + yb) / 2, zm = (za + zb) / 2;
      side(za, ya, zb, yb);
      for (const s of [-1, 1]) {
        p.quad([s * hw, ya, za], [s * hw, yb, zb], [s * xi, yb, zb], [s * xi, ya, za], [0, wr - ym, zc - zm], WELL);    // teto da caixa
        p.quad([s * xi, y0, za], [s * xi, y0, zb], [s * xi, yb, zb], [s * xi, ya, za], [s, 0, 0], WELL);                // parede do fundo
      }
    }
    if (wr > y0) for (const s of [-1, 1]) {                                                                            // batentes, do arco até embaixo
      p.quad([s * hw, y0, a], [s * xi, y0, a], [s * xi, wr, a], [s * hw, wr, a], [0, 0, 1], WELL);
      p.quad([s * hw, y0, b], [s * xi, y0, b], [s * xi, wr, b], [s * hw, wr, b], [0, 0, -1], WELL);
    }
    under(a, b, xi, WELL);
    cur = b;
  }
  if (z1 > cur) { side(cur, y0, z1, y0); under(cur, z1, hw, WELL); }
  p.quad([-hw, y1, z0], [hw, y1, z0], [hw, y1, z1], [-hw, y1, z1], [0, 1, 0], col);
  for (const [z, o] of [[z0, -1], [z1, 1]]) p.quad([-hw, y0, z], [hw, y0, z], [hw, y1, z], [-hw, y1, z], [0, 0, o], col);
}

// MOLDURA DA CABINE DE VIDRO numa peça só: teto, colunas (A na frente, C atrás, B no meio, opcional) e friso do
// teto são faixas pintadas deitadas na própria superfície do tronco de pirâmide do vidro (GB.frustum), uma pele
// `e` por fora dele. Todas saem do mesmo tronco, então as quinas de uma faixa caem exatamente nas da vizinha (coluna
// A da lateral com a do para-brisa, coluna com o friso, friso com o teto): sem degrau, sem fresta, sem caixa saltada.
// Medidas em m: a/c = [largura na lateral, no vidro da frente/de trás]; b = meia largura da coluna do meio (0 = sem);
// rail = [friso na lateral, na frente/atrás], medido ao longo da face inclinada.
function greenhouse(p, y0, x0, zf0, zb0, y1, x1, zf1, zb1, { a = [0.07, 0.06], c = [0.09, 0.07], b = 0, rail = [0.05, 0.05], col = WHITE } = {}) {
  const e = 0.006;
  x0 += e; x1 += e; zf0 += e; zf1 += e; zb0 -= e; zb1 -= e; y1 += e;
  const k = (y) => (y - y0) / (y1 - y0), xs = (y) => x0 + (x1 - x0) * k(y), zF = (y) => zf0 + (zf1 - zf0) * k(y), zB = (y) => zb0 + (zb1 - zb0) * k(y);
  const SP = (sx, y, z) => [sx * xs(y), y, z], FP = (x, y) => [x, y, zF(y)], BP = (x, y) => [x, y, zB(y)];
  const H = y1 - y0, yS = y1 - rail[0] * H / Math.hypot(H, x0 - x1), yF = y1 - rail[1] * H / Math.hypot(H, zf0 - zf1), yB = y1 - rail[1] * H / Math.hypot(H, zb0 - zb1);
  const ON = [0, 0.3, 1], OB = [0, 0.3, -1];
  for (const sx of [-1, 1]) {
    const OS = [sx, 0.3, 0];
    p.quad(SP(sx, y0, zF(y0)), SP(sx, y1, zF(y1)), SP(sx, y1, zF(y1) - a[0]), SP(sx, y0, zF(y0) - a[0]), OS, col);        // coluna A, lateral
    p.quad(SP(sx, y0, zB(y0)), SP(sx, y1, zB(y1)), SP(sx, y1, zB(y1) + c[0]), SP(sx, y0, zB(y0) + c[0]), OS, col);        // coluna C, lateral
    p.quad(SP(sx, yS, zB(yS)), SP(sx, yS, zF(yS)), SP(sx, y1, zF(y1)), SP(sx, y1, zB(y1)), OS, col);                      // friso do teto, lateral
    if (b) {                                                                                                              // coluna B
      const m0 = (zF(y0) + zB(y0)) / 2, m1 = (zF(y1) + zB(y1)) / 2;
      p.quad(SP(sx, y0, m0 - b), SP(sx, y0, m0 + b), SP(sx, y1, m1 + b), SP(sx, y1, m1 - b), OS, col);
    }
    p.quad(FP(sx * xs(y0), y0), FP(sx * xs(y1), y1), FP(sx * (xs(y1) - a[1]), y1), FP(sx * (xs(y0) - a[1]), y0), ON, col); // coluna A, para-brisa
    p.quad(BP(sx * xs(y0), y0), BP(sx * xs(y1), y1), BP(sx * (xs(y1) - c[1]), y1), BP(sx * (xs(y0) - c[1]), y0), OB, col); // coluna C, vidro de trás
  }
  p.quad(FP(-xs(yF), yF), FP(xs(yF), yF), FP(x1, y1), FP(-x1, y1), ON, col);                                              // friso, frente
  p.quad(BP(-xs(yB), yB), BP(xs(yB), yB), BP(x1, y1), BP(-x1, y1), OB, col);                                              // friso, atrás
  p.quad([-x1, y1, zb1], [x1, y1, zb1], [x1, y1, zf1], [-x1, y1, zf1], [0, 1, 0], col);                                   // teto
}

// RETROVISOR EXTERNO do lado sx: haste preta do pé (na porta ou na coluna A) até a carcaça na cor da lataria, com o
// espelho virado para trás; rep: seta lateral (repetidor) na face de fora da carcaça, piscando com as outras setas
const MIR_H = [0.085, 0.055, 0.045];   // meias medidas da carcaça; o vidro tem 12 mm de borda e fica 6 mm atrás dela
// a carcaça gira MIR_A para dentro (o vidro olha para trás e para o carro): o ângulo médio em que o motorista regula
// os dois espelhos para ver a traseira (do lado dele ~18°, do outro ~29°); por dentro o vidro só se ajusta uns graus
const MIR_A = 23 * Math.PI / 180;
// eixos da carcaça girada, lado sx: x, y, z (z: para a frente; o vidro fica no −z)
const mirAxes = (sx) => { const t = sx * MIR_A, c = Math.cos(t), s = Math.sin(t); return [[c, 0, -s], [0, 1, 0], [s, 0, c]]; };
// pé e centro da carcaça do retrovisor de um carro (lado +x; carGeo e o interior usam a mesma conta)
function mirrorAt({ H, belt, rakeF, L, hood, W, mirror = 'door' }) {
  const zf = L / 2 - hood;
  if (mirror === 'pillar') {   // na coluna A, a 18% da altura do vidro
    const t = 0.18, y = belt + t * (H - 0.006 - belt), z = zf - t * rakeF, x = W / 2 - 0.05 - t * 0.15;
    return { foot: [x - 0.01, y, z - 0.06], c: [x + 0.16, y + 0.04, z - 0.1] };
  }
  return { foot: [W / 2 - 0.02, belt + 0.03, zf - 0.16], c: [W / 2 + 0.13, belt + 0.1, zf - 0.19] };
}
function sideMirror(p, d, sx, foot, c, rep) {
  const [hx, hy, hz] = MIR_H, [ax, ay, az] = mirAxes(sx);
  const at = (u, v, w) => [c[0] + ax[0] * u + az[0] * w, c[1] + v, c[2] + ax[2] * u + az[2] * w];   // ponto local da carcaça
  seg(d, foot, at(-sx * (hx - 0.01), -0.01, 0.01), 0.018, DARK);
  p.box(c[0], c[1], c[2], hx, hy, hz, WHITE, ax, ay, az);                                         // carcaça
  const gl = at(0, 0, -hz - 0.003); d.box(gl[0], gl[1], gl[2], hx - 0.012, hy - 0.012, 0.003, GLASS, ax, ay, az);   // espelho
  if (rep) {
    const a = at(sx * (hx + 0.003), -0.022, 0.008), b = at(sx * (hx + 0.008), -0.022, 0.008);
    d.box(a[0], a[1], a[2], 0.003, 0.012, 0.034, AMBER, ax, ay, az);
    if (LSINK) LSINK.side(sx > 0 ? 5 : 6, b[0], b[1], b[2], 0.034, 0.012, sx);
  }
}

// carro de passeio: carroceria + cabine de vidro; retorna as duas malhas (pintura / detalhes)
// mirror: retrovisor na 'door' (porta, logo atrás do pé da coluna A) ou na 'pillar' (no triângulo da coluna A);
// mrep: com a seta lateral no retrovisor (aí sem a do para-lama)
function carGeo(spec) {
  const { L, W, H, belt, hood, trunk, rakeF, rakeR, clr = 0.22, wr = 0.31, mrep = false } = spec, mir = mirrorAt(spec);
  const p = new GB(), d = new GB(), zf = L / 2 - hood, zb = -L / 2 + trunk;
  archBody(p, W / 2, clr, belt, -L / 2, L / 2, wr, [L / 2 - 0.82, -(L / 2 - 0.82)], 0.32, WHITE);
  const yt = H - 0.006;   // topo do vidro: o teto (pele de 6 mm por fora) fica na altura H
  d.frustum(belt, W / 2 - 0.05, zf, zb, yt, W / 2 - 0.2, zf - rakeF, zb + rakeR, GLASS);
  greenhouse(p, belt, W / 2 - 0.05, zf, zb, yt, W / 2 - 0.2, zf - rakeF, zb + rakeR, { b: 0.045 });
  const ch = yt - belt;
  for (const sx of [-1, 1]) {
    lamp(d, 0, sx * (W / 2 - 0.34), belt - 0.16, L / 2, 0.18, 0.08, 0.02, 1);           // farol
    lamp(d, 3, sx * (W / 2 - 0.09), belt - 0.16, L / 2, 0.06, 0.06, 0.02, 1);           // seta da frente, no canto
    lamp(d, 1, sx * (W / 2 - 0.26), belt - 0.13, -L / 2, 0.2, 0.06, 0.02, -1);          // lanterna e freio
    lamp(d, 3, sx * (W / 2 - 0.26), belt - 0.235, -L / 2, 0.2, 0.035, 0.02, -1);        // seta de trás, embaixo dela
    if (!mrep) sideLamp(d, sx, W / 2, belt - 0.1, L / 2 - 0.82 - wr - 0.26);             // seta lateral, atrás da roda da frente
    sideMirror(p, d, sx, [sx * mir.foot[0], mir.foot[1], mir.foot[2]], [sx * mir.c[0], mir.c[1], mir.c[2]], mrep);
    for (const sz of [-1, 1]) d.wheel(sx * (W / 2 - 0.09), wr, sz * (L / 2 - 0.82), wr, 0.11, TIRE);
  }
  d.box(0, clr + 0.12, L / 2, W / 2 - 0.04, 0.1, 0.03, TRIM); d.box(0, clr + 0.12, -L / 2, W / 2 - 0.04, 0.1, 0.03, TRIM);
  d.box(0, belt - 0.17, L / 2, W / 2 - 0.55, 0.06, 0.025, DARK);
  lamp(d, 2, 0, H - 0.075, zb + rakeR - 0.02, 0.17, 0.025, 0.02, -1);                  // brake-light: no alto do vidro de trás
  return [p.build(), d.build()];
}
function vanGeo(L, W, H) {
  const p = new GB(), d = new GB(), cab = 1.25;
  archBody(p, W / 2, 0.25, 1.05, -L / 2, L / 2, 0.34, [L / 2 - 0.95, -(L / 2 - 0.95)], 0.33, WHITE);
  p.box(0, (1.05 + H) / 2, -cab / 2, W / 2, (H - 1.05) / 2, (L - cab) / 2, WHITE);
  d.frustum(1.05, W / 2 - 0.03, L / 2 - 0.12, L / 2 - cab, H - 0.04, W / 2 - 0.12, L / 2 - 0.75, L / 2 - cab, GLASS);
  greenhouse(p, 1.05, W / 2 - 0.03, L / 2 - 0.12, L / 2 - cab, H - 0.04, W / 2 - 0.12, L / 2 - 0.75, L / 2 - cab, { a: [0.08, 0.07], c: [0.12, 0.12] });
  for (const sx of [-1, 1]) {
    lamp(d, 0, sx * (W / 2 - 0.32), 0.82, L / 2, 0.18, 0.09, 0.02, 1); lamp(d, 3, sx * (W / 2 - 0.08), 0.82, L / 2, 0.05, 0.07, 0.02, 1);
    lamp(d, 1, sx * (W / 2 - 0.14), 1.12, -L / 2, 0.09, 0.2, 0.02, -1); lamp(d, 3, sx * (W / 2 - 0.14), 0.83, -L / 2, 0.09, 0.07, 0.02, -1);
    sideLamp(d, sx, W / 2, 0.9, L / 2 - 0.95 - 0.34 - 0.26);                                // seta lateral, atrás da roda da frente
    for (const sz of [-1, 1]) d.wheel(sx * (W / 2 - 0.09), 0.34, sz * (L / 2 - 0.95), 0.34, 0.12, TIRE);
  }
  d.box(0, 0.36, L / 2, W / 2 - 0.03, 0.1, 0.03, TRIM); d.box(0, 0.36, -L / 2, W / 2 - 0.03, 0.1, 0.03, TRIM);
  lamp(d, 2, 0, H - 0.08, -L / 2, 0.2, 0.03, 0.02, -1);                                 // brake-light alto
  return [p.build(), d.build()];
}
function busGeo(L, W) {
  const p = new GB(), d = new GB(), H = 3.15;
  archBody(p, W / 2, 0.38, H, -L / 2, L / 2, 0.5, [L / 2 - 2.4, -L / 2 + 3.2], 0.4, WHITE);
  for (const sx of [-1, 1]) {
    d.box(sx * (W / 2 + 0.012), 1.95, -0.2, 0.012, 0.45, L / 2 - 0.9, GLASS);          // janelas laterais
    for (let k = 0; k < 9; k++) p.box(sx * (W / 2 + 0.02), 1.95, -L / 2 + 1.0 + k * ((L - 2.2) / 8), 0.012, 0.45, 0.05, WHITE);
    lamp(d, 0, sx * (W / 2 - 0.37), 0.75, L / 2 + 0.012, 0.2, 0.1, 0.012, 1); lamp(d, 3, sx * (W / 2 - 0.08), 0.75, L / 2 + 0.012, 0.06, 0.1, 0.012, 1);
    lamp(d, 1, sx * (W / 2 - 0.25), 0.9, -L / 2 - 0.012, 0.14, 0.2, 0.012, -1); lamp(d, 3, sx * (W / 2 - 0.25), 1.22, -L / 2 - 0.012, 0.14, 0.08, 0.012, -1);
    for (const z of [L / 2 - 2.4, -L / 2 + 3.2]) d.wheel(sx * (W / 2 - 0.1), 0.5, z, 0.5, 0.15, TIRE);
  }
  d.box(0, 2.0, L / 2 + 0.012, W / 2 - 0.12, 0.62, 0.012, GLASS);                       // para-brisa
  d.box(0, 2.84, L / 2 + 0.014, W / 2 - 0.35, 0.14, 0.012, [0.9, 0.55, 0.08]);          // letreiro
  d.box(0, 2.1, -L / 2 - 0.012, W / 2 - 0.2, 0.4, 0.012, GLASS);
  lamp(d, 2, 0, 2.75, -L / 2 - 0.012, 0.3, 0.04, 0.012, -1);                             // brake-light alto
  d.box(0, 0.48, L / 2 + 0.01, W / 2, 0.13, 0.03, TRIM); d.box(0, 0.48, -L / 2 - 0.01, W / 2, 0.13, 0.03, TRIM);
  d.box(0, H + 0.1, -1.5, 0.7, 0.1, 1.2, [0.55, 0.55, 0.56]);                            // ar-condicionado
  return [p.build(), d.build()];
}
// ônibus de dois andares (Reino Unido e Irlanda): ~4,4 m de altura, duas faixas de janelas, letreiro entre os andares
function deckerGeo(L, W) {
  const p = new GB(), d = new GB(), H = 4.35, y1 = 1.75, y2 = 3.5, nP = 8;
  archBody(p, W / 2, 0.35, H, -L / 2, L / 2, 0.5, [L / 2 - 2.3, -L / 2 + 3.0], 0.4, WHITE);
  for (const sx of [-1, 1]) {
    d.box(sx * (W / 2 + 0.012), y1, -0.3, 0.012, 0.42, L / 2 - 1.2, GLASS);             // janelas de baixo (atrás da porta)
    d.box(sx * (W / 2 + 0.012), y2, 0, 0.012, 0.4, L / 2 - 0.35, GLASS);                // janelas de cima
    for (let k = 0; k <= nP; k++) {                                                    // colunas dos dois andares
      const z = -L / 2 + 0.6 + k * ((L - 1.2) / nP);
      p.box(sx * (W / 2 + 0.02), y2, z, 0.012, 0.4, 0.05, WHITE);
      if (z < L / 2 - 1.5) p.box(sx * (W / 2 + 0.02), y1, z, 0.012, 0.42, 0.05, WHITE);
    }
    lamp(d, 0, sx * (W / 2 - 0.37), 0.72, L / 2 + 0.012, 0.2, 0.1, 0.012, 1); lamp(d, 3, sx * (W / 2 - 0.08), 0.72, L / 2 + 0.012, 0.06, 0.1, 0.012, 1);
    lamp(d, 1, sx * (W / 2 - 0.22), 0.95, -L / 2 - 0.012, 0.12, 0.22, 0.012, -1); lamp(d, 3, sx * (W / 2 - 0.22), 1.27, -L / 2 - 0.012, 0.12, 0.07, 0.012, -1);
    for (const z of [L / 2 - 2.3, -L / 2 + 3.0]) d.wheel(sx * (W / 2 - 0.1), 0.5, z, 0.5, 0.15, TIRE);
  }
  // porta da frente do lado da calçada (mão inglesa: à esquerda, que no modelo é +x)
  d.box(W / 2 + 0.014, 1.3, L / 2 - 0.85, 0.012, 0.95, 0.5, GLASS);
  d.box(0, 1.6, L / 2 + 0.012, W / 2 - 0.1, 0.7, 0.012, GLASS);                          // para-brisa
  d.box(0, 2.62, L / 2 + 0.014, W / 2 - 0.3, 0.17, 0.012, [0.9, 0.55, 0.08]);           // letreiro
  d.box(0, y2, L / 2 + 0.012, W / 2 - 0.12, 0.4, 0.012, GLASS);                          // janela da frente, em cima
  d.box(0, y2, -L / 2 - 0.012, W / 2 - 0.3, 0.32, 0.012, GLASS);                         // janela de trás, em cima
  lamp(d, 2, 0, 4.0, -L / 2 - 0.012, 0.3, 0.04, 0.012, -1);                               // brake-light alto
  d.box(0, 1.15, -L / 2 - 0.014, W / 2 - 0.35, 0.35, 0.012, DARK);                       // grade do motor
  d.box(0, 0.45, L / 2 + 0.01, W / 2, 0.12, 0.03, TRIM); d.box(0, 0.45, -L / 2 - 0.01, W / 2, 0.12, 0.03, TRIM);
  return [p.build(), d.build()];
}
function truckGeo(L, W, semi) {
  const p = new GB(), d = new GB(), b = new GB(), cab = semi ? 2.5 : 2.0, zc = L / 2 - cab / 2, top = semi ? 3.9 : 3.3;
  archBody(p, W / 2 - 0.05, 0.5, 2.0, L / 2 - cab, L / 2, 0.5, [L / 2 - (semi ? 1.3 : 1.2)], 0.42, WHITE);          // cabine
  d.frustum(2.0, W / 2 - 0.07, L / 2 - 0.02, L / 2 - cab + 0.15, 2.85, W / 2 - 0.14, L / 2 - 0.3, L / 2 - cab + 0.15, GLASS);
  greenhouse(p, 2.0, W / 2 - 0.07, L / 2 - 0.02, L / 2 - cab + 0.15, 2.85, W / 2 - 0.14, L / 2 - 0.3, L / 2 - cab + 0.15, { a: [0.1, 0.09], c: [0.2, 0.2], rail: [0.07, 0.07] });
  const zr = -L / 2, zfBox = L / 2 - cab - (semi ? 0.9 : 0.25);
  // baú e chassi: peça à parte, sem a cor da cabine e desenhada a qualquer distância (o resto dos detalhes só de perto)
  b.box(0, (1.15 + top) / 2, (zr + zfBox) / 2, W / 2, (top - 1.15) / 2, (zfBox - zr) / 2, CARGO); // baú
  b.box(0, 0.85, (zr + zfBox) / 2 + 0.3, W / 2 - 0.35, 0.3, (zfBox - zr) / 2 + 0.3, DARK);         // chassi
  const axles = semi ? [L / 2 - 1.3, L / 2 - 4.0, L / 2 - 5.2, -L / 2 + 3.4, -L / 2 + 2.2, -L / 2 + 1.0] : [L / 2 - 1.2, -L / 2 + 2.6, -L / 2 + 1.5];
  for (const sx of [-1, 1]) {
    lamp(d, 0, sx * (W / 2 - 0.37), 0.8, L / 2 + 0.012, 0.18, 0.1, 0.012, 1); lamp(d, 3, sx * (W / 2 - 0.09), 0.8, L / 2 + 0.012, 0.06, 0.08, 0.012, 1);
    lamp(d, 1, sx * (W / 2 - 0.25), 1.0, zr - 0.012, 0.18, 0.09, 0.012, -1); lamp(d, 3, sx * (W / 2 - 0.52), 1.0, zr - 0.012, 0.08, 0.09, 0.012, -1);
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
      lamp(d, 1, sx * (W / 2 - 0.25), 1.0, zr - 0.012, 0.18, 0.09, 0.012, -1); lamp(d, 3, sx * (W / 2 - 0.52), 1.0, zr - 0.012, 0.08, 0.09, 0.012, -1);
      d.box(sx * (W / 2 - 0.5), 0.45, zfBox - 2.6, 0.06, 0.45, 0.06, DARK);                           // pés de apoio
      for (const z of [zr + 3.4, zr + 2.2, zr + 1.0]) d.wheel(sx * (W / 2 - 0.12), 0.5, z, 0.5, 0.17, TIRE);
    }
    d.box(0, 0.5, zr - 0.01, W / 2 - 0.1, 0.07, 0.03, TRIM);                                          // para-choque
  } else {
    archBody(p, W / 2 - 0.05, 0.5, 2.0, zf - cab, zf, 0.5, [zf - 1.3], 0.42, WHITE);                     // cabine
    d.frustum(2.0, W / 2 - 0.07, zf - 0.02, zf - cab + 0.15, 2.85, W / 2 - 0.14, zf - 0.3, zf - cab + 0.15, GLASS);
    greenhouse(p, 2.0, W / 2 - 0.07, zf - 0.02, zf - cab + 0.15, 2.85, W / 2 - 0.14, zf - 0.3, zf - cab + 0.15, { a: [0.1, 0.09], c: [0.2, 0.2], rail: [0.07, 0.07] });
    b.box(0, 0.8, (zf + kp - 1.3) / 2, W / 2 - 0.35, 0.25, (zf - kp + 1.3) / 2, DARK);                // chassi, até atrás dos eixos
    b.box(0, 1.08, kp, 0.5, 0.04, 0.5, DARK);                                                         // quinta roda
    for (const sx of [-1, 1]) {
      lamp(d, 0, sx * (W / 2 - 0.37), 0.8, zf + 0.012, 0.18, 0.1, 0.012, 1); lamp(d, 3, sx * (W / 2 - 0.09), 0.8, zf + 0.012, 0.06, 0.08, 0.012, 1);
      for (const z of [zf - 1.3, kp + 0.6, kp - 0.6]) d.wheel(sx * (W / 2 - 0.12), 0.5, z, 0.5, 0.17, TIRE);
    }
    d.box(0, 0.55, zf + 0.01, W / 2 - 0.05, 0.15, 0.03, TRIM);
    d.box(0, 1.1, zf + 0.012, W / 2 - 0.6, 0.22, 0.012, DARK);
  }
  const out = [p.build().translate(0, 0, -kp), d.build().translate(0, 0, -kp)];
  if (!trailer) out.push(b.build().translate(0, 0, -kp));
  return out;
}
// barra de seção quadrada (meia-espessura r) de a até b — garfo, guidão, braços e pernas do piloto
function seg(g, a, b, r, col) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz), ay = [dx / l, dy / l, dz / l];
  let ax = Math.abs(ay[0]) < 0.9 ? [0, ay[2], -ay[1]] : [-ay[2], 0, ay[0]];             // ⟂ a ay
  const al = Math.hypot(ax[0], ax[1], ax[2]); ax = [ax[0] / al, ax[1] / al, ax[2] / al];
  const az = [ax[1] * ay[2] - ax[2] * ay[1], ax[2] * ay[0] - ax[0] * ay[2], ax[0] * ay[1] - ax[1] * ay[0]];
  g.box((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, r, l / 2 + r * 0.5, r, col, ax, ay, az);
}
// MOTO com piloto: garfo inclinado do eixo da frente à mesa; guidão com as manoplas abertas e um pouco para trás;
// braços em duas partes (ombro → cotovelo um pouco aberto → mão na manopla); pernas do banco ao joelho, encostado
// no tanque, e daí à pedaleira
function motoGeo(bag) {
  const p = new GB(), d = new GB(), JK = [0.06, 0.065, 0.08], PN = [0.05, 0.06, 0.1], BK = [0.02, 0.02, 0.02], MT = [0.45, 0.46, 0.48];
  d.wheel(0, 0.3, 0.68, 0.3, 0.06, TIRE); d.wheel(0, 0.3, -0.66, 0.3, 0.07, TIRE);
  d.box(0, 0.5, -0.02, 0.11, 0.17, 0.5, DARK);                      // motor e quadro
  p.box(0, 0.78, 0.2, 0.14, 0.1, 0.27, WHITE);                      // tanque
  d.box(0, 0.75, -0.35, 0.13, 0.05, 0.32, BK);                      // banco
  p.box(0, 0.62, 0.68, 0.06, 0.015, 0.2, WHITE);                    // para-lama da frente
  for (const sx of [-1, 1]) seg(d, [sx * 0.075, 0.3, 0.68], [sx * 0.075, 0.95, 0.47], 0.02, MT);   // garfo
  d.box(0, 0.95, 0.47, 0.1, 0.025, 0.04, DARK);                     // mesa do guidão
  d.box(0, 0.83, 0.62, 0.08, 0.08, 0.06, DARK);                     // carcaça do farol
  lamp(d, 0, 0, 0.83, 0.68, 0.065, 0.065, 0.02, 1); lamp(d, 1, 0, 0.72, -0.72, 0.06, 0.04, 0.02, -1);
  for (const sx of [-1, 1]) {
    seg(d, [sx * 0.05, 0.96, 0.47], [sx * 0.26, 0.99, 0.43], 0.013, MT);               // guidão
    seg(d, [sx * 0.25, 0.99, 0.432], [sx * 0.34, 0.995, 0.415], 0.02, BK);             // manopla
    seg(d, [sx * 0.2, 0.98, 0.45], [sx * 0.24, 1.14, 0.42], 0.007, MT);                // haste do retrovisor
    d.box(sx * 0.25, 1.15, 0.42, 0.05, 0.03, 0.008, DARK);                             // retrovisor
    lamp(d, 3, sx * 0.13, 0.83, 0.62, 0.03, 0.022, 0.025, 1); lamp(d, 3, sx * 0.14, 0.72, -0.7, 0.03, 0.022, 0.02, -1);   // setas
    d.box(sx * 0.2, 0.42, 0.02, 0.06, 0.012, 0.025, MT);                               // pedaleira
  }
  d.box(0, 1.12, -0.12, 0.2, 0.3, 0.13, JK, [1, 0, 0], [0, 0.94, 0.34], [0, -0.34, 0.94]); // piloto inclinado
  for (const sx of [-1, 1]) {
    const hip = [sx * 0.13, 0.86, -0.2], knee = [sx * 0.2, 0.84, 0.2], foot = [sx * 0.2, 0.46, 0.03];
    seg(d, hip, knee, 0.075, PN); seg(d, knee, foot, 0.06, PN);                        // coxa e canela
    d.box(sx * 0.2, 0.44, 0.07, 0.05, 0.05, 0.11, BK);                                 // bota na pedaleira
    const sh = [sx * 0.19, 1.34, -0.03], el = [sx * 0.29, 1.13, 0.16], hd = [sx * 0.3, 1.0, 0.43];
    seg(d, sh, el, 0.048, JK); seg(d, el, hd, 0.042, JK);                              // braço e antebraço
    d.box(hd[0], hd[1], hd[2], 0.035, 0.035, 0.045, BK);                               // luva na manopla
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
// Com `st` = 4, o 4º número é o giro do rumo (rad/s): o veículo anda em ARCO — gira os eixos dele em torno da vertical
// por ω·ext e anda pela corda (a velocidade girada de metade disso) —, senão a cada quadro novo do worker o carro
// numa curva fechada daria um tranco de lado e de rumo.
function put(attr, mat, vel, o, n, ext, st = 3) {
  const A = attr.array; A.set(mat.subarray(o * 16, (o + n) * 16));
  if (ext > 0) for (let i = 0, v = o * st; i < n; i++, v += st) {
    const q = i * 16, th = st === 4 ? vel[v + 3] * ext : 0;
    if (th > 1e-4 || th < -1e-4) {
      const c = Math.cos(th), s = Math.sin(th), ch = Math.cos(th / 2), sh = Math.sin(th / 2), k = Math.sin(th / 2) / (th / 2);
      for (let j = 0; j <= 8; j += 4) { const x = A[q + j], z = A[q + j + 2]; A[q + j] = x * c + z * s; A[q + j + 2] = z * c - x * s; }
      const dx = vel[v] * ext * k, dz = vel[v + 2] * ext * k;
      A[q + 12] += dx * ch + dz * sh; A[q + 13] += vel[v + 1] * ext; A[q + 14] += dz * ch - dx * sh;
    } else { A[q + 12] += vel[v] * ext; A[q + 13] += vel[v + 1] * ext; A[q + 14] += vel[v + 2] * ext; }
  }
  attr.clearUpdateRanges(); attr.addUpdateRange(0, n * 16); attr.needsUpdate = true;
}

// ------------------------------------------------------------------------------------------------ veículos (desenho)
const KP = VTYPES.find((t) => t.id === 'semi').kp;
const CARS = {
  hatch: { L: 3.9, W: 1.72, H: 1.5, belt: 0.88, hood: 0.95, trunk: 0.12, rakeF: 0.55, rakeR: 0.25, mirror: 'pillar' },
  sedan: { L: 4.5, W: 1.78, H: 1.45, belt: 0.86, hood: 1.15, trunk: 0.95, rakeF: 0.6, rakeR: 0.5, mirror: 'door', mrep: true },
  suv: { L: 4.6, W: 1.86, H: 1.72, belt: 1.0, hood: 1.1, trunk: 0.12, rakeF: 0.5, rakeR: 0.2, clr: 0.28, wr: 0.36, mirror: 'pillar', mrep: true },
  pickup: { L: 5.2, W: 1.9, H: 1.78, belt: 1.02, hood: 1.25, trunk: 1.75, rakeF: 0.45, rakeR: 0.08, clr: 0.3, wr: 0.38, mirror: 'door' },
};
/** o vidro do retrovisor externo do lado +x do modelo, como está desenhado: centro e meias medidas (virado para −z),
 *  ou null se o modelo não tem retrovisor. O interior (cockpit.js) põe o reflexo exatamente ali. */
export function vehicleMirror(id) {
  if (CARS[id]) {   // centro do vidro (lado +x) e a normal dele (a da carcaça: para trás e para dentro)
    const { c } = mirrorAt(CARS[id]), [hx, hy, hz] = MIR_H, [, , az] = mirAxes(1), w = hz + 0.006;
    return { x: c[0] - az[0] * w, y: c[1], z: c[2] - az[2] * w, hw: hx - 0.012, hh: hy - 0.012, depth: 2 * hz, nx: -az[0], nz: -az[2] };
  }
  if (id === 'moto' || id === 'motobox') return { x: 0.25, y: 1.15, z: 0.42 - 0.009, hw: 0.044, hh: 0.024, depth: 0.016 };
  return null;
}
const GEO = {
  hatch: () => carGeo(CARS.hatch),
  sedan: () => carGeo(CARS.sedan),
  suv: () => carGeo(CARS.suv),
  pickup: () => carGeo(CARS.pickup),
  van: () => vanGeo(5.0, 1.95, 2.15),
  bus: () => busGeo(12, 2.55),
  truck: () => truckGeo(7.6, 2.4, false),
  semi: () => semiGeo(false, KP),
  trailer: () => semiGeo(true, KP),
  moto: () => motoGeo(false),
  motobox: () => motoGeo(true),
};

// veículos da simulação: as mesmas malhas, com as rodas à parte (giram e esterçam); na carreta a origem é o pino
const splitGeo = (id, dd) => dd ? split(() => deckerGeo(12, 2.55)) : id === 'semi' || id === 'trailer' ? split(GEO[id], -KP, id === 'semi') : split(GEO[id]);
/** malhas [pintura, detalhes] de um tipo de veículo (id de VTYPES) e a textura da sombra: carros estacionados (parked.js) */
export function vehicleGeo(id) {
  WREC = [];
  try { const g = GEO[id](); g.wsh = wheelShadowGeo(WREC); return g; } finally { WREC = null; }
}
// SOMBRA DE CONTATO DE CADA RODA: um retângulo (a mesma textura da sombra do veículo) embaixo de cada pneu, no chão
// do modelo, desenhado com a matriz do próprio veículo — a do veículo inteiro fica por baixo e as duas se multiplicam.
function wheelShadowGeo(spots) {
  if (!spots.length) return null;
  const P = [], U = [], I = [];
  for (const [x, y, z, r, hw] of spots) {
    const a = hw * 2.0, b = r * 1.0,   // quadro maior que o pneu: a borda borrada (SH_WHEEL_C) passa dele
      h = y - r + 0.05, n = P.length / 3;
    P.push(x - a, h, z - b, x + a, h, z - b, x + a, h, z + b, x - a, h, z + b);
    U.push(0, 0, 1, 0, 1, 1, 0, 1);
    I.push(n, n + 2, n + 1, n, n + 3, n + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); g.setIndex(I);
  return g;
}
// SOMBRA DE CONTATO embaixo do veículo: retângulo com a planta dele (a malha é escalada para SH_W × largura e
// SH_L × comprimento, em sim.js e parked.js). Miolo escuro até SH_C da meia medida e borda macia até a beira
// (cantos arredondados pela distância ao retângulo); multiplica o chão (branco = não muda nada).
export function shadowTex(SH_C = 0.82) {   // SH_C: até onde vai o miolo escuro (fração da meia medida)
  const N = 64, cv = document.createElement('canvas'); cv.width = cv.height = N;
  const x = cv.getContext('2d'), im = x.createImageData(N, N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = Math.abs((i + 0.5) / N * 2 - 1), v = Math.abs((j + 0.5) / N * 2 - 1);
    const du = Math.max(0, u - SH_C) / (1 - SH_C), dv = Math.max(0, v - SH_C) / (1 - SH_C);
    const d = Math.min(1, Math.hypot(du, dv)), s = d * d * (3 - 2 * d);
    const m = Math.min(1, Math.max(u, v) / SH_C), core = 95 + 25 * m * m;   // miolo: um pouco mais escuro no meio (120 na beira dele)
    const c = Math.round(core * (1 - s) + 255 * s);
    const k = (j * N + i) * 4; im.data[k] = im.data[k + 1] = im.data[k + 2] = c; im.data[k + 3] = 255;
  }
  x.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
// material das manchas (veículo e rodas, andando e estacionados): multiplica o chão e só existe de dia — some aos
// poucos no pôr do sol junto com o acender das janelas (atmo.uLamp: 0 com o sol acima de ~1°, 1 já escuro)
// k > 1 escurece a mancha sem mexer na beira (branco ** k = branco): as das rodas usam SH_WHEEL_K
export const SH_WHEEL_K = 1.8, SH_WHEEL_C = 0.3;   // rodas: mais escura e mais borrada (miolo pequeno, borda longa)
export function shadowMat(k = 1, core = 0.82) {
  const m = new THREE.MeshBasicMaterial({
    map: shadowTex(core), transparent: true, premultipliedAlpha: true, blending: THREE.MultiplyBlending, depthWrite: false, fog: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  m.onBeforeCompile = (sh, r) => {
    ATMO_HOOK.call(m, sh, r);
    sh.uniforms.uShLamp = atmo.uLamp;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uShLamp;')
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + (k !== 1 ? `diffuseColor.rgb = pow( diffuseColor.rgb, vec3( ${k.toFixed(3)} ) );\n` : '')
        + 'diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 1.0 ), uShLamp );');
  };
  m.customProgramCacheKey = () => 'veh-contact-shadow-' + k;   // a textura não entra na chave (é uniform)
  return m;
}
/** de noite as manchas não são desenhadas */
export const shadowDay = () => atmo.uLamp.value < 0.999;

// SOMBRA DOS VEÍCULOS NA LUZ DOS POSTES (à noite): para cada poste aceso com luz de verdade (atmo.uSLP, os mais perto
// da câmera; lighting.js) e cada veículo a até LSH_R m dele, uma mancha no chão como a de um ponto de luz: começa no
// pé do veículo do lado do poste e se alonga para o lado oposto até onde o teto projeta (d·H/(H − h): poste de altura H
// sobre o chão do carro, carro de altura h), mais larga longe (a luz abre a partir do ponto). Mais forte perto do poste,
// some até o fim do alcance da luz dele. Multiplica o chão (a mesma textura macia das manchas de dia). Andando e
// estacionados: cada um tem a sua (VehView e parked.js), atualizada todo quadro.
const LSH_MAX = 512, LSH_R = 26;
function lampShadowMat() {
  const m = new THREE.MeshBasicMaterial({
    map: shadowTex(0.4), transparent: true, premultipliedAlpha: true, blending: THREE.MultiplyBlending, depthWrite: false, fog: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  m.onBeforeCompile = (sh, r) => {
    ATMO_HOOK.call(m, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', 'diffuseColor.rgb = mix( vec3( 1.0 ), diffuseColor.rgb, vColor.r );');   // força por instância
  };
  m.customProgramCacheKey = () => 'lamp-veh-shadow';
  return m;
}
// meias medidas da malha (com o meio fora da origem: a carreta tem origem no pino) e a altura
function shBox(g) {
  if (g.userData.shb) return g.userData.shb;
  g.boundingBox || g.computeBoundingBox(); const b = g.boundingBox;
  return (g.userData.shb = [(b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2, (b.max.x - b.min.x) / 2, (b.max.z - b.min.z) / 2, b.max.y]);
}
export class LampShadows {
  constructor(group) {
    this.mat = lampShadowMat();
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.mat, LSH_MAX);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(LSH_MAX * 3), 3);
    this.mesh.count = 0; this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.visible = false;
    tag(this.mesh, 'lamp:vehshadow'); group.add(this.mesh); this.n = 0; this.k = 0;
  }
  begin() { this.n = 0; this.k = atmo.uSLN.value > 0 ? Math.min(1, atmo.uLamp.value) : 0; return this.k > 0.01; }
  // um veículo: matriz A[q..q+15], malha da carroceria g
  add(A, q, g) {
    const s = Math.hypot(A[q], A[q + 1], A[q + 2]); if (s < 0.05) return;
    const bb = shBox(g), rx = A[q] / s, rz = A[q + 2] / s, fl = Math.hypot(A[q + 8], A[q + 10]) || 1, fx = A[q + 8] / fl, fz = A[q + 10] / fl;
    const cx = A[q + 12] + (rx * bb[0] + fx * bb[1]) * s, cz = A[q + 14] + (rz * bb[0] + fz * bb[1]) * s, cy = A[q + 13];
    const hw = bb[2] * s, hl = bb[3] * s, h = bb[4] * s, SP = atmo.uSLP.value, N = atmo.uSLN.value, M = this.mesh.instanceMatrix.array, C = this.mesh.instanceColor.array;
    for (let i = 0; i < N && this.n < LSH_MAX; i++) {
      const lx = SP[i * 3], lz = SP[i * 3 + 2], dx = cx - lx, dz = cz - lz, d2 = dx * dx + dz * dz;
      if (d2 > LSH_R * LSH_R) continue;
      const H = SP[i * 3 + 1] - cy; if (H < h + 0.6) continue;
      const d = Math.sqrt(d2), ux = d > 0.05 ? dx / d : fx, uz = d > 0.05 ? dz / d : fz, px = uz, pz = -ux;   // p = u × cima: base direita (a mancha de face para cima)
      const ea = Math.abs(ux * fx + uz * fz) * hl + Math.abs(ux * rx + uz * rz) * hw, ep = Math.abs(px * fx + pz * fz) * hl + Math.abs(px * rx + pz * rz) * hw;
      const mag = H / (H - h), a0 = d - ea, near = Math.min(a0, a0 * mag), far = Math.min((d + ea) * mag, d + ea + 14);
      const len = far - near, mid = (near + far) / 2, wd = ep * (1 + Math.min(mag, 3));
      const t = Math.min(1, Math.max(0, (d - LSH_R * 0.4) / (LSH_R * 0.6))), a = this.k * 0.85 * (1 - t * t * (3 - 2 * t));
      if (a < 0.02) continue;
      const o = this.n * 16;
      M[o] = px * wd; M[o + 1] = 0; M[o + 2] = pz * wd; M[o + 3] = 0;
      M[o + 4] = 0; M[o + 5] = 1; M[o + 6] = 0; M[o + 7] = 0;
      M[o + 8] = ux * len; M[o + 9] = 0; M[o + 10] = uz * len; M[o + 11] = 0;
      M[o + 12] = lx + ux * mid; M[o + 13] = cy + 0.04; M[o + 14] = lz + uz * mid; M[o + 15] = 1;
      C[this.n * 3] = C[this.n * 3 + 1] = C[this.n * 3 + 2] = a;
      this.n++;
    }
  }
  end() {
    const m = this.mesh; m.count = this.n; m.visible = this.n > 0;
    if (this.n) { m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, this.n * 16); m.instanceMatrix.needsUpdate = true;
      m.instanceColor.clearUpdateRanges(); m.instanceColor.addUpdateRange(0, this.n * 3); m.instanceColor.needsUpdate = true; }
  }
  dispose() { this.mesh.geometry.dispose(); this.mesh.dispose(); this.mat.map.dispose(); this.mat.dispose(); }
}

// RODAS E SUSPENSÃO no shader (o estado vem do worker: suspend em sim.js). Por instância, aW = (giro, velocidade do
// giro, esterço) e aB = (sobe/desce, arfagem, rolagem). A carroceria gira em torno de um ponto na altura dos eixos
// (na moto, do chão: ela deita inteira, rodas junto); a roda gira em torno do próprio meio e a da frente esterça.
// uExt = segundos desde o quadro do worker: o giro é adiantado como a posição.
const GLSL_BODY = /* glsl */ `
  attribute vec3 aB;
  mat3 bodyRot() {
    float cp = cos(aB.y), sp = sin(aB.y), cr = cos(aB.z), sr = sin(aB.z);
    return mat3(cr, sr, 0.0, -sr, cr, 0.0, 0.0, 0.0, 1.0) * mat3(1.0, 0.0, 0.0, 0.0, cp, sp, 0.0, -sp, cp);
  }`;
const bodyXf = (v, piv) => `${v} = vec3(0.0, ${piv}, 0.0) + bodyRot() * (${v} - vec3(0.0, ${piv}, 0.0)) + vec3(0.0, aB.x, 0.0);`;
// o gancho global da atmosfera (atmosphere.js, Material.prototype.onBeforeCompile: neblina, sombra em cascata e a luz
// dos faróis, lanternas e setas dos outros veículos). Um onBeforeCompile próprio o esconde: chamar antes do nosso
const ATMO_HOOK = THREE.Material.prototype.onBeforeCompile;
// CAIXAS DE RODA E ASSOALHO sem verniz: o reflexo do céu (atmosphere.js, A_PAINT) quase vira espelho em ângulo
// rasante e clareava essas partes. vPaintK vem da cor do vértice da malha (WELL/DARK ≤ 0,04 → 0; vidro 0,085 e
// lataria 1 → 1) — não da cor do carro, então carro preto continua envernizado.
export function paintMask(sh) {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vPaintK;')
    .replace('#include <color_vertex>', '#include <color_vertex>\nvPaintK = smoothstep( 0.04, 0.07, max( color.r, max( color.g, color.b ) ) );');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n#define A_PAINT_K\nvarying float vPaintK;');
}
function bodyMat(piv, gloss) {   // gloss: força do verniz (atmosphere.js, A_PAINT)
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.defines = { A_PAINT: gloss };
  m.onBeforeCompile = (sh, r) => {
    ATMO_HOOK.call(m, sh, r); paintMask(sh);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + GLSL_BODY)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = bodyRot() * objectNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + bodyXf('transformed', piv));
  };
  m.customProgramCacheKey = () => 'veh-body-' + piv + '-' + gloss;
  return m;
}
// SOMBRA DE VERDADE dos veículos: os que andam ficam só na camada VEH_LAYER, que a câmera vê e que o mapa de sombra
// dos veículos (app.js, sunVeh — refeito todo quadro) desenha; as cascatas fixas não os desenham. A lataria projeta a
// sombra já com a suspensão (e a moto deitada); as rodas, paradas no lugar (a sombra é igual). Os ESTACIONADOS projetam
// por duas caixas cada (parked.js, proxyGeo) na camada PARK_LAYER, que só o mapa dos veículos desenha (a câmera não):
// a malha inteira deles (~1,7 M triângulos) no mapa de sombra custava mais que a cena.
export const VEH_LAYER = 2, PARK_LAYER = 3;
function bodyDepth(piv) {
  const m = new THREE.MeshDepthMaterial();
  m.onBeforeCompile = (sh, r) => {
    ATMO_HOOK.call(m, sh, r);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + GLSL_BODY)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + bodyXf('transformed', piv));
  };
  m.customProgramCacheKey = () => 'veh-depth-' + piv;
  return m;
}
export function vehCaster(mesh, depth, layer = VEH_LAYER) {
  mesh.castShadow = true; mesh.layers.set(layer);
  if (depth) mesh.customDepthMaterial = depth;
}
function wheelMat(uExt, lean) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (sh, r) => {
    ATMO_HOOK.call(m, sh, r);
    sh.uniforms.uExt = uExt;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aHub; attribute vec3 aW; uniform float uExt;' + (lean ? GLSL_BODY : ''))
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        float wa = aW.x + aW.y * uExt, wc = cos(wa), ws = sin(wa), sd = aW.z * aHub.w, sc = cos(sd), ss = sin(sd);
        mat3 wR = mat3(sc, 0.0, -ss, 0.0, 1.0, 0.0, ss, 0.0, sc) * mat3(1.0, 0.0, 0.0, 0.0, wc, ws, 0.0, -ws, wc);
        ${lean ? 'wR = bodyRot() * wR;' : ''}
        objectNormal = wR * objectNormal;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        ${lean ? 'transformed = bodyRot() * (aHub.xyz + mat3(sc, 0.0, -ss, 0.0, 1.0, 0.0, ss, 0.0, sc) * mat3(1.0, 0.0, 0.0, 0.0, wc, ws, 0.0, -ws, wc) * (transformed - aHub.xyz));' : 'transformed = aHub.xyz + wR * (transformed - aHub.xyz);'}`);
  };
  m.customProgramCacheKey = () => 'veh-wheel-' + (lean ? 1 : 0);
  return m;
}

class VehView {
  constructor(scene, region) {
    this.scene = scene; this.group = new THREE.Group(); scene.add(this.group);
    this.uExt = { value: 0 };
    this.matPaint = bodyMat('0.45', '1.25'); this.matDetail = bodyMat('0.45', '0.5');
    this.matPaintM = bodyMat('0.0', '1.25'); this.matDetailM = bodyMat('0.0', '0.5');           // moto: deita a partir do chão
    this.matWheel = wheelMat(this.uExt, false); this.matWheelM = wheelMat(this.uExt, true);
    this.depthCar = bodyDepth('0.45'); this.depthMoto = bodyDepth('0.0');
    // luzes: material próprio, sem luz nem sombra nem neblina do cenário — brilham sempre igual
    this.matGlow = new THREE.ShaderMaterial({
      uniforms: { uK: { value: 0 }, uT: { value: 0 }, uHK: { value: TP.haloK }, uHF: { value: TP.haloFar }, uHV: { value: TP.vlVar }, uHT: { value: TP.vlTone } }, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
      vertexShader: /* glsl */ `
        attribute float aK; attribute vec2 aL; attribute vec4 aHalo; attribute float aHM; uniform float uK, uT, uHK, uHF, uHV, uHT; varying vec3 vC, vH; varying vec2 vQ;${GLSL_BODY}
        void main() {
          float i;                                                       // aL.x: seta (±(1 + fase), + = lado +x); aL.y: freio
          if (aK < 0.5) i = uK;                                          // farol e facho: só à noite
          else if (aK < 1.5) i = uK * 0.6 + aL.y * 1.3;                  // lanterna à noite, freio a qualquer hora
          else if (aK < 2.5) i = aL.y * 1.3;                             // brake-light alto
          else {                                                         // seta: ~1,5 Hz; 3 e 5 lado +x, 4 e 6 lado −x
            float b = aL.x * (mod(aK + 0.5, 2.0) > 1.0 ? 1.0 : -1.0);
            i = b > 0.5 ? step(fract(uT * 1.5 + b), 0.5) * (1.0 + uK * 0.2) : 0.0;
          }
          vC = color * i; vec3 p = position; ${bodyXf('p', '0.45')}
          #ifdef USE_INSTANCING_COLOR
          if (aK < 0.5) {                                                // farol: cada veículo com o seu tom e força (headTint)
            vec2 hs = fract(vec2(dot(instanceColor, vec3(997.1, 613.7, 439.3)), dot(instanceColor, vec3(531.3, 891.7, 719.9))));
            vec3 tn = mix(vec3(1.0, 0.8, 0.52), vec3(0.84, 0.92, 1.0), uHT * smoothstep(0.15, 0.85, hs.x));
            vC = dot(vC, vec3(1.0 / 3.0)) * tn / dot(tn, vec3(1.0 / 3.0)) * (0.95 + uHV * (2.0 * hs.y - 1.0));
          }
          #endif
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
          vQ = vec2(0.0); vH = vec3(0.0);
          if (aHM > 0.0) {                                               // halo: de frente forte, de lado some; a borda cresce um pouco com a distância
            mat3 MV = mat3(modelViewMatrix * instanceMatrix) * bodyRot();
            vec3 nV = normalize(MV * normal), vd = normalize(-mv.xyz);
            float fc = max(dot(nV, vd), 0.0), m = aHM * (1.0 + 0.012 * -mv.z);
            vec3 ax = abs(normal.x) > 0.5 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);   // eixos do plano da lente (lateral: z e y)
            vQ = aHalo.xy * (aHalo.zw + m); vH = vec3(aHalo.zw, m);
            mv.xyz += MV * (ax * vQ.x + vec3(0.0, vQ.y, 0.0));          // no plano da lente, do tamanho dela mais a borda
            mv.xyz += vd * 0.3;                                          // um pouco para a câmera: a lataria não corta o brilho
            vC *= fc * fc * clamp(uK * 2.0, 0.0, 1.0) * uHK / (1.0 + max(-mv.z - 15.0, 0.0) / uHF);   // ao fundo, mais fraco (metade a ~55 m)    // halo só à noite (de dia freio e seta acendem só a lente)
          }
          gl_Position = i > 0.0 ? projectionMatrix * mv : vec4(0.0, 0.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vC, vH; varying vec2 vQ;
        void main() {
          // halo: cheio sobre a lente, esmaecendo na borda em volta dela (retângulo de cantos arredondados)
          float a = vH.z > 0.0 ? pow(max(0.0, 1.0 - length(max(abs(vQ) - vH.xy, 0.0)) / vH.z), 2.2) : 1.0;
          gl_FragColor = vec4(vC * a, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.matShadow = shadowMat(); this.matShadowW = shadowMat(SH_WHEEL_K, SH_WHEEL_C);
    // mesma ordem de VTYPES: o worker manda as matrizes de cada tipo nessa sequência
    this.types = VTYPES.map((t) => {
      const T = { ...t, geo: splitGeo(t.id, t.id === 'bus' && region?.dd) };
      const mk = (geo, mat) => { const m = new THREE.InstancedMesh(geo, mat, MAXV); m.count = 0; m.frustumCulled = false; m.visible = false; this.group.add(m); return m; };
      T.glowGeo = T.geo.glow || new THREE.BufferGeometry();
      // rodas, suspensão e luzes: 8 números por instância (ver GLSL_BODY e lightsOf em sim.js), divididos por todas as malhas do tipo
      T.sus = new THREE.InstancedInterleavedBuffer(new Float32Array(MAXV * 8), 8, 1).setUsage(THREE.DynamicDrawUsage);
      const aW = new THREE.InterleavedBufferAttribute(T.sus, 3, 0), aB = new THREE.InterleavedBufferAttribute(T.sus, 3, 3);
      for (const g of [T.geo[0], T.geo[1], T.geo[2], T.glowGeo]) g?.setAttribute('aB', aB);
      T.glowGeo.setAttribute('aL', new THREE.InterleavedBufferAttribute(T.sus, 2, 6));
      T.lp = lampPoints(T.glowGeo);
      T.paint = mk(T.geo[0], t.moto ? this.matPaintM : this.matPaint); T.detail = mk(T.geo[1], t.moto ? this.matDetailM : this.matDetail); T.glow = mk(T.glowGeo, this.matGlow);
      tag(T.paint, 'veh:' + t.id); tag(T.detail, 'veh:' + t.id); tag(T.glow, 'veh:glow');
      if (T.geo[2]) { T.body = mk(T.geo[2], this.matDetail); tag(T.body, 'veh:' + t.id); T.body.instanceMatrix = T.paint.instanceMatrix; T.body.receiveShadow = true; }   // sem cor por veículo, em todos (perto e longe)
      if (T.geo.wheels) {
        T.geo.wheels.setAttribute('aW', aW); if (t.moto) T.geo.wheels.setAttribute('aB', aB);
        T.wheel = mk(T.geo.wheels, t.moto ? this.matWheelM : this.matWheel); tag(T.wheel, 'veh:' + t.id); T.wheel.instanceMatrix = T.paint.instanceMatrix; T.wheel.receiveShadow = true;
      }
      T.paint.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAXV * 3), 3);
      T.detail.instanceMatrix = T.paint.instanceMatrix; T.glow.instanceMatrix = T.paint.instanceMatrix;
      T.glow.instanceColor = T.paint.instanceColor;   // a cor da pintura (com a variação de cada carro) sorteia o tom do farol
      T.paint.receiveShadow = true; T.detail.receiveShadow = true; T.glow.renderOrder = 3;
      const dm = t.moto ? this.depthMoto : this.depthCar;
      for (const m of [T.paint, T.detail, T.body]) if (m) vehCaster(m, dm);
      if (T.wheel) vehCaster(T.wheel, null);
      if (T.geo.wsh) {   // sombra de cada roda: só de perto, como as rodas
        T.wsh = mk(T.geo.wsh, this.matShadowW); T.wsh.instanceMatrix = T.paint.instanceMatrix; T.wsh.renderOrder = 2; tag(T.wsh, 'veh:shadow');
      }
      return T;
    });
    this.shadow = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.matShadow, MAXV);
    this.shadow.count = 0; this.shadow.frustumCulled = false; this.shadow.renderOrder = 2; this.shadow.visible = false; this.group.add(this.shadow);
    tag(this.shadow, 'veh:shadow');
    this.lampSh = new LampShadows(this.group);
  }
  dispose() {
    this.scene.remove(this.group); atmo.uVN.value = 0; this.lampSh.dispose();
    for (const T of this.types) { for (const g of T.geo) g.dispose(); T.geo.wheels?.dispose(); T.glow.geometry.dispose(); T.paint.dispose(); T.detail.dispose(); T.glow.dispose(); T.body?.dispose(); T.wheel?.dispose(); T.geo.wsh?.dispose(); T.wsh?.dispose(); }
    this.shadow.geometry.dispose(); this.shadow.dispose(); this.matShadow.map.dispose(); this.matShadowW.map.dispose();
    for (const m of [this.matPaint, this.matDetail, this.matPaintM, this.matDetailM, this.matWheel, this.matWheelM, this.matGlow, this.matShadow, this.matShadowW, this.depthCar, this.depthMoto]) m.dispose();
  }
  // `ext` = segundos de simulação desde o quadro do worker: cada veículo é adiantado pela velocidade dele
  apply(f, ext, cam) {
    const { mat, col, sh, vel, shv, sus } = f.bufs, night = f.night; let o = 0;
    this.uExt.value = ext;
    this.types.forEach((T, ti) => {
      const nAll = f.cnt[ti * 2], nNear = f.cnt[ti * 2 + 1];
      if (nAll) {
        put(T.paint.instanceMatrix, mat, vel, o, nAll, ext, 4);
        const C = T.paint.instanceColor; C.array.set(col.subarray(o * 3, (o + nAll) * 3)); C.clearUpdateRanges(); C.addUpdateRange(0, nAll * 3); C.needsUpdate = true;
        if (sus) { const S = T.sus; S.array.set(sus.subarray(o * 8, (o + nAll) * 8)); S.clearUpdateRanges(); S.addUpdateRange(0, nAll * 8); S.needsUpdate = true; }
      }
      o += nAll;
      if (T.wheel) { T.wheel.count = nNear; T.wheel.visible = nNear > 0; }
      if (T.wsh) { T.wsh.count = nNear; T.wsh.visible = nNear > 0 && shadowDay(); }
      T.paint.count = T.glow.count = nAll; T.detail.count = nNear;
      T.glow.visible = nAll > 0 && !!T.glowGeo.attributes.position;   // de dia: freio e setas
      T.paint.visible = nAll > 0; T.detail.visible = nNear > 0;
      if (T.body) { T.body.count = nAll; T.body.visible = nAll > 0; }
    });
    const t = performance.now() / 1000;
    GLOW_MATS.add(this.matGlow); this.matGlow.uniforms.uK.value = night * 1.6; this.matGlow.uniforms.uT.value = t;
    this.lights(f, cam, night, t);
    if (f.nSh) put(this.shadow.instanceMatrix, sh, shv, 0, f.nSh, ext, 4);
    this.shadow.count = f.nSh; this.shadow.visible = f.nSh > 0 && shadowDay();
    const LS = this.lampSh;   // sombra na luz dos postes, à noite
    if (LS.begin()) for (const T of this.types) { const A = T.paint.instanceMatrix.array; for (let k = 0; k < T.paint.count; k++) LS.add(A, k * 16, T.geo[0]); }
    LS.end();
  }
}

// ILUMINAÇÃO DO AMBIENTE pelos veículos (atmosphere.js soma no chão, nas paredes e em tudo de material padrão): os
// VL_MAX/2 veículos mais perto da câmera, à noite, dão cada um duas luzes — o facho dos faróis (com a seta da frente
// em volta) e a traseira (lanterna, freio e seta). Mesma conta de pisca do shader das lentes (aL.x = ±(1 + fase)).
const RED = [1, 0.05, 0.02], AMB = [1, 0.5, 0.04];   // distâncias e forças: TP (painel de trânsito, "Luzes dos veículos")
// FAROL de cada veículo: tom (de halógeno quente a LED branco frio) e força (0,55 a 1,35) sorteados pela cor da
// pintura, que já vem com uma variação contínua por carro — a mesma conta do shader das lentes (matGlow)
const HT = [0, 0, 0], HA = [0, 0];
const fr = (x) => x - Math.floor(x), sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function headTint(Cc, k) {
  const r = Cc[k * 3], g = Cc[k * 3 + 1], b = Cc[k * 3 + 2];
  const t = TP.vlTone * sstep(0.15, 0.85, fr(r * 997.1 + g * 613.7 + b * 439.3)), st = 0.95 + TP.vlVar * (2 * fr(r * 531.3 + g * 891.7 + b * 719.9) - 1);
  HA[0] = TP.vlAim * 0.012 * (2 * fr(r * 271.9 + g * 157.3 + b * 829.1) - 1);   // regulagem: tangente para cima (±0,7°)
  HA[1] = TP.vlAim * 0.018 * (2 * fr(r * 643.1 + g * 359.7 + b * 113.9) - 1);   // e para o lado (±1°)
  HT[0] = 1 + (0.84 - 1) * t; HT[1] = 0.8 + (0.92 - 0.8) * t; HT[2] = 0.52 + (1 - 0.52) * t;
  const m = (HT[0] + HT[1] + HT[2]) / 3;
  for (let i = 0; i < 3; i++) HT[i] /= m;
  return st;
}
// onde ficam faróis e lanternas na malha de luzes (aK 0 sem o facho no chão, e 1): z, altura e meia largura
function lampPoints(g) {
  const K = g.attributes.aK?.array, P = g.attributes.position?.array, o = { f: null, r: null }; if (!K) return o;
  const s = [0, 0, 0, 0];                                   // setas: soma de |x| e quantos vértices, frente e trás
  for (let i = 0; i < K.length; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    if (K[i] === 0 && y > 0.2) { const f = o.f ||= { z: -1e9, y: 0, n: 0, w: 0, c: 0 }; f.z = Math.max(f.z, z); f.y += y; f.n++; f.w = Math.max(f.w, Math.abs(x)); f.c += Math.abs(x); }
    else if (K[i] === 1) { const r = o.r ||= { z: 1e9, y: 0, n: 0, w: 0, c: 0 }; r.z = Math.min(r.z, z); r.y += y; r.n++; r.w = Math.max(r.w, Math.abs(x)); r.c += Math.abs(x); }
    else if (K[i] === 3 || K[i] === 4) { const b = z > 0 ? 0 : 2; s[b] += Math.abs(x); s[b + 1]++; }
    else if (K[i] === 5 || K[i] === 6) { const d = o.sd ||= { x: 0, y: 0, z: 0, n: 0 }; d.x += Math.abs(x); d.y += y; d.z += z; d.n++; }
  }
  if (o.sd) { const d = o.sd; d.x /= d.n; d.y /= d.n; d.z /= d.n; }   // seta lateral (os dois lados são iguais)
  for (const q of [o.f, o.r]) if (q) { q.y /= q.n; q.c /= q.n; }   // c: meia distância entre os meios das duas lentes
  if (o.f) o.f.s = s[1] ? s[0] / s[1] : 0;                 // distância do meio da lâmpada da seta ao eixo do veículo
  if (o.r) o.r.s = s[3] ? s[2] / s[3] : 0;
  return o;
}
// candidatos: até VL_MAX veículos (pela distância). Perto (até TP.vlRear) cada um gasta duas luzes, farol e traseira;
// longe só o farol (a lanterna ilumina poucos metros, de longe não se vê): cabem mais carros acesos ao fundo
const VL_D = new Float32Array(VL_MAX), VL_T = new Int32Array(VL_MAX), VL_K = new Int32Array(VL_MAX);
VehView.prototype.lights = function (f, cam, night, t) {
  const U = atmo; let nV = 0;
  if (cam && night > 0.02) {
    const M = Math.min(VL_MAX, TP.vlCount), NEAR = TP.vlNear;
    this.types.forEach((T, ti) => {
      const n = T.paint.count; if (!n || !T.paint.visible || (!T.lp.f && !T.lp.r)) return;
      const A = T.paint.instanceMatrix.array;
      for (let k = 0; k < n; k++) {
        const q = k * 16, dx = A[q + 12] - cam.x, dy = A[q + 13] - cam.y, dz = A[q + 14] - cam.z, d2 = dx * dx + dy * dy + dz * dz;
        if (M === 0 || d2 > NEAR * NEAR || (nV === M && d2 >= VL_D[M - 1])) continue;
        let j = nV < M ? nV++ : M - 1;
        while (j > 0 && VL_D[j - 1] > d2) { VL_D[j] = VL_D[j - 1]; VL_T[j] = VL_T[j - 1]; VL_K[j] = VL_K[j - 1]; j--; }
        VL_D[j] = d2; VL_T[j] = ti; VL_K[j] = k;
      }
    });
  }
  const P = U.uVP.value, D = U.uVD.value, C = U.uVC.value, O = U.uVO.value, SV = U.uVS.value; let n = 0;
  // os: força da seta; ox: deslocamento da lâmpada dela ao longo de rt (o shader: rt = f × cima)
  // B = aB do veículo (sobe/desce, arfagem, rolagem): a luz e o facho balançam com a carroceria, a mesma conta de
  // bodyXf (pivô na altura 0,45), então o facho mergulha na freada e levanta na arrancada junto com a lente acesa
  const put = (A, q, lx, ly, lz, r, spot, c, cs, o, os, ox, B, b) => {
    const s = Math.hypot(A[q], A[q + 1], A[q + 2]) || 1;    // escala da instância (nascendo/sumindo): só a posição
    let fx = 0, fy = 0, fz = 1;
    if (B && (B[b + 1] || B[b + 2] || B[b])) {
      const cp = Math.cos(B[b + 1]), sp = Math.sin(B[b + 1]), cr = Math.cos(B[b + 2]), sr = Math.sin(B[b + 2]);
      const y1 = ly - 0.45, ya = cp * y1 - sp * lz, za = sp * y1 + cp * lz;             // arfagem (em x)
      const xb = cr * lx - sr * ya, yb = sr * lx + cr * ya;                               // rolagem (em z)
      lx = xb; ly = yb + 0.45 + B[b]; lz = za;
      fx = sr * sp; fy = -cr * sp; fz = cp;                                                // a frente (+z) girada igual
    }
    P[n * 4] = A[q + 12] + A[q] * lx + A[q + 4] * ly + A[q + 8] * lz; P[n * 4 + 1] = A[q + 13] + A[q + 1] * lx + A[q + 5] * ly + A[q + 9] * lz;
    P[n * 4 + 2] = A[q + 14] + A[q + 2] * lx + A[q + 6] * ly + A[q + 10] * lz; P[n * 4 + 3] = r;
    const fs = spot < 0 ? -s : s;                           // traseira: facho para trás
    for (let i = 0; i < 3; i++) D[n * 4 + i] = (A[q + i] * fx + A[q + 4 + i] * fy + A[q + 8 + i] * fz) / fs;
    D[n * 4 + 3] = spot;
    for (let i = 0; i < 3; i++) { C[n * 3 + i] = c[i] * cs; O[n * 4 + i] = o[i] * os; }
    O[n * 4 + 3] = os > 0 ? ox || 1e-3 : 0;
    SV[n * 4 + 3] = 0;
    n++;
  };
  for (let i = 0; i < nV; i++) {
    const T = this.types[VL_T[i]], k = VL_K[i], rear = T.lp.r && VL_D[i] < TP.vlRear * TP.vlRear;
    if (n + (T.lp.f ? 1 : 0) + (rear ? 1 : 0) > TP.vlCount) break;
    const A = T.paint.instanceMatrix.array, q = k * 16, S = T.sus.array, bl = S[k * 8 + 6], br = S[k * 8 + 7];
    const on = bl !== 0 && ((t * 1.5 + Math.abs(bl)) % 1) < 0.5, fade = Math.min(1, Math.hypot(A[q], A[q + 1], A[q + 2]));
    const sx = Math.sign(bl), sig = on ? TP.vlSig * night * fade : 0;   // lado da seta que pisca: + = lado +x do veículo
    // rt = f × cima: de frente (f = +z local) aponta para −x; para trás (f = −z), para +x
    if (T.lp.f) { const L = T.lp.f; const hst = headTint(T.paint.instanceColor.array, k);
      put(A, q, 0, L.y, L.z + 0.02, TP.vlRange, 1 + L.c, HT, TP.vlHead * night * fade * hst * 0.89, AMB, sig, -sx * L.s, S, k * 8 + 3);
      if (HA[0] || HA[1]) {                                 // regulagem do farol deste carro: inclina o facho (f)
        const j = (n - 1) * 4, fx = D[j], fz = D[j + 2], h = Math.hypot(fx, fz) || 1, rx = -fz / h, rz = fx / h;   // rt = f × cima
        const gx = fx + rx * HA[1], gy = D[j + 1] + HA[0], gz = fz + rz * HA[1], gl = Math.hypot(gx, gy, gz);
        D[j] = gx / gl; D[j + 1] = gy / gl; D[j + 2] = gz / gl;
      }
      // seta lateral do lado que pisca: luz própria, saindo da lâmpada para fora (lado +x local = −rt da frente)
      const sd = T.lp.sd;
      if (sig > 0 && sd) {
        const j = (n - 1) * 4, lx = sx * sd.x;
        SV[j] = A[q + 12] + A[q] * lx + A[q + 4] * sd.y + A[q + 8] * sd.z; SV[j + 1] = A[q + 13] + A[q + 1] * lx + A[q + 5] * sd.y + A[q + 9] * sd.z;
        SV[j + 2] = A[q + 14] + A[q + 2] * lx + A[q + 6] * sd.y + A[q + 10] * sd.z; SV[j + 3] = -sx * TP.vlSide;
      }
    }
    if (rear) { const L = T.lp.r; put(A, q, 0, L.y, L.z - 0.15, 16, -1 - Math.max(0, L.w - 0.1), RED, night * fade * (br ? TP.vlBrake : TP.vlTail), AMB, sig, sx * L.s, S, k * 8 + 3); }   // facho para trás (−z): put vira a direção
  }
  U.uVN.value = n;
};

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
  worker: null, busy: false, acc: 0, clk: 0, frame: null, spare: [], sent: new Map(), obs: new Map(), furnMsg: null, stats: null, sel: null, path: null, pickEl: null, frustum: new THREE.Frustum(), pm: new THREE.Matrix4(), planes: new Float32Array(24) };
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
    if (m.pk && life.dpick && m.pk.id === life.dpick.id) { life.dpick.hit = m.pk.hit; life.dpick.done = true; if (m.pk.park && life.dpick.park) parkedTake(life.dpick.park); }   // saiu da vaga: o estacionado some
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
  const minZ = world.opts?.lifeZ ?? 16, seen = new Set(), add = [], remove = [], obs = [], rIn = TP.radius + 400, rOut = TP.radius + 900, hot = world.hot;
  const dist = (b, p) => Math.hypot(Math.max(b.x0 - p.x, 0, p.x - b.x0 - b.S), Math.max(b.z0 - p.z, 0, p.z - b.z0 - b.S));
  for (const c of world.visible) {
    if (c.z < minZ || !c.net || !c.net.length) continue;
    const b = c.box, had = life.sent.has(c.key);
    if (dist(b, f) > (had ? rOut : rIn) && !hot.some((p) => dist(b, p) < (had ? 800 : 400))) continue; // fora da área viva e longe do caminho do veículo acompanhado
    seen.add(c.key);
    const ob = life.obs.get(c.key);   // prédios, muros, postes, árvores, plantas e carros estacionados (colisão do modo dirigir livre): mensagem à parte, para não refazer a rede
    const pk = c.parked ? parkedObsKey() : '';
    if (!ob || ob.w !== c.walls || ob.p !== c.lights || ob.t !== c.trees || ob.k !== c.trunks || ob.s !== c.shrubs || ob.g !== c.garden || ob.pc !== c.parked || ob.pk !== pk) {
      life.obs.set(c.key, { w: c.walls, p: c.lights, t: c.trees, k: c.trunks, s: c.shrubs, g: c.garden, pc: c.parked, pk });
      obs.push({ key: c.key, box: { x0: c.box.x0, z0: c.box.z0 }, walls: c.walls || null, lights: c.lights || null, trees: c.trees || null, trunks: c.trunks || null, shrubs: c.shrubs || null, garden: c.garden || null, parked: pk ? parkedBoxes(c) : null });
    }
    if (life.sent.get(c.key) !== c.net) { life.sent.set(c.key, c.net); add.push({ key: c.key, z: c.z, box: { x0: c.box.x0, z0: c.box.z0, S: c.box.S }, net: c.net }); }
  }
  for (const k of life.sent.keys()) if (!seen.has(k)) { life.sent.delete(k); life.obs.delete(k); remove.push(k); }
  if (add.length || remove.length || obs.length) post({ type: 'chunks', add, remove, obs }); // copiados: o bloco continua com a rede dele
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
// OUVIDO do som: na linha de visada, EAR_NEAR metros antes do ponto do chão enquadrado. Câmera perto: o ouvido é a
// câmera; afastada: ele fica sobre a região enquadrada (o som é dela) e o volume cai com o recuo (back). Olhando o
// horizonte (a visada não toca o chão), ouve logo à frente da câmera, como no modo dirigir.
const EAR_NEAR = 30, _ed = new THREE.Vector3(), _ear = { x: 0, y: 0, z: 0, D: 0, back: 0 };
function earOf(ctx) {
  const p = ctx.camera.position, d = ctx.camera.getWorldDirection(_ed), w = ctx.world;
  let g = w?.heightAt?.(p.x, p.z) ?? 0, t = Infinity;
  if (d.y < -1e-4) for (let k = 0; k < 2; k++) { t = Math.max(0, (g - p.y) / d.y); g = w?.heightAt?.(p.x + d.x * t, p.z + d.z * t) ?? g; }
  const D = Number.isFinite(t) ? Math.min(t, 2500) : 40, back = Math.max(0, D - EAR_NEAR);
  _ear.x = p.x + d.x * back; _ear.y = p.y + d.y * back; _ear.z = p.z + d.z * back; _ear.D = D; _ear.back = back;
  return _ear;
}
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
    life.originKey = ok; life.region = regionOf(world.lat0, world.lng0); life.sent.clear(); life.obs.clear(); life.furnMsg = null; life.stats = null; life.sel = null; life.syncT = 0; if (life.frame) { life.spare.push(life.frame.bufs); life.frame = null; }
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
  const ext = f ? extOf(f) : 0;
  if (f) { life.veh?.apply(f, ext, ctx.camera.position); life.trains?.apply(f, ext); }
  try { soundVolume(TP.soundVol); soundFrame(f, life.wait ? 0 : ext, ctx.camera, dt, earOf(ctx)); }   // som: o ouvido segue o enquadramento da câmera
  catch (err) { if (!life.sndErr) { life.sndErr = true; console.error('som do trânsito', err); } }   // o som nunca derruba o quadro
  if (life.wait) return; // veículo seguido na borda do mapa: tudo parado (o desenho também) até a rede de lá chegar
  if (life.busy) return; // o worker ainda está no passo anterior: o tempo fica para o próximo
  const h = ctx.hour ? ctx.hour() : 12, cam = ctx.camera.position, focus = viewFocus(ctx), sunY = ctx.sunDir ? ctx.sunDir.y : 1;
  const night = Math.min(1, Math.max(0, (0.06 - sunY) / 0.14));
  life.frustum.setFromProjectionMatrix(life.pm.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse));
  life.frustum.planes.forEach((p, i) => { life.planes[i * 4] = p.normal.x; life.planes[i * 4 + 1] = p.normal.y; life.planes[i * 4 + 2] = p.normal.z; life.planes[i * 4 + 3] = p.constant; });
  const b = life.spare.pop() || null; life.busy = true;
  post({ type: 'step', dt: life.acc, ts: life.clk, h, cam: { x: cam.x, y: cam.y, z: cam.z }, focus: { x: focus.x, y: focus.y, z: focus.z }, ear: (({ x, y, z }) => ({ x, y, z }))(earOf(ctx)), planes: life.planes, night, bufs: b },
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
/** som do trânsito (life/sound.js): toca enquanto houver algum item de trânsito ligado */
export const soundLayer = { id: 'life-sound', group: 'Trânsito', name: 'Som', desc: 'motores, pneus, buzinas, ar do freio e trens, em 3D a partir da câmera (volume no painel de trânsito, grupo Som; G buzina dirigindo)', default: true, enable: () => { try { soundEnable(); } catch (e) { console.error('som do trânsito', e); } }, disable: () => { try { soundDisable(); } catch (e) { console.error('som do trânsito', e); } } };
export { soundHorn, soundUnlock, soundState, soundCabin, soundRpm, rpmSilent } from './sound.js';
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
  if (d.group === 'Luzes dos veículos') applyLights();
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
// MODO DIRIGIR (app.js). O clique do botão direito pergunta ao worker se há um veículo ali (pick «soft»: só troca o
// escolhido se acertar um); a resposta chega no quadro seguinte e o app decide: dirigir, ou o menu do ponto.
let dpickId = 0;
/** botão direito em (clientX, clientY): manda o raio; false = sem trânsito ligado (não haverá resposta) */
export function trafficDrivePick(clientX, clientY) {
  const ctx = life.ctx; if (!life.worker || !ctx || !life.parts.has('veh')) return false;
  const el = ctx.renderer.domElement, r = el.getBoundingClientRect(), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), ctx.camera);
  const o = ray.ray.origin, d = ray.ray.direction;
  // carro estacionado no raio: vai junto; o worker fica com o que está mais perto (ele ou um veículo andando)
  const pk = parkedPick(o, d), park = pk && { t: pk.t, x: pk.x, y: pk.y, z: pk.z, yaw: pk.yaw, type: pk.type, col: pk.col };
  life.dpick = { id: ++dpickId, x: clientX, y: clientY, done: false, hit: false, t: performance.now(), park: pk };
  post({ type: 'pick', o: [o.x, o.y, o.z], d: [d.x, d.y, d.z], soft: true, id: dpickId, park });
  return true;
}
/** a resposta do clique acima, uma vez só: { hit, x, y } (hit = há um veículo ali, e ele já é o escolhido); null enquanto não chega */
export function trafficTakeDrivePick() {
  const p = life.dpick; if (!p) return null;
  if (!p.done && performance.now() - p.t < 1500) return null; // sem resposta em 1,5 s (simulação parada): vale como «nada ali»
  life.dpick = null; return p;
}
/** comando do modo dirigir para o veículo escolhido: { on }, { thr }, { turn }, { lane } (ver Sim.drive em sim.js) */
export function trafficDrive(cmd) { post({ type: 'drive', ...cmd }); }
/** um clique acabou de escolher um veículo (true uma vez só, no quadro em que a escolha chega do worker) */
export function trafficTakePick() { const p = !!life.picked; life.picked = false; return p; }
export function trafficSelected() { return life.sel?.info || null; }
/** caminho do veículo escolhido, para o minimapa: { ahead: [x, z, …] (o que ele já planejou, coordenadas do mundo),
 *  trip: { xz, cum, s } (viagem: a rota inteira e quanto dela já foi andado) ou null; ver: muda a cada quadro do worker } */
export function trafficRoute() {
  const s = life.sel, ti = s?.info?.trip, tr = life.trip; if (!s?.info?.pose) return null;
  const ahead = [], q = s.pts;
  if (q) for (let i = (s.nPast || 0) * 3; i < q.length; i += 3) ahead.push(q[i], q[i + 2]);
  return { ver: s, ahead, trip: ti && tr?.xz ? { xz: tr.xz, cum: tr.cum, s: ti.s } : null, drive: s.info.drive || null };
}
/** onde está agora o veículo escolhido, adiantado como o desenho dele: { x, y, z, yaw, g (rampa), v, L, kind, ty, … } ou null */
export function trafficSelectedPose() {
  const i = life.sel?.info, p = i?.pose, f = life.frame; if (!p) return null;
  // como o desenho (put): em arco, pelo giro do rumo p[7] — a câmera que segue o carro não dá tranco na curva
  const ext = f ? extOf(f) : 0, d = (p[5] * ext) / Math.hypot(1, p[4]), th = (p[7] || 0) * ext, k = Math.abs(th) > 1e-4 ? Math.sin(th / 2) / (th / 2) : 1, ym = p[3] + th / 2;
  return { x: p[0] + Math.sin(ym) * d * k, y: p[1] + p[4] * d, z: p[2] + Math.cos(ym) * d * k, yaw: p[3] + th, g: p[4], v: p[5], L: p[6], kind: i.kind,
    w: p[7] || 0, ty: i.ty, sid: i.sid, cab: i.cab, kmh: i.kmh, left: !!life.region?.left, night: f ? f.night : 0, drive: i.drive };   // ty…drive: para o interior (cockpit.js)
}
/** números do último quadro do worker */
export function trafficStats() {
  const s = life.stats;
  if (s && life.veh) return s;
  return { ...(s || { trains: 0, rails: 0, edges: 0, nodes: 0, signals: 0, region: life.region?.id || '', mph: !!life.region?.mph, target: 0, drawn: 0, kmh: 0, stopped: 0, atSig: 0 }),
    on: false, count: 0, by: { cars: 0, motos: 0, bus: 0, trucks: 0 } };
}
if (typeof window !== 'undefined') window.life = life; // depuração no console

