// Vida (grupo de camadas "Vida"): trânsito e sinalização sobre a rede de vias do motor.
//
// Tudo sai de UMA rede: os eixos das vias de cada bloco próximo (z16), que o worker manda junto com as malhas
// quando a opção `life` do mundo está ligada (engine/roads.js → packNet: eixo, cota final da pista, faixas, mão,
// classe). Aqui os pedaços viram um grafo (nó = ponto em comum entre vias) e sobre ele rodam:
//   - veículos: carros (hatch, sedã, SUV, picape), vans, ônibus, caminhões, carretas e motos; andam na faixa e
//     na mão do país, seguem o da frente (distância segura), param no vermelho e no PARE, dão a vez nos
//     cruzamentos, trocam de faixa quando travados; moto anda no corredor; ônibus para no ponto;
//   - sinalização: semáforos nos cruzamentos de vias importantes (dois tempos, onda por cruzamento), placas de
//     PARE / dê a preferência nas vias menores e de velocidade máxima nas maiores.
// Hora: a quantidade de carros, ônibus e caminhões segue a curva do dia (picos da manhã e da tarde,
// madrugada vazia, fim de semana mais calmo, caminhão de madrugada); faróis acendem ao anoitecer. Lugar: mão inglesa onde se dirige pela esquerda, limites e
// placas do país (km/h ou mph, PARE / ALTO / STOP), muita moto onde há muita moto, cor de táxi e de ônibus.
//
// Para tirar do projeto: apagar esta pasta e as linhas marcadas com "life" em app.js, engine/world.js,
// engine/worker.js e engine/roads.js. Desligadas, as camadas não custam nada.
//
// Os números que dá para mexer com a simulação rodando estão em TP (tabela TP_DEFS, logo abaixo); quem mostra e
// muda é o painel de trânsito (life/traffic-panel.js).

import * as THREE from 'three';
import { BUSWAY, hash2, sample, Net, laneOffset, junctionCurve, movements, exitLane } from './net.js';

// ------------------------------------------------------------------------------------------------ tabelas
const MAXV = 3000; // capacidade das malhas instanciadas (teto do painel)
// veículos por km de faixa no pico, por classe
const V_DENS = [20, 20, 22, 19, 12, 4.5, 1.5];
// peso de cada classe na escolha do caminho num cruzamento
const ROUTE_W = [6, 5, 4, 3, 2, 0.8, 0];
// curva do dia (0–23 h): fração do pico
const DAY_V = [0.10, 0.06, 0.05, 0.05, 0.08, 0.22, 0.55, 0.90, 1.0, 0.80, 0.70, 0.72, 0.78, 0.74, 0.72, 0.76, 0.86, 1.0, 0.98, 0.80, 0.58, 0.42, 0.30, 0.18];
const END_V = [0.16, 0.12, 0.08, 0.06, 0.05, 0.07, 0.12, 0.22, 0.36, 0.50, 0.62, 0.70, 0.72, 0.68, 0.64, 0.64, 0.66, 0.68, 0.66, 0.60, 0.52, 0.44, 0.34, 0.24];
const BUS_F = [0.15, 0.05, 0.03, 0.03, 0.2, 0.7, 1.0, 1.0, 1.0, 0.8, 0.7, 0.7, 0.7, 0.7, 0.7, 0.8, 0.9, 1.0, 1.0, 0.9, 0.7, 0.6, 0.45, 0.3];
const TRUCK_F = [2.6, 2.8, 2.8, 2.6, 2.2, 1.4, 0.8, 0.5, 0.6, 0.9, 1.0, 1.0, 0.9, 1.0, 1.0, 0.9, 0.6, 0.4, 0.5, 0.8, 1.2, 1.8, 2.2, 2.5];
// parâmetros do painel de trânsito: { id, grupo, nome, descrição, faixa, padrão }. `sig` = muda o plano dos
// semáforos; `pool` = muda quantos veículos cabem (refaz a conta na hora)
const TP_DEFS = [
  { id: 'density', group: 'Volume', name: 'Volume de trânsito', desc: 'multiplica a quantidade de veículos que a hora e as vias pedem', min: 0, max: 10, step: 0.05, def: 1, unit: '×', pool: 1 },
  { id: 'useHour', group: 'Volume', name: 'Seguir a hora do dia', desc: 'desligado, é sempre horário de pico', type: 'bool', def: true, pool: 1 },
  { id: 'maxVeh', group: 'Volume', name: 'Máximo de veículos', desc: 'teto de veículos simulados ao mesmo tempo', min: 20, max: MAXV, step: 10, def: 520, unit: '', pool: 1 },
  { id: 'radius', group: 'Volume', name: 'Raio da área viva', desc: 'distância da câmera até onde há trânsito (limitado aos blocos com rede de vias)', min: 200, max: 2500, step: 50, def: 650, unit: ' m', pool: 1 },
  { id: 'mixCars', group: 'Frota', name: 'Carros', desc: 'peso dos carros e vans no sorteio de cada veículo novo', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'mixMotos', group: 'Frota', name: 'Motos', desc: 'peso das motos (sobre a proporção do país)', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'mixBus', group: 'Frota', name: 'Ônibus', desc: 'peso dos ônibus', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'mixTrucks', group: 'Frota', name: 'Caminhões', desc: 'peso dos caminhões e carretas', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'speed', group: 'Motoristas', name: 'Velocidade', desc: 'sobre a velocidade máxima de cada via', min: 0.3, max: 4, step: 0.05, def: 1, unit: '×' },
  { id: 'accel', group: 'Motoristas', name: 'Aceleração', desc: 'sobre a aceleração de cada tipo de veículo', min: 0.4, max: 2.5, step: 0.05, def: 1, unit: '×' },
  { id: 'gap', group: 'Motoristas', name: 'Distância do veículo da frente', desc: 'maior = mais espaço parado e freada mais cedo', min: 0.5, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'yieldGap', group: 'Motoristas', name: 'Cautela nos cruzamentos', desc: 'folga de tempo exigida de quem vem na preferencial antes de entrar', min: 0.4, max: 2.5, step: 0.05, def: 1, unit: '×' },
  { id: 'laneChange', group: 'Motoristas', name: 'Troca de faixa', desc: 'travado ou lento, tenta a faixa do lado (a troca para virar continua valendo)', type: 'bool', def: true },
  { id: 'react', group: 'Motoristas', name: 'Tempo de reação', desc: 'tempo preso no trânsito até o motorista reconsiderar: trocar de faixa, buscar outra saída, aceitar brecha menor', min: 1, max: 30, step: 1, def: 4, unit: ' s' },
  { id: 'patience', group: 'Motoristas', name: 'Paciência', desc: 'tempo parado (fora do sinal) até o veículo ser retirado da rua', min: 20, max: 300, step: 5, def: 90, unit: ' s' },
  { id: 'busStops', group: 'Motoristas', name: 'Paradas de ônibus', desc: 'ônibus param no ponto a cada poucas quadras', type: 'bool', def: true },
  { id: 'green', group: 'Semáforos', name: 'Tempo de verde', desc: 'sobre o verde de cada cruzamento (que depende das vias)', min: 0.3, max: 3, step: 0.05, def: 1, unit: '×', sig: 1 },
  { id: 'yellow', group: 'Semáforos', name: 'Amarelo', desc: 'duração do amarelo', min: 2, max: 8, step: 0.5, def: 4, unit: ' s', sig: 1 },
  { id: 'allRed', group: 'Semáforos', name: 'Vermelho geral', desc: 'todos fechados entre um tempo e outro, para esvaziar o cruzamento', min: 0, max: 6, step: 0.5, def: 2, unit: ' s', sig: 1 },
  { id: 'trainHeadway', group: 'Trens e metrôs', name: 'Intervalo entre trens', desc: 'tempo entre uma composição e a próxima em cada via', min: 20, max: 300, step: 5, def: 90, unit: ' s' },
  { id: 'trainSpeed', group: 'Trens e metrôs', name: 'Velocidade dos trens', desc: 'sobre 72 km/h (trem), 61 km/h (metrô) e 32 km/h (bonde/VLT)', min: 0.3, max: 2, step: 0.05, def: 1, unit: '×' },
  { id: 'timeScale', group: 'Simulação', name: 'Ritmo da simulação', desc: '0 = parada; 1 = tempo real', min: 0, max: 30, step: 0.25, def: 1, unit: '×' },
];
const TP_STORE = 'mapsgame.traffic.v1';
const TP = Object.fromEntries(TP_DEFS.map((d) => [d.id, d.def]));
try {
  const sv = JSON.parse(globalThis.localStorage?.getItem(TP_STORE) || '{}');
  for (const d of TP_DEFS) if (typeof sv[d.id] === typeof d.def) TP[d.id] = d.type === 'bool' ? sv[d.id] : Math.min(d.max, Math.max(d.min, sv[d.id]));
} catch { /* sem armazenamento */ }
const MIX = { cars: 'mixCars', motos: 'mixMotos', bus: 'mixBus', trucks: 'mixTrucks' };
// plano de um semáforo: verdes próprios do cruzamento (b0, b1) × o ajuste do painel
function tuneCtl(c) { c.g0 = c.b0 * TP.green; c.g1 = c.b1 * TP.green; c.Y = TP.yellow; c.AR = TP.allRed; c.cyc = c.g0 + c.g1 + 2 * (c.Y + c.AR); c.code = -1; }
const tab = (T, h) => { h = ((h % 24) + 24) % 24; const i = Math.floor(h), f = h - i; return T[i] + (T[(i + 1) % 24] - T[i]) * f; };
const WEEKEND = [0, 6].includes(new Date().getDay());
const rnd = Math.random;
const pickW = (items, wOf) => { let t = 0; for (const it of items) t += wOf(it); let r = rnd() * t; for (const it of items) { r -= wOf(it); if (r <= 0) return it; } return items[items.length - 1]; };
const hex = (h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; }; // linear

// país pelo ponto do cenário (caixas aproximadas): mão, unidade, placas, frota
function regionOf(lat, lng) {
  const B = (a, b, c, d) => lat >= a && lat <= b && lng >= c && lng <= d;
  const R = { id: 'eu', left: false, mph: false, rect: false, stop: 'STOP', limits: [110, 90, 50, 50, 50, 30, 50], moto: 0.05, taxi: '#e8c21a', bus: ['#c9cdd2', '#2c5fa8', '#d8d8d8'] };
  if (B(-34, 5.3, -74, -34.7)) Object.assign(R, { id: 'br', stop: 'PARE', limits: [90, 70, 50, 50, 40, 30, 50], moto: 0.2, taxi: '#f2f2f0', bus: ['#1d62b3', '#1f8a4c', '#c8102e', '#e8b40f', '#ef7d1a', '#6a2c8c', '#8a8d91'] });
  else if (B(14, 32.7, -118, -86)) Object.assign(R, { id: 'mx', stop: 'ALTO', limits: [110, 80, 60, 50, 40, 30, 50], moto: 0.12, taxi: '#e83c8c' });
  else if (B(-56, 14, -92, -34)) Object.assign(R, { id: 'la', stop: 'PARE', limits: [100, 80, 60, 50, 40, 30, 50], moto: 0.18, taxi: '#f0c419' });
  else if (B(24.5, 49.5, -125, -66)) Object.assign(R, { id: 'us', mph: true, rect: true, limits: [65, 55, 40, 35, 30, 25, 30], moto: 0.02, taxi: '#f7c81e', bus: ['#e9e9e6', '#2a62ac', '#d9dadc'] });
  else if (B(41.5, 72, -141, -52)) Object.assign(R, { id: 'ca', rect: true, limits: [100, 80, 60, 50, 50, 40, 50], moto: 0.02 });
  else if (B(49.8, 61, -10.8, 1.9)) Object.assign(R, { id: 'uk', left: true, mph: true, limits: [70, 60, 40, 30, 30, 20, 30], moto: 0.03, taxi: '#141414', bus: ['#d11f2a'] });
  else if (B(24, 46, 123, 146)) Object.assign(R, { id: 'jp', left: true, limits: [100, 60, 60, 50, 40, 30, 40], moto: 0.08, taxi: '#1b1b1b', bus: ['#e7e3d6', '#2f8f5b', '#c7d6e8'] });
  else if (B(-48, -9, 112, 180)) Object.assign(R, { id: 'au', left: true, limits: [110, 80, 60, 60, 50, 40, 50], moto: 0.03, taxi: '#f2f2f2' });
  else if (B(5, 37, 60.5, 97.5)) Object.assign(R, { id: 'in', left: true, limits: [100, 80, 60, 50, 40, 30, 40], moto: 0.38, taxi: '#f2c318' });
  else if (B(-11, 20.5, 95, 141) && !B(8.5, 20.5, 105.7, 141)) Object.assign(R, { id: 'sea', left: true, limits: [110, 90, 60, 50, 40, 30, 40], moto: 0.4, taxi: '#3aa0e0' });
  else if (B(-35, -8, 11, 41) || B(-12, 5, 29, 42)) Object.assign(R, { id: 'af', left: true, limits: [120, 100, 60, 60, 50, 40, 50], moto: 0.1, taxi: '#f1f1ef' });
  else if (B(22.1, 22.6, 113.8, 114.5)) Object.assign(R, { id: 'hk', left: true, limits: [110, 80, 50, 50, 50, 30, 50], taxi: '#c8102e', bus: ['#d11f2a', '#e8c21a'] });
  R.ms = R.limits.map((v) => (v * (R.mph ? 1.609 : 1)) / 3.6);
  R.side = R.left ? -1 : 1;
  return R;
}

// ------------------------------------------------------------------------------------------------ malhas
// construtor de geometria facetada: cada face recebe a direção "para fora" e acerta sozinha a ordem dos vértices
class GB {
  constructor(uv = false) { this.p = []; this.n = []; this.c = []; this.u = uv ? [] : null; }
  quad(a, b, c, d, out, col, uv) {
    let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    let nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    let V = [a, b, c, a, c, d], U = uv ? [uv[0], uv[1], uv[2], uv[0], uv[2], uv[3]] : null;
    if (out && nx * out[0] + ny * out[1] + nz * out[2] < 0) { V = [a, c, b, a, d, c]; if (U) U = [uv[0], uv[2], uv[1], uv[0], uv[3], uv[2]]; nx = -nx; ny = -ny; nz = -nz; }
    for (let i = 0; i < 6; i++) {
      this.p.push(V[i][0], V[i][1], V[i][2]); this.n.push(nx, ny, nz);
      const cc = Array.isArray(col[0]) ? col[[a, b, c, d].indexOf(V[i])] : col; this.c.push(cc[0], cc[1], cc[2]);
      if (this.u) this.u.push(U ? U[i][0] : 0, U ? U[i][1] : 0);
    }
    return this.p.length / 3 - 6;
  }
  // caixa orientada: centro, meias-medidas e eixos (padrão: os do mundo)
  box(cx, cy, cz, hx, hy, hz, col, ax = [1, 0, 0], ay = [0, 1, 0], az = [0, 0, 1]) {
    const P = (i, j, k) => [cx + ax[0] * hx * i + ay[0] * hy * j + az[0] * hz * k, cy + ax[1] * hx * i + ay[1] * hy * j + az[1] * hz * k, cz + ax[2] * hx * i + ay[2] * hy * j + az[2] * hz * k];
    const neg = (v) => [-v[0], -v[1], -v[2]];
    this.quad(P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), P(1, -1, 1), ax, col);
    this.quad(P(-1, -1, -1), P(-1, 1, -1), P(-1, 1, 1), P(-1, -1, 1), neg(ax), col);
    this.quad(P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1), ay, col);
    this.quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), neg(ay), col);
    this.quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), az, col);
    this.quad(P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1), neg(az), col);
  }
  // tronco de pirâmide simétrico em x: base (y0, meia largura x0, z da frente/de trás) e topo
  frustum(y0, x0, zf0, zb0, y1, x1, zf1, zb1, col) {
    const b = (sx, z) => [sx * x0, y0, z], t = (sx, z) => [sx * x1, y1, z];
    this.quad(b(-1, zf0), b(1, zf0), t(1, zf1), t(-1, zf1), [0, 0.3, 1], col);
    this.quad(b(-1, zb0), b(1, zb0), t(1, zb1), t(-1, zb1), [0, 0.3, -1], col);
    this.quad(b(1, zb0), b(1, zf0), t(1, zf1), t(1, zb1), [1, 0.3, 0], col);
    this.quad(b(-1, zb0), b(-1, zf0), t(-1, zf1), t(-1, zb1), [-1, 0.3, 0], col);
    this.quad(t(-1, zb1), t(1, zb1), t(1, zf1), t(-1, zf1), [0, 1, 0], col);
  }
  // roda: cilindro de 8 lados com o eixo em x
  wheel(cx, cy, cz, r, hw, col) {
    const N = 8, hub = [col[0] + 0.045, col[1] + 0.045, col[2] + 0.05];
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * 2 * Math.PI, a1 = ((i + 1) / N) * 2 * Math.PI, am = (a0 + a1) / 2;
      const y0 = cy + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r, y1 = cy + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
      this.quad([cx - hw, y0, z0], [cx + hw, y0, z0], [cx + hw, y1, z1], [cx - hw, y1, z1], [0, Math.cos(am), Math.sin(am)], col);
      for (const s of [-1, 1]) this.quad([cx + s * hw, cy, cz], [cx + s * hw, y0, z0], [cx + s * hw, y1, z1], [cx + s * hw, cy, cz], [s, 0, 0], hub);
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.n), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.c), 3));
    if (this.u) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.u), 2));
    return g;
  }
}

const WHITE = [1, 1, 1], TRIM = [0.3, 0.3, 0.31], GLASS = [0.05, 0.065, 0.085], TIRE = [0.02, 0.02, 0.022], DARK = [0.035, 0.035, 0.04];
const LAMP_F = [0.92, 0.9, 0.78], LAMP_R = [0.55, 0.03, 0.02], CARGO = [0.72, 0.72, 0.7];

// faróis, lanternas e o facho no asfalto (malha aditiva, só à noite)
function glowGeo(L, W, one = false) {
  const g = new GB(), z = L / 2 + 0.03, y = 0.68;
  const HL = [3.2, 2.9, 2.2], TL = [1.6, 0.06, 0.03], P0 = [0.6, 0.55, 0.4], P1 = [0, 0, 0];
  for (const sx of one ? [0] : [-1, 1]) {
    const x = sx * (W / 2 - 0.32);
    g.quad([x - 0.17, y - 0.1, z], [x + 0.17, y - 0.1, z], [x + 0.17, y + 0.1, z], [x - 0.17, y + 0.1, z], [0, 0, 1], HL);
    g.quad([x - 0.15, y - 0.07, -z], [x + 0.15, y - 0.07, -z], [x + 0.15, y + 0.11, -z], [x - 0.15, y + 0.11, -z], [0, 0, -1], TL);
  }
  const w0 = one ? 0.5 : W / 2, w1 = w0 + 1.5;
  g.quad([-w0, 0.1, z + 0.4], [w0, 0.1, z + 0.4], [w1, 0.1, z + 15], [-w1, 0.1, z + 15], [0, 1, 0], [P0, P0, P1, P1]);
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
function truckGeo(L, W, semi) {
  const p = new GB(), d = new GB(), cab = semi ? 2.5 : 2.0, zc = L / 2 - cab / 2, top = semi ? 3.9 : 3.3;
  p.box(0, 1.25, zc, W / 2 - 0.05, 0.75, cab / 2, WHITE);                                // cabine
  d.frustum(2.0, W / 2 - 0.07, L / 2 - 0.02, L / 2 - cab + 0.15, 2.85, W / 2 - 0.14, L / 2 - 0.3, L / 2 - cab + 0.15, GLASS);
  p.box(0, 2.88, zc - 0.07, W / 2 - 0.13, 0.04, cab / 2 - 0.2, WHITE);
  const zr = -L / 2, zfBox = L / 2 - cab - (semi ? 0.9 : 0.25);
  d.box(0, (1.15 + top) / 2, (zr + zfBox) / 2, W / 2, (top - 1.15) / 2, (zfBox - zr) / 2, CARGO); // baú
  d.box(0, 0.85, (zr + zfBox) / 2 + 0.3, W / 2 - 0.35, 0.3, (zfBox - zr) / 2 + 0.3, DARK);         // chassi
  const axles = semi ? [L / 2 - 1.3, L / 2 - 4.0, L / 2 - 5.2, -L / 2 + 3.4, -L / 2 + 2.2, -L / 2 + 1.0] : [L / 2 - 1.2, -L / 2 + 2.6, -L / 2 + 1.5];
  for (const sx of [-1, 1]) {
    d.box(sx * (W / 2 - 0.35), 0.8, L / 2 + 0.012, 0.2, 0.1, 0.012, LAMP_F); d.box(sx * (W / 2 - 0.25), 1.0, zr - 0.012, 0.18, 0.09, 0.012, LAMP_R);
    for (const z of axles) d.wheel(sx * (W / 2 - 0.12), 0.5, z, 0.5, 0.17, TIRE);
  }
  d.box(0, 0.55, L / 2 + 0.01, W / 2 - 0.05, 0.15, 0.03, TRIM);
  d.box(0, 1.1, L / 2 + 0.012, W / 2 - 0.6, 0.22, 0.012, DARK);
  return [p.build(), d.build()];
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

const CAR_COL = [['#e9e9e6', 30], ['#b9bcc0', 21], ['#101113', 17], ['#5b5f64', 14], ['#a3141a', 6], ['#1d3f7a', 5], ['#3b2416', 1.5], ['#c9b48a', 1.5], ['#2f5a3c', 1.2], ['#d4611c', 0.9], ['#e0b81c', 0.9], ['#7a1f3d', 1]];
const TRUCK_COL = [['#ececea', 50], ['#b9bcc0', 10], ['#a3141a', 12], ['#1d3f7a', 12], ['#e0a41c', 6], ['#2f6a3c', 6], ['#e86a1c', 4]];
const MOTO_COL = [['#101113', 30], ['#a3141a', 25], ['#1d3f7a', 14], ['#e9e9e6', 14], ['#d4611c', 8], ['#2f8a3c', 5], ['#e0b81c', 4]];

// tipos de veículo: medidas, aceleração (m/s²), fator sobre a velocidade da via
const KIND = { hatch: 'cars', sedan: 'cars', suv: 'cars', pickup: 'cars', van: 'cars', bus: 'bus', truck: 'trucks', semi: 'trucks', moto: 'motos', motobox: 'motos' };
const mkTypes = () => [
  { id: 'hatch', L: 3.9, W: 1.72, acc: 2.4, vf: 1, geo: carGeo({ L: 3.9, W: 1.72, H: 1.5, belt: 0.88, hood: 0.95, trunk: 0.12, rakeF: 0.55, rakeR: 0.25 }) },
  { id: 'sedan', L: 4.5, W: 1.78, acc: 2.4, vf: 1, geo: carGeo({ L: 4.5, W: 1.78, H: 1.45, belt: 0.86, hood: 1.15, trunk: 0.95, rakeF: 0.6, rakeR: 0.5 }) },
  { id: 'suv', L: 4.6, W: 1.86, acc: 2.3, vf: 1, geo: carGeo({ L: 4.6, W: 1.86, H: 1.72, belt: 1.0, hood: 1.1, trunk: 0.12, rakeF: 0.5, rakeR: 0.2, clr: 0.28, wr: 0.36 }) },
  { id: 'pickup', L: 5.2, W: 1.9, acc: 2.1, vf: 0.97, geo: carGeo({ L: 5.2, W: 1.9, H: 1.78, belt: 1.02, hood: 1.25, trunk: 1.75, rakeF: 0.45, rakeR: 0.08, clr: 0.3, wr: 0.38 }) },
  { id: 'van', L: 5.0, W: 1.95, acc: 1.9, vf: 0.95, geo: vanGeo(5.0, 1.95, 2.15) },
  { id: 'bus', L: 12, W: 2.55, acc: 1.1, vf: 0.85, geo: busGeo(12, 2.55) },
  { id: 'truck', L: 7.6, W: 2.4, acc: 1.0, vf: 0.82, geo: truckGeo(7.6, 2.4, false) },
  { id: 'semi', L: 15.5, W: 2.6, acc: 0.7, vf: 0.78, geo: truckGeo(15.5, 2.6, true) },
  { id: 'moto', L: 2.0, W: 0.75, acc: 3.2, vf: 1.08, moto: true, geo: motoGeo(false) },
  { id: 'motobox', L: 2.0, W: 0.75, acc: 3.0, vf: 1.05, moto: true, geo: motoGeo(true) },
];

function radialTex(stops) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const x = cv.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [o, c] of stops) gr.addColorStop(o, c);
  x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// estado de um tempo do semáforo: 0 verde, 1 amarelo, 2 vermelho
function sigState(ctl, ph, t) {
  if (ph < 0) return 0;
  const tt = (t + ctl.off) % ctl.cyc, s = ph === 0 ? 0 : ctl.g0 + ctl.Y + ctl.AR, g = ph === 0 ? ctl.g0 : ctl.g1;
  return tt < s ? 2 : tt < s + g ? 0 : tt < s + g + ctl.Y ? 1 : 2;
}

// ------------------------------------------------------------------------------------------------ veículos
// Regras de cruzamento (uma só para todos os casos): cada movimento é um segmento da entrada de um braço à
// saída de outro; dois movimentos conflitam se os segmentos se cruzam ou chegam ao mesmo braço. Só entra na
// área do cruzamento quem não conflita com quem já está nela, e dá a vez a quem tem preferência e vem chegando
// (via preferencial sobre PARE; quem segue reto sobre quem cruza a contramão para virar).
function segX(ax, az, bx, bz, cx, cz, dx, dz) {
  const d1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax), d2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const d3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx), d4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  return d1 * d2 < 0 && d3 * d4 < 0;
}
const movX = (f1, t1, f2, t2) => f1 !== f2 && (t1 === t2 || segX(f1.inX, f1.inZ, t1.outX, t1.outZ, f2.inX, f2.inZ, t2.outX, t2.outZ));
// amarelo ou vermelho geral logo depois do verde deste tempo (quem ficou esperando para virar conclui aqui)
function sigClear(ctl, ph, t) {
  const tt = (t + ctl.off) % ctl.cyc, e = (ph === 0 ? 0 : ctl.g0 + ctl.Y + ctl.AR) + (ph === 0 ? ctl.g0 : ctl.g1);
  return tt >= e && tt < e + ctl.Y + ctl.AR;
}

// reserva da área do cruzamento: vale enquanto o veículo não tiver saído inteiro dela
const boxLive = (b, now) => b.a.alive && now - b.t < 40 && (b.a.edge === b.from.edge || (b.a.edge === b.to.edge && b.a.s - b.a.L / 2 < b.to.sd + 1));

class Vehicles {
  constructor(L) {
    this.L = L; this.list = []; this.busy = new Set(); this.fill = 2; this.spawnT = 0; this.pool = []; this.poolW = 0; this.target = 0; this.grid = new Map(); this.draw = []; this.nDraw = 0; this.nNear = 0;
    this.group = new THREE.Group(); L.ctx.scene.add(this.group);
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
    this.types = mkTypes();
    for (const T of this.types) {
      T.list = [];
      const mk = (geo, mat) => { const m = new THREE.InstancedMesh(geo, mat, MAXV); m.count = 0; m.frustumCulled = false; this.group.add(m); return m; };
      T.paint = mk(T.geo[0], this.matPaint); T.detail = mk(T.geo[1], this.matDetail); T.glow = mk(glowGeo(T.L, T.W, T.moto), this.matGlow);
      T.paint.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAXV * 3), 3);
      T.detail.instanceMatrix = T.paint.instanceMatrix; T.glow.instanceMatrix = T.paint.instanceMatrix;
      T.paint.receiveShadow = true; T.detail.receiveShadow = true; T.glow.renderOrder = 3;
    }
    this.shadow = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.matShadow, MAXV);
    this.shadow.count = 0; this.shadow.frustumCulled = false; this.shadow.renderOrder = 2; this.group.add(this.shadow);
    this.T = Object.fromEntries(this.types.map((t) => [t.id, t]));
  }
  dispose() {
    this.L.ctx.scene.remove(this.group);
    for (const a of this.list) { this.unq(a); this.release(a); a.alive = false; }
    for (const T of this.types) { for (const g of T.geo) g.dispose(); T.glow.geometry.dispose(); T.paint.dispose(); T.detail.dispose(); T.glow.dispose(); }
    this.shadow.geometry.dispose(); this.shadow.dispose(); this.matShadow.map.dispose();
    for (const m of [this.matPaint, this.matDetail, this.matGlow, this.matShadow]) m.dispose();
  }
  unq(a) { const q = a.edge.q[a.di], i = q.indexOf(a); if (i < 0) return; q.splice(i, 1); for (let j = i; j < q.length; j++) q[j].qi = j; } // a fila continua com os índices certos
  release(a) { const n = a.hold; if (!n) return; a.hold = null; const i = n.box.findIndex((b) => b.a === a); if (i >= 0) n.box.splice(i, 1); }

  onRelink() {
    for (let i = this.list.length - 1; i >= 0; i--) { const a = this.list[i]; a.hold = null; a.route.length = 0; a.rEnd = false; a.cv = null; if (a.edge.dead) this.remove(a, true); }
    this.busy = new Set(this.list.map((a) => a.edge));
    this.spawnT = 0;
    if (this.list.length < 10) this.fill = 2;
  }
  remove(a, deadEdge = false) {
    if (!deadEdge) this.unq(a);
    this.release(a); a.alive = false;
    const T = a.T, l = T.list.pop();
    if (l !== a) { T.list[a.slot] = l; l.slot = a.slot; T.paint.instanceColor.setXYZ(l.slot, l.col[0], l.col[1], l.col[2]); T.paint.instanceColor.needsUpdate = true; }
    const g = this.list.pop(); if (g !== a) { this.list[a.gi] = g; g.gi = a.gi; }
  }

  // sorteia o tipo conforme a via, a hora e o lugar
  pickType(e, h) {
    const K = this.L.kinds;
    if (e.cls === BUSWAY) return K.has('bus') && TP.mixBus > 0 ? this.T.bus : null;
    const R = this.L.region, big = e.rank >= 5 ? 2.5 : e.rank <= 1 ? 0.3 : 1, tf = tab(TRUCK_F, h), mt = R.moto * 100;
    const W = [['hatch', 30], ['sedan', 26], ['suv', 18], ['pickup', 6], ['van', 5 + tf], ['bus', e.rank >= 2 && e.rank <= 4 ? 4.5 * tab(BUS_F, h) : e.rank === 1 ? 0.6 * tab(BUS_F, h) : 0.8],
      ['truck', 3 * tf * big], ['semi', e.rank >= 4 ? 1.1 * tf * big : 0], ['moto', mt * (R.moto > 0.1 ? 0.55 : 1)], ['motobox', R.moto > 0.1 ? mt * 0.45 : 0]];
    for (const w of W) w[1] *= TP[MIX[KIND[w[0]]]];
    const ok = W.filter((w) => w[1] > 0 && K.has(KIND[w[0]]));
    return ok.length ? this.T[pickW(ok, (w) => w[1])[0]] : null;
  }
  // um tipo foi desligado: os veículos dele saem da rua
  purge() { const K = this.L.kinds; for (let i = this.list.length - 1; i >= 0; i--) if (!K.has(KIND[this.list[i].T.id])) this.remove(this.list[i]); }
  pickColor(T) {
    const R = this.L.region, j = 0.85 + rnd() * 0.3;
    let c;
    if (T.id === 'bus') c = hex(R.bus[(rnd() * R.bus.length) | 0]);
    else if (T.id === 'sedan' && rnd() < 0.12) c = hex(R.taxi);
    else c = hex(pickW(T.moto ? MOTO_COL : T.id === 'truck' || T.id === 'semi' || T.id === 'van' ? TRUCK_COL : CAR_COL, (w) => w[1])[0]);
    return [c[0] * j, c[1] * j, c[2] * j];
  }
  // distância do eixo até o meio da faixa (positivo = à direita de quem anda); faixa 0 = a de dentro (junto ao eixo)
  laneOff(e, lane, cor, a) { return laneOffset(e, lane, cor, a.mo, this.L.region.side); }
  conflict(a, b) {
    if (a.cor !== b.cor) { const c = a.cor ? b : a; return c.laneOld >= 0 && c.lane + c.laneOld === 1; }  // carro cruzando o corredor das motos
    if (a.cor) return true;
    return b.lane === a.lane || b.laneOld === a.lane || (a.laneOld >= 0 && b.lane === a.laneOld);        // trocando de faixa ocupa as duas
  }

  spawn(h, frustum, cam) {
    if (!this.poolW) return false;
    let r = rnd() * this.poolW, e = null;
    for (const it of this.pool) { r -= it.w; if (r <= 0) { e = it.e; break; } }
    if (!e || e.dead) return false;
    const T = this.pickType(e, h);
    if (!T || T.list.length >= MAXV) return false;
    const dir = e.ow || (rnd() < 0.5 ? 1 : -1), di = dir > 0 ? 0 : 1, en = dir > 0 ? e.enb : e.ena;
    const lo = T.L / 2 + 1, hi = e.len - en.sl - T.L / 2 - 1.5;      // nunca nasce depois da linha de retenção
    if (hi < lo) return false;
    const s = lo + rnd() * (hi - lo), heavy = T.id === 'bus' || T.id === 'truck' || T.id === 'semi';
    const a = { T, edge: e, dir, di, s, k: 0, lane: 0, laneOld: -1, cor: false, mo: T.moto ? 0.5 * (rnd() - 0.5) : 0, heavy, v: 0, alive: true, sc: 0, dying: false, hold: null,
      route: [], rEnd: false, cv: null, sig: false, blk: 0, replan: false, stopped: false, wt: 0, slowT: 0, off: 0, ol: 0, yaw: 0, g: 0, x: 0, y: 0, z: 0, has: false,
      bus: T.id === 'bus' ? 150 + rnd() * 350 : 0, dwell: 0, L: T.L, col: null, qi: 0, hx: 0, hz: 0, lcT: rnd() * 1.5 };
    a.fac = (0.84 + rnd() * 0.24) * T.vf;
    a.lane = heavy ? e.nd - 1 : (rnd() * e.nd) | 0;
    a.cor = !!T.moto && e.nd >= 2;
    for (const b of e.q[di]) if (Math.abs(b.s - s) < (a.L + b.L) / 2 + 7 && (this.conflict(a, b) || b.laneOld >= 0)) return false;
    const p = sample(e, dir > 0 ? s : e.len - s, a);
    if (this.fill <= 0) {
      const dx = p.x - cam.x, dz = p.z - cam.z;
      if (dx * dx + dz * dz < 350 * 350 && frustum.containsPoint(V3.set(p.x, p.y + 1, p.z))) return false;
    }
    { // destino: um rumo geral (o do trecho em que nasce, com algum desvio) que ele persegue a cada cruzamento
      const r = (rnd() - 0.5) * 2.1, cr = Math.cos(r), sr = Math.sin(r), tx = p.tx * dir, tz = p.tz * dir;
      a.hx = tx * cr - tz * sr; a.hz = tx * sr + tz * cr;
    }
    a.v = this.L.region.ms[e.cls] * a.fac * TP.speed * 0.6;
    a.off = this.laneOff(e, a.lane, a.cor, a);
    a.col = this.pickColor(T);
    a.slot = T.list.length; T.list.push(a); a.gi = this.list.length; this.list.push(a);
    T.paint.instanceColor.setXYZ(a.slot, a.col[0], a.col[1], a.col[2]); T.paint.instanceColor.needsUpdate = true;
    e.q[di].push(a); this.busy.add(e);
    return true;
  }

  // próximo trecho depois de (e, dir) para quem está na faixa `lane`. Conversão só da faixa certa: para o lado
  // de dentro (esquerda na mão direita) pela faixa de dentro, para o lado de fora pela faixa de fora. Com
  // `strict` (não há mais espaço para trocar de faixa) só valem os movimentos permitidos da faixa atual.
  // `re` = saída que ele tinha escolhido e está parada: reconsidera, pesando contra ela e contra as saídas com fila
  pick(a, e, dir, lane, strict, re = null) {
    const c = [];
    let anyLegal = false;
    for (const m of movements(e, dir, this.L.region.side, this.L.region.ms)) {
      const { en, cs, ts, inner } = m;
      const f = en.edge;
      if (f.cls === BUSWAY && a.T.id !== 'bus') continue;
      const legal = m.need < 0 || lane === m.need;
      let w = ROUTE_W[f.cls] * (cs > 0.7 ? 1 : cs > -0.3 ? 0.3 : 0.08) * (f.cls === e.cls ? 2 : 1);
      if (f.cls === BUSWAY) w = 20;
      if (a.heavy && a.T.id !== 'bus' && f.rank <= 1) w *= 0.15;
      if (f.cls !== BUSWAY) {
        const al = en.dx * a.hx + en.dz * a.hz;                              // quanto esse braço leva para o destino
        w *= 0.12 + 1.9 * Math.max(0, al) ** 2 + (al > 0 ? 0.25 : 0);
        const fn = en.end === 0 ? f.nb : f.na;
        if (fn.e.length === 1 && !fn.open) w *= 0.03;                        // não entra em rua sem saída
      }
      if (re) {
        let jam = 0; const q = f.q[en.end === 0 ? 0 : 1];
        for (const b of q) if (b.s < 90 && b.v < 1) jam++;
        w = (w + 0.3) / (1 + 1.5 * jam) * (f === re ? 0.05 : 1);              // a parada quase nunca; as outras, quanto mais livres melhor
      }
      c.push({ en, w, cs, ts, inner, legal, m }); anyLegal ||= legal;
    }
    if (!c.length) return null;
    const p = pickW(strict && anyLegal ? c.filter((x) => x.legal) : c, (x) => x.w), f = p.en.edge;
    return { edge: f, dir: p.en.end === 0 ? 1 : -1, en: p.en, turn: Math.acos(Math.min(1, Math.max(-1, p.cs))), inner: p.ts !== 0 && p.inner, st: p.ts === 0,
      lane: exitLane(e, p.m.need >= 0 ? p.m.need : lane, p.m, this.L.region.side),   // em frente: segue na faixa que está à sua frente
      need: p.m.need, ra: p.m.ra, rb: p.m.rb, vc: p.m.vc, m: p.m };                                    // faixa em que tem de estar antes; transição da alça
  }
  plan(a) {
    const r = a.route;
    while (r.length < 3) {
      const l = r[r.length - 1], e = l ? l.edge : a.edge;
      const h = this.pick(a, e, l ? l.dir : a.dir, l ? l.lane : a.lane, l ? e.len < 50 : e.len - a.s < 50);
      if (!h) { a.rEnd = true; break; }
      r.push(h);
    }
  }

  // tem de parar na linha de retenção do nó da frente? 0 = segue, 1 = dá a vez, 2 = sinal fechado
  mustStop(a, n, en, nx, dist, now, far = -1, peek = false) {   // peek: só consulta (o nó seguinte de um trecho curto), sem reservar nem parar no PARE   // far >= 0: linha de espera `far` m antes do trecho que chega ao nó (alça que já anda na faixa da pista)
    const out = nx.en, ctl = n.ctl && en.ph >= 0 ? n.ctl : null, inner = nx.inner;
    if (ctl) {
      const st = sigState(ctl, en.ph, now);
      if (st === 1 && dist > (a.v * a.v) / 7 && !(inner && a.wt > 2)) return 2;
      if (st === 2 && !(inner && a.wt > 2 && sigClear(ctl, en.ph, now))) return 2;
    }
    if (n.ve < 3) return 0;
    if (en.fz && far < 0 && !ctl) return 0;                                    // já deu a preferência lá atrás: aqui é só mais um na faixa
    if (dist > (a.v * a.v) / 5 + 10) return 0;                                 // ainda longe: decide quando chegar perto
    if (en.stop === 1 && !a.stopped && !peek) { if (a.v < 0.7 && dist < 2.6) a.stopped = true; else return 1; }
    const box = n.box;
    for (let i = box.length - 1; i >= 0; i--) {
      const b = box[i];
      if (!boxLive(b, now)) { box.splice(i, 1); continue; }
      if (b.a === a) continue;
      // IMPASSE: ele reservou o cruzamento mas está parado porque EU (ou a fila que eu puxo) estou fisicamente no
      // caminho dele — esperar a reserva dele seria esperar para sempre. Quem está na frente sai primeiro.
      const g = b.a.gl; if (g && b.a.v < 0.3 && (g === a || (g.edge === a.edge && g.dir === a.dir && g.s <= a.s))) continue;
      // CONFLUÊNCIA em zíper: entre as duas pistas que se juntam quem decide a vez é o zíper (o mais perto do nó), não a reserva
      if (en.mg && b.to === out && en.mg.some((m) => m.o === b.from)) continue;
      if ((b.from.end === 0 ? b.from.edge.na : b.from.edge.nb) !== n) { if (b.a.edge === a.edge && b.a.dir === a.dir) continue; return 1; }   // cruzamento composto: alguém atravessando o nó colado neste (se vai à minha frente, é só o veículo da frente)
      if (!ctl && !en.stop && b.from.stop && b.to === out) continue;            // tenho a preferência e ele entra na MINHA via: não paro (se estiver à frente, é só o veículo da frente)
      if (movX(en, out, b.from, b.to)) return 1;
    }
    // quem tem preferência e vem chegando
    const gapT = (a.wt > 3 * TP.react ? 2.5 : 4.5) * TP.yieldGap;
    for (const o of n.e) {
      if (o === en || !o.arr || o.edge.cls > BUSWAY) continue;
      if (ctl && o.ph >= 0 && sigState(n.ctl, o.ph, now) === 2) continue;
      const prio = !ctl && (en.stop ? 1 : 0) !== (o.stop ? 1 : 0) ? !!en.stop : 0;   // true: eu dou a vez; false: ele; 0: empate
      if (prio === false) continue;
      // quem vem por esse braço — e, se o trecho é curto, quem vem mais atrás na mesma via (até ~150 m)
      const off = far < 0 ? 0 : far + en.edge.len;                             // quanto antes do nó eu entro na pista dele
      for (let u = o, base = -o.sl, h = 0; u && h < 4 && base < 150 + off; base += u.edge.len, u = u.up, h++) {
        const q = u.edge.q[u.end === 0 ? 1 : 0];
        for (let j = 0; j < q.length && (j < 2 || far >= 0); j++) {
          const b = q[j], bn = b.route[h];
          const db = base + u.edge.len - b.s - off;
          if (far >= 0) {                                                        // entro na faixa da ponta, antes do nó
            if (db < -6 || (b.lane !== nx.lane && !(h === 0 && bn && bn.lane === nx.lane))) continue;   // já passou do meu ponto de entrada, ou vem em outra faixa
            if (b.v < 1.5) { if (db < 8) return 1; continue; }                     // parado bem onde eu entraria
          }
          if (b.hold === n || b.v < 1.5 || (!bn && h === 0)) continue;
          if (prio === 0 && !(bn && inner && !bn.inner)) continue;               // empate: só quem cruza a contramão dá a vez

          if (db < b.v * gapT + 4 && (!bn || movX(en, out, o, bn.en))) return 1;
        }
      }
    }
    if (far >= 0 || peek) return 0;
    if (a.zipT === now) return 1;                                              // atrás de alguém no zíper: a vez é dele
    box.push({ a, from: en, to: out, t: now }); a.hold = n;
    return 0;
  }

  // curva dentro do cruzamento: da faixa em que está (no fim do trecho) até a faixa de destino (no começo do próximo)
  curve(a, e, dir, en, nx) {
    const f = nx.edge;
    a.cv = junctionCurve(e, dir, en, f, nx.dir, nx.en, a.off, a.ol, this.laneOff(f, nx.lane, a.T.moto && f.nd >= 2, a), nx.ra, nx.rb);
    a.cv.vc = nx.vc;
  }

  update(dt, h, frustum, cam, focus, night) {
    const L = this.L, R = L.region, now = L.t, net = L.net;
    if (this.fill > 0) this.fill -= dt;
    // ---- população: quanto cabe agora (hora × vias em volta) e onde nascer
    if ((this.spawnT -= dt) <= 0) {
      this.spawnT = 1.5;
      const f = (TP.useHour ? tab(WEEKEND ? END_V : DAY_V, h) : 1) * TP.density, fb = (TP.useHour ? tab(BUS_F, h) : 1) * TP.density;
      this.pool = []; this.poolW = 0;
      for (const e of net.edges) {
        if (e.cls > BUSWAY || e.len < 30) continue;
        const d = Math.hypot(e.mx - focus.x, e.mz - focus.z);
        if (d > TP.radius) continue;
        const w = (e.len / 1000) * (e.ow ? e.eff : e.lanes) * V_DENS[e.cls] * (e.cls === BUSWAY ? fb : f);
        this.pool.push({ e, w }); this.poolW += w;
      }
      this.target = Math.min(MAXV, TP.maxVeh, Math.round(this.poolW));
    }
    for (let i = this.fill > 0 ? 60 : 4; i > 0 && this.list.length < this.target; i--) this.spawn(h, frustum, cam);
    let extra = this.list.length - this.target - 8;

    // ---- filas por trecho e sentido, da frente para trás
    for (const e of this.busy) {
      if (!e.q[0].length && !e.q[1].length) { this.busy.delete(e); continue; }
      for (const q of e.q) {
        for (let i = 1; i < q.length; i++) { const a = q[i]; let j = i - 1; while (j >= 0 && q[j].s < a.s) { q[j + 1] = q[j]; j--; } q[j + 1] = a; }
        for (let i = 0; i < q.length; i++) q[i].qi = i;
      }
    }

    // ---- grade de posições: rede de segurança contra qualquer veículo de outro trecho no caminho
    const GR = this.grid;
    if (GR.size > 3000) GR.clear(); else for (const c of GR.values()) c.length = 0;
    for (const l of [this.list, L.trains ? L.trains.agents : null]) if (l) for (const a of l) { if (!a.has) continue; const key = Math.floor(a.x / 16) * 8192 + Math.floor(a.z / 16); let c = GR.get(key); if (!c) GR.set(key, (c = [])); c.push(a); }

    // ---- cada veículo
    for (let i = this.list.length - 1; i >= 0; i--) {
      const a = this.list[i]; let e = a.edge;
      // TRÂNSITO PARADO HÁ TEMPO: o motorista muda de ideia. Se o cruzamento à frente tem outra saída, escolhe de
      // novo, fugindo da que não anda (e das que também têm fila); a troca de faixa para a nova saída vem depois,
      // pela regra normal. Sem alternativa (via sem saídas), continua na fila.
      if (a.jam > TP.react && !a.cv && !a.dying && a.route.length && now >= (a.reT || 0)) {
        a.reT = now + TP.react * (0.6 + 0.6 * rnd());
        const old = a.route[0], h = this.pick(a, e, a.dir, a.lane, e.len - a.s < 50, old.edge);
        if (h && h.edge !== old.edge) { this.release(a); a.route.length = 0; a.route.push(h); a.rEnd = false; a.replan = false; a.jam = 0; }
      }
      if (a.route.length < 3 && !a.rEnd) this.plan(a);
      const nx = a.route[0], n = a.dir > 0 ? e.nb : e.na, en = a.dir > 0 ? e.enb : e.ena, rem = e.len - a.s, zr = Math.min(nx ? nx.ra : en.sd, e.len * 0.45);
      if (nx && nx.st && nx.m.need < 0) nx.lane = exitLane(e, a.lane, nx.m, R.side);   // em frente: segue na faixa que está à sua frente
      let vmax = R.ms[e.cls] * a.fac * TP.speed;
      if (e.ramp) vmax = Math.min(vmax, 12.5);
      if (a.vl < vmax) vmax = a.vl;                                         // curva do próprio eixo
      if (a.cv && a.cv.vc < vmax) vmax = a.cv.vc * TP.speed;                // dentro da curva do nó: a velocidade que o raio permite
      // ---- o que há à frente: veículo na mesma faixa (neste trecho ou nos próximos do caminho), retenção, sinal
      let gap = Infinity, vl = 0, why = 0; const q = e.q[a.di]; let lead = null; a.blk = 0;
      for (let j = a.qi - 1; j >= 0 && j >= a.qi - 6; j--) { const b = q[j];
        // mesma faixa — ou faixa vizinha que vai afunilar na mesma faixa do próximo trecho (um de cada vez)
        if (this.conflict(a, b) || (nx && rem < 45 && !a.cor && !b.cor && b.route[0] && b.route[0].edge === nx.edge && b.route[0].lane === nx.lane) ||
            (a.cor !== b.cor && rem < 35 && (a.cor ? b.lane : a.lane) <= 1)) { gap = b.s - b.L / 2 - a.s - a.L / 2; vl = b.v; a.blk = 1; lead = b; break; }   // perto do cruzamento a moto não fica ao lado de carro
      }
      // entrelaçamento: na pista vizinha que converge para o mesmo nó, quem está mais perto do nó passa primeiro (zíper)
      if (en.mg && a.has) {
        const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
        for (const m of en.mg) {
          if (rem > m.z + 12 || (m.o.stop && !en.stop)) continue;               // a preferência é minha: quem entra é que espera
          const o = m.o, f = o.edge, q2 = f.q[o.end === 0 ? 1 : 0];
          for (let j = 0; j < q2.length && j < 5; j++) {
            const b = q2[j], rb = f.len - b.s; if (rb > m.z + 12) break;
            if (!b.has || rb > rem || (rb === rem && b.gi > a.gi) || (b.v < 0.3 && a.wt > 3)) continue;   // parado há tempo não segura o zíper (o que estiver fisicamente à frente ainda vale)
            if (Math.abs((b.x - a.x) * fz - (b.z - a.z) * fx) > (a.T.W + b.T.W) / 2 + 1.3 + 0.6 * rem * m.sn) continue;      // não está (nem vai ficar) no meu caminho
            const g2 = rem - rb - (a.L + b.L) / 2;
            if (g2 < gap) { gap = g2; vl = b.v; a.blk = 7; lead = b; }
            if (g2 < 10) { a.zipT = now; if (a.hold === n && b.hold !== n) this.release(a); }    // ele passa antes: não seguro o cruzamento
          }
        }
      }
      if (a.cor) { // corredor: só se o trânsito ao lado está lento é que a moto reduz
        const b = q[a.qi - 1]; if (b && !b.cor && b.s - a.s < 25 && b.v < 4) vmax = Math.min(vmax, b.v + 5.5);
      }
      if (gap === Infinity) {
        let d = rem, full = false;
        for (let r = 0; r < a.route.length && d < 110 && gap === Infinity; r++) {
          const hp = a.route[r], f = hp.edge, q2 = f.q[hp.dir > 0 ? 0 : 1], cor2 = a.T.moto && f.nd >= 2;
          for (let j = q2.length - 1; j >= 0 && j >= q2.length - 4; j--) {
            const b = q2[j];
            if (cor2 ? b.cor : !b.cor && (f.nd === 1 || b.lane === hp.lane || b.laneOld === hp.lane)) {
              gap = d + b.s - b.L / 2 - a.L / 2; vl = b.v; a.blk = 2; lead = b;
              if (r === 0 && b.s - b.L / 2 < a.L + 3 && b.v < 1.5) full = true;           // não cabe do outro lado
              break;
            }
          }
          if (gap === Infinity && r + 1 < a.route.length) {                                 // sinal fechado mais adiante
            const n2 = hp.dir > 0 ? f.nb : f.na, e2 = hp.dir > 0 ? f.enb : f.ena;
            if (n2.ctl && e2.ph >= 0 && sigState(n2.ctl, e2.ph, now) === 2) { gap = d + f.len - e2.sl - a.L / 2 + 1.2; vl = 0; a.blk = 3; lead = null; why = 2; }
          }
          d += f.len;
        }
        const dist = e.len - en.sl - a.L / 2 - a.s;
        // NÃO PARAR SOBRE O CRUZAMENTO: se o próximo trecho é curto demais para o veículo caber antes da retenção do
        // nó seguinte (ilha, canteiro, cruzamentos colados), os dois nós são UM cruzamento só — só entra quem consegue
        // sair do outro lado: sem fila parada depois dele e sem ter de dar a vez (ou sinal fechado) no segundo nó.
        if (nx && n.ve >= 3 && dist < 40 && a.hold !== n) for (let r = 0; r < 2 && !full; r++) {
          const hp = a.route[r], h2 = a.route[r + 1]; if (!h2) break;
          const f = hp.edge, n2 = hp.dir > 0 ? f.nb : f.na, e2 = hp.dir > 0 ? f.enb : f.ena;
          if (n2.ve < 3 || f.len - e2.sl - 0.5 * hp.en.sd >= a.L + 1) break;
          const q3 = h2.edge.q[h2.dir > 0 ? 0 : 1], b = q3[q3.length - 1];
          if (b && b.v < 1.5 && b.s - b.L / 2 < a.L + 3 && (h2.edge.nd === 1 || b.lane === h2.lane)) full = true;
          else if (this.mustStop(a, n2, e2, h2, 0, now, -1, true)) full = true;
        }
        if (nx && dist > -1 && dist < 110 && a.hold !== n) {
          const st = full && n.ve >= 3 ? 1 : this.mustStop(a, n, en, nx, dist, now);
          if (st) { why = st; if (dist + 1.2 < gap) { gap = dist + 1.2; vl = 0; a.blk = full ? 5 : 3 + st * 3; } }
        }
        if (en.fy && dist > -1 && dist < 110) {                                 // alça: dá a preferência antes de entrar na faixa da pista, trechos antes do nó
          const fy = en.fy, hp = a.route[fy.k], pv = a.route[fy.k - 1];
          if (hp && pv && pv.edge === fy.en.edge && this.mustStop(a, fy.n, fy.en, hp, dist, now, fy.d - fy.en.edge.len) && dist + 1.2 < gap) { why = 1; gap = dist + 1.2; vl = 0; a.blk = 6; }
        }
        if (nx && nx.vc * TP.speed < vmax) { const vt = nx.vc * TP.speed; vmax = Math.min(vmax, Math.sqrt(vt * vt + 3.2 * Math.max(0, rem - zr))); }   // chega à curva do nó na velocidade dela
        if (nx) { let vn = R.ms[nx.edge.cls] * a.fac * TP.speed; if (nx.edge.ramp) vn = Math.min(vn, 12.5); if (vn < vmax) vmax = Math.min(vmax, Math.sqrt(vn * vn + 4 * rem)); } // próximo trecho mais lento: freia antes
        if (!nx && !n.open && n.e.length === 1) vmax = Math.min(vmax, Math.sqrt(9 + 3 * Math.max(0, rem - 4)));
      }
      // qualquer outro veículo (de outro trecho ou sentido) dentro do corredor logo à frente: trata como o da frente
      if (a.has) {
        const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw), gx = Math.floor(a.x / 16), gz = Math.floor(a.z / 16), reach = 2.5 + a.v * 0.6;
        for (let ix = gx - 1; ix <= gx + 1; ix++) for (let iz = gz - 1; iz <= gz + 1; iz++) {
          const cell = GR.get(ix * 8192 + iz); if (!cell) continue;
          for (const b of cell) {
            if (b === a || !b.alive || (b.edge === e && b.dir === a.dir) || Math.abs(b.y - a.y) > 2.5) continue;
            if (en.mg && !b.cv && (b.dir > 0 ? b.edge.nb : b.edge.na) === n && b.edge.len - b.s > rem && en.mg.some((m) => m.o.edge === b.edge)) continue; // no zíper ele vem atrás de mim
            const dx = b.x - a.x, dz = b.z - a.z, fw = dx * fx + dz * fz; if (fw <= 0) continue;
            const bx = Math.sin(b.yaw), bz = Math.cos(b.yaw), co = fx * bx + fz * bz; if (co < -0.7) continue;       // vindo de frente: cada um na sua mão
            const ac = Math.abs(co), as = Math.sqrt(1 - ac * ac), hb = ac * b.L / 2 + as * b.T.W / 2, wb = as * b.L / 2 + ac * b.T.W / 2;
            const g2 = fw - hb - a.L / 2;
            if (g2 > reach || g2 < -1.2 || Math.abs(dx * fz - dz * fx) > a.T.W / 2 + wb + 0.25) continue;
            // os dois se veem à frente (caminhos que se juntam): segue quem está mais adiantado
            const bf = -(dx * bx + dz * bz);
            if (bf > 0 && Math.abs(dx * bz - dz * bx) < b.T.W / 2 + as * a.L / 2 + ac * a.T.W / 2 + 0.25 && (fw < bf || (fw === bf && a.gi < b.gi))) continue;
            // RODA TRAVADA: A parado por B, B por C, … e alguém por A (ilha apertada, todos de bico uns nos outros) —
            // ninguém sairia nunca. Um só (o de menor número) fura a roda, devagar; os outros continuam esperando.
            if (a.wt > 3 && b.v < 0.3 && g2 < gap) {
              let c = b, low = true, loop = false;
              for (let k = 0; k < 6 && c && c.v < 0.3; k++, c = c.gl) { if (c === a) { loop = true; break; } if (c.gi < a.gi) low = false; }
              if (loop && low) { a.slowT = Math.max(a.slowT, 2); continue; }
            }
            if (g2 < gap) { gap = g2; vl = Math.max(0, b.v * co); a.blk = 4; lead = b; }
          }
        }
      }
      if (a.slowT > 0) { a.slowT -= dt; vmax = Math.min(vmax, 6); }
      // ônibus: para no ponto (faixa de fora) a cada poucas quadras
      if (a.bus) {
        if (a.dwell > 0) { a.dwell -= dt; vmax = 0; if (a.dwell <= 0) a.bus = 250 + rnd() * 350; }
        else if (TP.busStops && a.bus < 40 && e.rank <= 4 && !e.kind && rem > en.sl + 25) { vmax = Math.min(vmax, Math.sqrt(2.4 * Math.max(0, a.bus))); if (a.bus < 0.6 && a.v < 0.5) a.dwell = 9 + rnd() * 9; }
      }
      // ---- velocidade: distância segura do que está à frente; nunca avança mais do que o espaço livre
      let vt = vmax;
      if (gap < Infinity) { const g = gap - (1.6 + (a.T.moto ? 0 : 0.6)) * TP.gap; vt = Math.min(vt, g <= 0 ? 0 : Math.sqrt(vl * vl * 0.9 + (5.2 / TP.gap) * g)); }
      a.v = Math.max(0, a.v + Math.min(a.T.acc * TP.accel * dt, Math.max(-9 * dt, vt - a.v)));
      let ds = a.v * dt;
      if (gap < Infinity) { const lim = Math.max(0, gap - 0.6); if (ds > lim) { ds = lim; a.v = ds / dt; } }
      a.s += ds; if (a.bus > 0 && a.dwell <= 0) a.bus -= ds;
      a.gl = lead;                                                            // quem me segura (ver IMPASSE em mustStop e a roda travada na grade de segurança)
      a.sig = why === 2 && a.blk !== 4 ? true : !!(lead && lead.sig && lead.v < 0.4);   // parado por sinal fechado (ou na fila de quem está)
      if (a.v < 0.4 && !a.sig && a.dwell <= 0) a.wt += dt; else if (a.v > 2) a.wt = 0;
      if (a.wt > TP.patience && !a.dying) a.dying = true;
      if (a.v < 2 && !a.sig && a.dwell <= 0) a.jam = (a.jam || 0) + dt; else if (a.v > 5) a.jam = 0;   // parado ou se arrastando (fora do sinal)

      // ---- faixa: vai para a faixa da próxima conversão (caminhão e ônibus, para a de fora); travado, tenta a do lado
      const to = this.laneOff(e, a.lane, a.cor, a);
      if (a.laneOld >= 0 && Math.abs(to - a.off) < 0.45) a.laneOld = -1;
      if (!a.cor && e.nd > 1 && a.laneOld < 0 && !a.cv) {
        const need = nx ? nx.need : -1, want = need >= 0 ? need : a.heavy ? e.nd - 1 : -1;
        if (rem > en.sl + 10) {
          let nl = -1;
          if (want >= 0) { if (want !== a.lane) nl = a.lane + Math.sign(want - a.lane); }
          else if (TP.laneChange && a.dwell <= 0 && (a.lcT -= dt) <= 0 && (a.wt > Math.min(2.5, TP.react * 0.3) || (vt < vmax * 0.7 && gap < 45))) {
            a.lcT = 1.2 + rnd();
            let best = Math.min(gap, 200) + 20;                                             // só vale se a outra faixa tiver bem mais espaço
            for (let c = a.lane - 1; c <= a.lane + 1; c += 2) {
              if (c < 0 || c >= e.nd) continue;
              let fd = Math.min(200, rem - en.sl);
              for (const b of q) if (b !== a && !b.cor && (b.lane === c || b.laneOld === c) && b.s > a.s) fd = Math.min(fd, b.s - a.s - (a.L + b.L) / 2);
              if (fd > best) { best = fd; nl = c; }
            }
          }
          if (nl >= 0 && gap > 12) {                                                       // precisa de espaço à frente para fazer a manobra
            let free = true;
            for (const b of q) if (b !== a && (b.cor ? nl + a.lane === 1 : b.lane === nl || b.laneOld === nl) && b.s - a.s > -(8 + b.v * 1.2) - b.L / 2 && b.s - a.s < 8 + a.v * 1.2 + b.L / 2) { free = false; break; }
            if (free) { a.laneOld = a.lane; a.lane = nl; a.wt = 0; if (want < 0) a.lcT = 6 + 4 * rnd(); }   // trocou por vontade: fica um tempo na faixa nova, sem zigue-zague
          }
        } else if (need >= 0 && need !== a.lane && rem > zr && !a.replan) {
          // chegou ao cruzamento na faixa errada: não vira dali; refaz o caminho com o que essa faixa permite
          a.replan = true; a.route.length = 0; a.rEnd = false; this.release(a);
        }
      }
      // ---- passagem para o próximo trecho
      if (a.s >= e.len) {
        if (!nx || nx.edge.dead) {
          if (!nx && !n.open && e.ow === 0 && n.e.length === 1 && a.has) { // rua sem saída: retorno
            this.unq(a); a.dir = -a.dir; a.di = 1 - a.di; a.s = 0.01; a.k = a.dir > 0 ? 0 : e.n - 2; e.q[a.di].push(a); a.qi = e.q[a.di].length - 1;
            a.route.length = 0; a.rEnd = false; a.slowT = 3; a.laneOld = -1; a.off = this.laneOff(e, a.lane, a.cor, a); a.ol = 0;
            const rb = Math.min(7, e.len * 0.4), p = sample(e, a.dir > 0 ? rb : e.len - rb, a), tx = p.tx * a.dir, tz = p.tz * a.dir, x3 = p.x - tz * a.off * p.sc, z3 = p.z + tx * a.off * p.sc;
            const k = Math.max(4.5, 0.38 * Math.hypot(x3 - a.x, z3 - a.z)), sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
            a.cv = { x0: a.x, z0: a.z, x1: a.x + sy * k, z1: a.z + cy * k, x2: x3 - tx * k, z2: z3 - tz * k, x3, z3, y0: a.y, y3: p.y, ra: 0, tot: rb, from: null, to: e };
          } else { this.remove(a); continue; }
        } else {
          if (!a.cv || a.cv.to !== nx.edge || a.cv.from !== e) this.curve(a, e, a.dir, en, nx);
          this.unq(a); a.route.shift();
          a.s -= e.len; a.edge = e = nx.edge; a.dir = nx.dir; a.di = nx.dir > 0 ? 0 : 1; a.lane = nx.lane; a.laneOld = -1; a.k = nx.dir > 0 ? 0 : e.n - 2;
          a.cor = !!a.T.moto && e.nd >= 2; a.stopped = false; a.replan = false; a.off = this.laneOff(e, a.lane, a.cor, a); a.ol = 0; if (nx.turn > 0.5) a.slowT = 1.2;
          if (a.s > e.len - 0.1) a.s = e.len - 0.1;
          e.q[a.di].push(a); a.qi = e.q[a.di].length - 1; this.busy.add(e);
        }
      } else if (nx && !a.cv && rem - ds <= zr) this.curve(a, e, a.dir, en, nx);

      // ---- posição: na faixa, ou na curva do cruzamento
      const p = sample(e, a.dir > 0 ? a.s : e.len - a.s, a), cv = a.cv;
      a.vl = p.vl;
      let X, Z, Y = p.y, G = p.g * a.dir, u = -1;
      if (cv) {
        if (e === cv.from) u = Math.max(0, (cv.ra - (e.len - a.s)) / cv.tot); else if (e === cv.to) u = (cv.ra + a.s) / cv.tot;
        if (u < 0 || u >= 1) { a.cv = null; u = -1; }
      }
      if (u >= 0) {
        const w = 1 - u, b0 = w * w * w, b1 = 3 * w * w * u, b2 = 3 * w * u * u, b3 = u * u * u;
        X = b0 * cv.x0 + b1 * cv.x1 + b2 * cv.x2 + b3 * cv.x3; Z = b0 * cv.z0 + b1 * cv.z1 + b2 * cv.z2 + b3 * cv.z3;
        Y = cv.y0 + (cv.y3 - cv.y0) * u; G = (cv.y3 - cv.y0) / cv.tot;
      } else {
        const tx = p.tx * a.dir, tz = p.tz * a.dir;
        // troca de faixa em S: a inclinação lateral (a.ol, metros de lado por metro andado) cresce e diminui aos poucos,
        // como o volante — uns 3 a 4 s de manobra. Só desloca de lado andando para a frente.
        const er = to - a.off, mx = Math.min(0.35, Math.max(0.08, 1.5 / Math.max(1, a.v))), cr = mx / Math.max(4, a.v * 1.2);
        if (Math.abs(er) < 0.01 && Math.abs(a.ol) < 0.01) { a.off = to; a.ol = 0; }
        else {
          const sd = Math.sign(er) * Math.min(mx, Math.sqrt(1.6 * cr * Math.abs(er))), dm = cr * ds;
          a.ol += Math.min(dm, Math.max(-dm, sd - a.ol));
          a.off += a.ol * ds;
          if ((to - a.off) * er < 0) { a.off = to; a.ol = 0; }                           // não passa do meio da faixa
        }
        X = p.x - tz * a.off * p.sc; Z = p.z + tx * a.off * p.sc;      // a faixa tem a largura que a pista tem ali
      }
      if (!a.has) { a.has = true; a.yaw = Math.atan2(p.tx * a.dir, p.tz * a.dir); a.x = X; a.z = Z; }
      const mdx = X - a.x, mdz = Z - a.z;
      if (mdx * mdx + mdz * mdz > 1e-6) { let dy = Math.atan2(mdx, mdz) - a.yaw; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI; a.yaw += dy * Math.min(1, dt * 10, Math.hypot(mdx, mdz) * 1.5); }
      a.x = X; a.z = Z; a.y = Y; a.g += (G - a.g) * Math.min(1, dt * 4);

      // ---- saída de cena (longe da área viva, ou sobrando para a hora) e entrada/saída suaves
      const dfx = a.x - focus.x, dfz = a.z - focus.z;
      if (!a.dying && (dfx * dfx + dfz * dfz > (TP.radius + 140) ** 2 || (extra > 0 && (i & 7) === 0)) && !frustum.containsPoint(V3.set(a.x, a.y + 1, a.z))) { if (extra > 0) extra--; this.remove(a); continue; }
      if (a.dying) { a.sc -= dt * 2; if (a.sc <= 0) { this.remove(a); continue; } } else if (a.sc < 1) a.sc = Math.min(1, a.sc + dt * 2);
    }

    // ---- matrizes
    const SH = this.shadow.instanceMatrix.array; let si = 0; this.nDraw = this.nNear = 0;
    for (const T of this.types) {
      // nível de detalhe: fora do quadro não desenha; longe, só a carroceria (sem rodas/vidros nem sombra).
      // Os de perto vão primeiro no buffer, então `detail.count` cobre só eles.
      const M = T.paint.instanceMatrix.array, C = T.paint.instanceColor.array, l = T.list, D = this.draw; let nNear = 0, nAll = 0;
      for (let i = 0; i < l.length; i++) {
        const a = l[i]; if (!a.has) continue;
        SPH.center.set(a.x, a.y + 1, a.z); SPH.radius = T.L * 0.75 + 1.5;
        if (!frustum.intersectsSphere(SPH)) continue;
        const dx = a.x - cam.x, dy = a.y - cam.y, dz = a.z - cam.z;
        if (dx * dx + dy * dy + dz * dz < LOD_NEAR * LOD_NEAR) { D[nAll++] = D[nNear]; D[nNear++] = a; } else D[nAll++] = a;
      }
      for (let i = 0; i < nAll; i++) {
        const a = D[i], o = i * 16, sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
        C[i * 3] = a.col[0]; C[i * 3 + 1] = a.col[1]; C[i * 3 + 2] = a.col[2];
        let fx = sy, fy = a.g, fz = cy; const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
        const hl = Math.hypot(fx, fz) || 1, xx = fz / hl, xz = -fx / hl;
        const yx = fy * xz, yy = fz * xx - fx * xz, yz = -fy * xx, s = a.sc * (2 - a.sc);
        M[o] = xx * s; M[o + 1] = 0; M[o + 2] = xz * s; M[o + 3] = 0;
        M[o + 4] = yx * s; M[o + 5] = yy * s; M[o + 6] = yz * s; M[o + 7] = 0;
        M[o + 8] = fx * s; M[o + 9] = fy * s; M[o + 10] = fz * s; M[o + 11] = 0;
        M[o + 12] = a.x; M[o + 13] = a.y; M[o + 14] = a.z; M[o + 15] = 1;
        if (i >= nNear) continue;
        const q = si++ * 16, sw = T.W * 1.75 * s, sl = T.L * 1.22 * s;
        SH[q] = xx * sw; SH[q + 1] = 0; SH[q + 2] = xz * sw; SH[q + 3] = 0;
        SH[q + 4] = yx; SH[q + 5] = yy; SH[q + 6] = yz; SH[q + 7] = 0;
        SH[q + 8] = fx * sl; SH[q + 9] = fy * sl; SH[q + 10] = fz * sl; SH[q + 11] = 0;
        SH[q + 12] = a.x; SH[q + 13] = a.y + 0.05; SH[q + 14] = a.z; SH[q + 15] = 1;
      }
      D.length = 0; this.nDraw += nAll; this.nNear += nNear;
      T.paint.count = T.glow.count = nAll; T.detail.count = nNear;
      if (nAll) { T.paint.instanceMatrix.needsUpdate = true; T.paint.instanceColor.needsUpdate = true; }
      T.glow.visible = night > 0.02 && nAll > 0;
      T.paint.visible = nAll > 0; T.detail.visible = nNear > 0;
    }
    this.matGlow.uniforms.uK.value = night * 1.6;
    this.shadow.count = si; this.shadow.instanceMatrix.needsUpdate = true;
    this.shadow.visible = si > 0 && night < 0.9;
  }
}
const V3 = new THREE.Vector3(), SPH = new THREE.Sphere(), LOD_NEAR = 170;

// ------------------------------------------------------------------------------------------------ trens e metrôs
// Trilho de superfície ou elevado (o subterrâneo não chega aqui: não é desenhado). Cada linha do mapa é uma via
// férrea; em via dupla, cada trem anda na via da mão (a outra fica do lado de dentro). A composição nasce, vagão
// por vagão, onde o trilho começa (emboque de túnel ou borda da área viva) e some do mesmo jeito onde ele acaba.
const MAXT = 14, MAXC = 120;
const RAILT = {
  10: { id: 'train', cars: 8, L: 21.5, W: 2.95, H: 3.8, fl: 1.05, v: 20, pal: ['#c9ccd0', '#b8232c', '#1d4f9c', '#d8d5cc', '#2e6b4a'] },
  11: { id: 'metro', cars: 6, L: 21, W: 2.8, H: 3.55, fl: 1.0, v: 17, pal: ['#c4c8cc', '#d7dade', '#1f5fae', '#c23a2b', '#e0b020'] },
  12: { id: 'tram', cars: 3, L: 11, W: 2.5, H: 3.3, fl: 0.4, v: 9, pal: ['#e8e6df', '#d9a514', '#2f7d4f', '#c0392b', '#2a6fb0'] },
};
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
const RAG = { k: 0 }, RP = { x: 0, y: 0, z: 0, tx: 0, tz: 0 };

class Trains {
  constructor(L) {
    this.L = L; this.list = []; this.agents = []; this.ver = -1; this.nCars = 0;
    this.group = new THREE.Group(); L.ctx.scene.add(this.group);
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.M = {};
    for (const k in RAILT) {
      const T = RAILT[k], geo = railCarGeo(T);
      const mk = (g) => { const m = new THREE.InstancedMesh(g, this.mat, MAXC); m.count = 0; m.frustumCulled = false; m.receiveShadow = true; this.group.add(m); return m; };
      const paint = mk(geo[0]), detail = mk(geo[1]);
      paint.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAXC * 3), 3); detail.instanceMatrix = paint.instanceMatrix;
      this.M[k] = { T, geo, paint, detail, n: 0 };
    }
  }
  dispose() {
    this.L.ctx.scene.remove(this.group);
    for (const k in this.M) { const m = this.M[k]; for (const g of m.geo) g.dispose(); m.paint.dispose(); m.detail.dispose(); }
    this.mat.dispose(); this.list.length = 0; this.agents.length = 0;
  }
  clear() { this.list.length = 0; for (const e of this.L.net.rails) e.rT = undefined; }

  // próximo trecho de trilho, no sentido da via; no desvio, quase sempre o mais reto
  next(e, dir) {
    const end = dir > 0 ? 1 : 0, n = end ? e.rb : e.ra, k = end ? e.n - 1 : 0, ox = e.tx[k] * dir, oz = e.tz[k] * dir, c = [];
    for (const o of n.e) {
      const f = o.e; if (f === e || f.dead) continue;
      const fd = o.end === 0 ? 1 : -1; if (f.rdir !== fd) continue;
      const j = o.end === 0 ? 0 : f.n - 1, dot = ox * f.tx[j] * fd + oz * f.tz[j] * fd;
      if (dot > 0.5) c.push({ e: f, dir: fd, dot });
    }
    if (!c.length) return null;
    c.sort((a, b) => b.dot - a.dot);
    return c.length > 1 && c[1].dot > 0.9 && rnd() < 0.3 ? c[1] : c[0];
  }
  // põe uma composição no trilho que sai de `s`, com a frente a `pos` metros do começo — se não houver outra por perto
  launch(s, pos, clear) {
    const T = RAILT[s.e.cls] || RAILT[10], pitch = T.L + 0.5, n = T.cars, segs = [{ e: s.e, dir: s.dir }]; let total = s.e.len;
    while (pos > total) { const l = segs[segs.length - 1], nx = this.next(l.e, l.dir); if (!nx) return; segs.push({ e: nx.e, dir: nx.dir }); total += nx.e.len; }
    const p = this.at({ base: 0, segs }, pos), x = p.x, y = p.y, z = p.z, d = n * pitch + clear;
    for (const t of this.list) if (t.has && Math.abs(t.hy - y) < 4 && (Math.hypot(t.hx - x, t.hz - z) < d || Math.hypot(t.tx - x, t.tz - z) < d)) return;
    this.list.push({ has: true, hx: x, hy: y, hz: z, tx: x, ty: y, tz: z, fx: p.tx, fz: p.tz, segs, total, T, cls: RAILT[s.e.cls] ? s.e.cls : 10, src: s.e, base: 0, pos, v: T.v * TP.trainSpeed, n, pitch, len: n * pitch,
      col: hex(T.pal[(rnd() * T.pal.length) | 0]), ag: [] });
  }
  // ponto do caminho na distância c (desde o começo do primeiro trecho que o trem pisou)
  at(t, c) {
    let o = t.base, sg = t.segs[0];
    for (let i = 0; i < t.segs.length; i++) { sg = t.segs[i]; if (c <= o + sg.e.len || i === t.segs.length - 1) break; o += sg.e.len; }
    const s = Math.min(sg.e.len, Math.max(0, c - o)), p = sample(sg.e, sg.dir > 0 ? s : sg.e.len - s, RAG);
    RP.x = p.x; RP.y = p.y; RP.z = p.z; RP.tx = p.tx * sg.dir; RP.tz = p.tz * sg.dir;
    return RP;
  }

  update(dt, frustum) {
    const net = this.L.net, list = this.list;
    if (this.ver !== net.ver) { this.ver = net.ver; for (let i = list.length - 1; i >= 0; i--) if (list[i].segs.some((s) => s.e.dead)) list.splice(i, 1); }
    // ---- partidas: uma composição a cada intervalo em cada começo de trilho (a primeira já vem no meio do caminho)
    for (const s of net.rsrc) {
      const e = s.e;
      if (e.rT === undefined) { e.rT = rnd() * TP.trainHeadway; if (s.len > 500 && list.length < MAXT) this.launch(s, 200 + rnd() * (Math.min(s.len, 1600) - 350), 650); }
      else if ((e.rT -= dt) <= 0) { e.rT = TP.trainHeadway * (0.8 + 0.4 * rnd()); if (list.length < MAXT) this.launch(s, 0, 150); }
    }
    // ---- cada composição
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i]; let vmax = t.T.v * TP.trainSpeed;
      if (t.has) for (const o of list) {                                    // outra composição na mesma via, logo à frente
        if (o === t || !o.has || Math.abs(o.ty - t.hy) > 3) continue;
        const dx = o.tx - t.hx, dz = o.tz - t.hz, fw = dx * t.fx + dz * t.fz;
        if (fw > 0 && fw < 160 && Math.abs(dx * t.fz - dz * t.fx) < 2.2 + fw * 0.06) vmax = Math.min(vmax, Math.sqrt(1.6 * Math.max(0, fw - 25)));
      }
      t.v = Math.max(0, t.v + Math.min(0.8 * dt, Math.max(-1.1 * dt, vmax - t.v)));
      t.pos += t.v * dt;
      while (t.pos > t.base + t.total) { const l = t.segs[t.segs.length - 1], nx = this.next(l.e, l.dir); if (!nx) break; t.segs.push({ e: nx.e, dir: nx.dir }); t.total += nx.e.len; }
      while (t.segs.length > 1 && t.base + t.segs[0].e.len < t.pos - t.len - 30) { const l = t.segs.shift().e.len; t.base += l; t.total -= l; }
      if (t.pos - t.len > t.base + t.total) { list.splice(i, 1); continue; }   // o último vagão passou do fim do trilho
      const hc = Math.min(t.pos, t.base + t.total), tc = Math.max(t.base, t.pos - t.len);
      let p = this.at(t, hc); t.hx = p.x; t.hy = p.y; t.hz = p.z; t.fx = p.tx; t.fz = p.tz;
      p = this.at(t, tc); t.tx = p.x; t.ty = p.y; t.tz = p.z; t.has = true;
    }
    // ---- vagões: cada um apoiado nos dois truques
    const AG = this.agents; let na = 0;
    for (const k in this.M) this.M[k].n = 0;
    for (const t of list) {
      const m = this.M[t.cls], T = t.T, M = m.paint.instanceMatrix.array, C = m.paint.instanceColor.array, bo = T.L * 0.32, end = t.base + t.total;
      for (let c = 0; c < t.n; c++) {
        const mid = t.pos - (c + 0.5) * t.pitch;
        if (mid + bo > end || mid - bo < t.base) continue;                    // ainda não saiu do túnel / já entrou
        let p = this.at(t, mid + bo); const ax = p.x, ay = p.y, az = p.z;
        p = this.at(t, mid - bo);
        const x = (ax + p.x) / 2, y = (ay + p.y) / 2 + 0.14, z = (az + p.z) / 2;
        let fx = ax - p.x, fy = ay - p.y, fz = az - p.z; const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
        let a = t.ag[c]; if (!a) a = t.ag[c] = { alive: true, has: true, edge: null, dir: 0, cv: true, L: T.L, T: { W: T.W }, v: 0, x: 0, y: 0, z: 0, yaw: 0 };
        a.x = x; a.y = y - 0.14; a.z = z; a.yaw = Math.atan2(fx, fz); a.v = t.v; AG[na++] = a;   // os carros enxergam o vagão na passagem em nível
        SPH.center.set(x, y + 2, z); SPH.radius = T.L * 0.6 + 2;
        if (m.n >= MAXC || !frustum.intersectsSphere(SPH)) continue;
        const o = m.n * 16, hl = Math.hypot(fx, fz) || 1, xx = fz / hl, xz = -fx / hl, yx = fy * xz, yy = fz * xx - fx * xz, yz = -fy * xx;
        C[m.n * 3] = t.col[0]; C[m.n * 3 + 1] = t.col[1]; C[m.n * 3 + 2] = t.col[2]; m.n++;
        M[o] = xx; M[o + 1] = 0; M[o + 2] = xz; M[o + 3] = 0;
        M[o + 4] = yx; M[o + 5] = yy; M[o + 6] = yz; M[o + 7] = 0;
        M[o + 8] = fx; M[o + 9] = fy; M[o + 10] = fz; M[o + 11] = 0;
        M[o + 12] = x; M[o + 13] = y; M[o + 14] = z; M[o + 15] = 1;
      }
    }
    AG.length = na; this.nCars = 0;
    for (const k in this.M) {
      const m = this.M[k]; m.paint.count = m.detail.count = m.n; m.paint.visible = m.detail.visible = m.n > 0; this.nCars += m.n;
      if (m.n) { m.paint.instanceMatrix.needsUpdate = true; m.paint.instanceColor.needsUpdate = true; }
    }
  }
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
const cellUV = (i) => { const u = (i % CELLS) / CELLS, v = 1 - Math.floor(i / CELLS) / CELLS, d = 1 / CELLS, m = 0.004; return [[u + m, v - d + m], [u + d - m, v - d + m], [u + d - m, v - m], [u + m, v - m]]; };

const LAMP = [[1.0, 0.07, 0.04], [1.0, 0.6, 0.04], [0.08, 1.0, 0.42]]; // vermelho, amarelo, verde (de cima para baixo)
class Furniture {
  constructor(L) {
    this.L = L; this.group = new THREE.Group(); L.ctx.scene.add(this.group);
    this.matPole = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.matMark = new THREE.MeshLambertMaterial({ color: '#e4e4df', polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    this.speeds = [...new Set(L.region.limits)].sort((a, b) => a - b).slice(0, 11);
    this.matSign = new THREE.MeshLambertMaterial({ map: signAtlas(L.region, this.speeds), alphaTest: 0.5 });
    this.texDisc = radialTex([[0, '#fff'], [0.8, '#fff'], [0.86, 'rgba(255,255,255,0)'], [1, 'rgba(255,255,255,0)']]);
    this.texGlow = radialTex([[0, 'rgb(255,255,255)'], [0.18, 'rgb(150,150,150)'], [0.5, 'rgb(34,34,34)'], [1, 'rgb(0,0,0)']]);
    this.matLamp = new THREE.MeshBasicMaterial({ map: this.texDisc, vertexColors: true, alphaTest: 0.5, transparent: true, fog: false });
    this.matHalo = new THREE.MeshBasicMaterial({ map: this.texGlow, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false });
    this.meshes = []; this.lamps = null; this.halo = null;
  }
  clear() { for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); } this.meshes = []; this.lamps = this.halo = null; }
  dispose() { this.clear(); this.L.ctx.scene.remove(this.group); this.matSign.map.dispose(); this.texDisc.dispose(); this.texGlow.dispose(); for (const m of [this.matPole, this.matMark, this.matSign, this.matLamp, this.matHalo]) m.dispose(); }

  rebuild() {
    this.clear();
    const net = this.L.net, R = this.L.region, side = R.side, K = this.L.kinds, kSig = K.has('sig'), kSign = K.has('signs'), kMark = K.has('marks');
    const poles = new GB(), marks = new GB(), signs = new GB(true), lamps = new GB(true), halo = new GB(true);
    const POLE = [0.16, 0.17, 0.18], HEAD = [0.03, 0.03, 0.03], STEEL = [0.42, 0.44, 0.46], ag = { k: 0 };
    const fullUV = [[0, 0], [1, 0], [1, 1], [0, 1]];
    // ponto e eixos de uma aproximação: a `d` metros do nó, do lado da mão, virado para quem chega
    const approach = (en, d, lat) => {
      const e = en.edge, sA = en.end === 0 ? Math.min(d, e.len * 0.48) : e.len - Math.min(d, e.len * 0.48), p = sample(e, sA, ag);
      const T = en.end === 0 ? [-p.tx, 0, -p.tz] : [p.tx, 0, p.tz], Rv = [-T[2] * side, 0, T[0] * side]; // Rv aponta para o lado da calçada da mão
      return { x: p.x + Rv[0] * lat, y: p.y - 0.15, z: p.z + Rv[2] * lat, T, Rv, F: [-T[0], 0, -T[2]], Rr: [-T[2], 0, T[0]] };
    };
    const plate = (c, A, cell, back, half) => { // placa: frente para quem chega, verso cinza
      const q = (o, s) => { const P = (i, j) => [c[0] + A.Rr[0] * half * i + A.F[0] * o, c[1] + half * j, c[2] + A.Rr[2] * half * i + A.F[2] * o]; return [P(-s, -1), P(s, -1), P(s, 1), P(-s, 1)]; };
      const f = q(0.03, 1), b = q(-0.03, -1);
      signs.quad(f[0], f[1], f[2], f[3], A.F, WHITE, cellUV(cell));
      signs.quad(b[0], b[1], b[2], b[3], A.T, WHITE, cellUV(back));
    };
    const head = (ctl, ph, c, A) => { // grupo focal: caixa preta com 3 luzes
      poles.box(c[0], c[1], c[2], 0.2, 0.56, 0.13, HEAD, A.Rr, [0, 1, 0], A.F);
      poles.box(c[0] - A.F[0] * 0.02, c[1], c[2] - A.F[2] * 0.02, 0.34, 0.7, 0.015, [0.02, 0.02, 0.02], A.Rr, [0, 1, 0], A.F); // anteparo
      const h = { ph, base: lamps.p.length / 3 };
      for (let i = 0; i < 3; i++) {
        const y = c[1] + 0.36 - i * 0.36;
        for (const [g, hs, o] of [[lamps, 0.135, 0.14], [halo, 0.75, 0.17]]) {
          const P = (a, b) => [c[0] + A.Rr[0] * hs * a + A.F[0] * o, y + hs * b, c[2] + A.Rr[2] * hs * a + A.F[2] * o];
          g.quad(P(-1, -1), P(1, -1), P(1, 1), P(-1, 1), A.F, [0, 0, 0], fullUV);
        }
      }
      ctl.heads.push(h);
    };
    let nSig = 0, nStop = 0, nSpd = 0, nZeb = 0;
    for (const ctl of net.ctls) ctl.heads = [];
    for (const n of net.nodes) {
      for (const en of n.e) {
        const e = en.edge;
        if (e.dead) continue;
        if (en.zebra && kMark) {
          // faixa de pedestres (listras ao longo da via) e, para quem chega, a linha de retenção antes dela
          const half = e.w / 2 - 0.25, band = (d, hw, c0, c1) => {
            const p = sample(e, en.end === 0 ? d : e.len - d, ag), s = en.end === 0 ? 1 : -1, tx = p.tx * s, tz = p.tz * s, y = p.y + 0.05;
            const P = (c, t) => [p.x - tz * c + tx * t, y, p.z + tx * c + tz * t];
            marks.quad(P(c0, -hw), P(c1, -hw), P(c1, hw), P(c0, hw), [0, 1, 0], WHITE);
          };
          const ns = Math.max(2, Math.floor((2 * half) / 0.95)), step = (2 * half) / ns;
          for (let i = 0; i < ns; i++) band(en.xd, 1.5, -half + (i + 0.5) * step - 0.25, -half + (i + 0.5) * step + 0.25);
          if (en.arr) { if (e.ow) band(en.sl - 0.45, 0.2, -half, half); else if (side > 0) band(en.sl - 0.45, 0.2, -half, -0.1); else band(en.sl - 0.45, 0.2, 0.1, half); }
          nZeb++;
        }
        if (e.cls > BUSWAY || !en.arr) continue;
        const lat = e.w / 2 + 0.9;
        if (n.ctl && en.ph >= 0) {
          if (!kSig) continue;
          // semáforo: coluna na calçada, braço sobre a pista, grupo focal no braço e repetidor na coluna
          const A = approach(en, en.sl + 0.4, lat), reach = Math.min(lat + (e.ow ? 0 : -e.w / 4), 7.5), H = 6.1;
          poles.box(A.x, A.y + H / 2, A.z, 0.09, H / 2, 0.09, POLE);
          poles.box(A.x - A.Rv[0] * reach / 2, A.y + H - 0.1, A.z - A.Rv[2] * reach / 2, reach / 2 + 0.05, 0.06, 0.06, POLE, A.Rv, [0, 1, 0], [A.Rv[2], 0, -A.Rv[0]]);
          head(n.ctl, en.ph, [A.x - A.Rv[0] * reach, A.y + H - 0.75, A.z - A.Rv[2] * reach], A);
          head(n.ctl, en.ph, [A.x - A.Rv[0] * 0.28, A.y + 3.1, A.z - A.Rv[2] * 0.28], A);
          nSig++;
        } else if (en.stop && n.ve >= 3 && kSign) {
          const A = approach(en, en.sl + 0.8, lat);
          poles.box(A.x, A.y + 1.3, A.z, 0.035, 1.3, 0.035, STEEL);
          plate([A.x, A.y + 2.45, A.z], A, en.stop === 1 ? 0 : 1, en.stop === 1 ? 2 : 3, en.stop === 1 ? 0.38 : 0.45);
          nStop++;
        }
      }
    }
    // velocidade máxima: nas vias coletoras para cima, uma placa por trecho longo e por sentido
    for (const e of net.edges) {
      if (!kSign) break;
      if (e.cls > 4 || e.len < 110 || e.kind === 2 || e.dead || hash2(Math.round(e.mx / 4), Math.round(e.mz / 4)) > 0.55) continue;
      const ci = this.speeds.indexOf(R.limits[e.cls]); if (ci < 0) continue;
      for (const en of [e.ena, e.enb]) {
        if (!en.arr) continue;
        const A = approach(en, e.len * 0.62, e.w / 2 + 0.9);
        poles.box(A.x, A.y + 1.45, A.z, 0.035, 1.45, 0.035, STEEL);
        plate([A.x, A.y + 2.7, A.z], A, 5 + ci, 4, 0.36);
        nSpd++;
      }
    }
    const add = (g, mat, shadow) => { if (!g.p.length) return null; const m = new THREE.Mesh(g.build(), mat); m.frustumCulled = false; m.receiveShadow = shadow; this.group.add(m); this.meshes.push(m); return m; };
    add(poles, this.matPole, true); add(marks, this.matMark, true); add(signs, this.matSign, true);
    this.lamps = add(lamps, this.matLamp, false); this.halo = add(halo, this.matHalo, false);
    if (this.halo) this.halo.renderOrder = 3;
    for (const ctl of net.ctls) ctl.code = -1;
    this.count = { nSig, nStop, nSpd, nZeb };
  }

  update(night) {
    if (!this.lamps) return;
    const t = this.L.t, LC = this.lamps.geometry.attributes.color, HC = this.halo.geometry.attributes.color; let dirty = false;
    for (const ctl of this.L.net.ctls) {
      const s0 = sigState(ctl, 0, t), s1 = sigState(ctl, 1, t), code = s0 * 3 + s1;
      if (code === ctl.code) continue;
      ctl.code = code; dirty = true;
      for (const h of ctl.heads) {
        const st = h.ph === 0 ? s0 : s1, on = 2 - st; // estado 0 verde → luz 2 (de baixo)
        for (let i = 0; i < 3; i++) {
          const c = LAMP[i], k = i === on ? 1 : 0.1, g = i === on ? 0.8 : 0;
          for (let v = 0; v < 6; v++) { const o = h.base + i * 6 + v; LC.setXYZ(o, c[0] * k, c[1] * k, c[2] * k); HC.setXYZ(o, c[0] * g, c[1] * g, c[2] * g); }
        }
      }
    }
    if (dirty) { LC.needsUpdate = true; HC.needsUpdate = true; }
    this.halo.visible = night > 0.05;
  }
}

// ------------------------------------------------------------------------------------------------ conjunto
const life = { parts: new Set(), kinds: new Set(), ctx: null, net: null, region: null, originKey: '', t: 0, syncT: 0, veh: null, furn: null, trains: null, frustum: new THREE.Frustum(), pm: new THREE.Matrix4() };
const ORDER = ['veh', 'furn', 'trains'];
// cada item liga e desliga sozinho; a parte (simulação) existe enquanto houver algum item dela ligado
const PART = { cars: 'veh', motos: 'veh', bus: 'veh', trucks: 'veh', sig: 'furn', signs: 'furn', marks: 'furn', rail: 'trains' };
const KINDS = Object.keys(PART);

function enable(kind, ctx) {
  const part = PART[kind];
  life.ctx = ctx; life.kinds.add(kind); life.parts.add(part);
  if (part === 'furn' && life.furn) life.furn.rebuild();
  ctx.world.setOption('life', true); // os blocos próximos passam a trazer a rede de vias
}
function disable(kind) {
  const part = PART[kind];
  life.kinds.delete(kind);
  if (KINDS.some((k) => PART[k] === part && life.kinds.has(k))) { // a parte continua: só este item sai
    if (part === 'veh') life.veh?.purge(); else if (part === 'furn') life.furn?.rebuild();
    return;
  }
  life.parts.delete(part);
  if (life[part]) { life[part].dispose(); life[part] = null; }
  // a opção `life` do mundo fica ligada até recarregar: desligar refaria todos os blocos próximos à toa
}
function tick(kind, ctx, dt) {
  if (kind !== KINDS.find((k) => life.kinds.has(k))) return; // um passo por quadro, puxado pelo primeiro item ligado
  const world = ctx.world;
  if (world.K == null) return;
  const ok = world.lng0 + ',' + world.lat0;
  if (ok !== life.originKey) { // cenário novo: outra cidade, outras regras
    life.originKey = ok; life.region = regionOf(world.lat0, world.lng0); life.net = new Net(tuneCtl);
    for (const p of ORDER) if (life[p]) { life[p].dispose(); life[p] = null; }
  }
  const on = (p) => life.parts.has(p);
  if (on('veh') && !life.veh) life.veh = new Vehicles(life);
  if (on('furn') && !life.furn) { life.furn = new Furniture(life); life.furn.rebuild(); }
  if (on('trains') && !life.trains) life.trains = new Trains(life);
  if ((life.syncT -= dt) <= 0) { // no tempo real: a rede acompanha a câmera mesmo com a simulação parada
    life.syncT = 0.4;
    if (life.net.sync(world, life.region.side)) { life.veh?.onRelink(); life.furn?.rebuild(); }
  }
  const h = ctx.hour ? ctx.hour() : 12, cam = ctx.camera.position, focus = ctx.focus ? ctx.focus() : cam, sunY = ctx.sunDir ? ctx.sunDir.y : 1;
  const night = Math.min(1, Math.max(0, (0.06 - sunY) / 0.14));
  life.frustum.setFromProjectionMatrix(life.pm.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse));
  // ritmo da simulação: parada, os veículos ficam onde estão (mas continuam desenhados); acelerada, anda em
  // passos de no máximo 0,1 s para as regras de distância continuarem valendo
  const sdt = dt * TP.timeScale, steps = Math.max(1, Math.ceil(sdt / 0.1)), step = Math.max(1e-5, sdt / steps);
  for (let i = 0; i < steps; i++) { life.t += step; life.veh?.update(step, h, life.frustum, cam, focus, night); life.trains?.update(step, life.frustum); }
  life.furn?.update(night);
}
// estado inicial de um item novo: o da camada antiga que ele substitui, se o navegador tiver guardado
let old = {};
try { old = JSON.parse(localStorage.getItem('mapsgame.layers.v1') || '{}'); } catch { /* sem armazenamento */ }
const mk = (kind, was, name, desc) => ({ id: 'life-' + kind, group: 'Vida', name, desc, default: old[was] ?? true, enable: (ctx) => enable(kind, ctx), disable: () => disable(kind), update: (ctx, dt) => tick(kind, ctx, dt) });

export const lifeLayers = [
  mk('cars', 'life-veh', 'Carros', 'carros, SUVs, picapes e vans nas faixas, na mão do país; volume pela hora do dia, faróis à noite (precisa de "Ruas realistas")'),
  mk('motos', 'life-veh', 'Motos', 'motos e motoboys, no corredor onde é costume'),
  mk('bus', 'life-veh', 'Ônibus', 'ônibus nas avenidas e nos corredores exclusivos'),
  mk('trucks', 'life-veh', 'Caminhões', 'caminhões e carretas, mais fora do horário de pico'),
  mk('rail', 'life-rail', 'Trens e metrôs', 'trens, metrôs e bondes andando nos trilhos de superfície e elevados (o trecho subterrâneo não aparece)'),
  mk('sig', 'life-furn', 'Semáforos', 'semáforos funcionando nos cruzamentos importantes (desligado, os carros continuam obedecendo o sinal)'),
  mk('signs', 'life-furn', 'Placas', 'placas de PARE, de preferência e de velocidade do país'),
  mk('marks', 'life-furn', 'Faixas de pedestres', 'faixas de pedestres e linhas de retenção pintadas no asfalto'),
];

// ------------------------------------------------------------------------------------------------ painel de controle
// O que o painel de trânsito (life/traffic-panel.js) lê e muda. Os valores ficam em TP (guardados no navegador).
export const trafficDefs = TP_DEFS;
export const trafficParams = TP;
export function setTraffic(id, v) {
  const d = TP_DEFS.find((x) => x.id === id); if (!d) return;
  TP[id] = d.type === 'bool' ? !!v : Math.min(d.max, Math.max(d.min, +v));
  try { localStorage.setItem(TP_STORE, JSON.stringify(TP)); } catch { /* sem armazenamento */ }
  if (d.sig && life.net) { for (const c of life.net.ctls) tuneCtl(c); }
  if (d.pool && life.veh) life.veh.spawnT = 0; // refaz já a conta de quantos cabem
}
export function resetTraffic() { for (const d of TP_DEFS) setTraffic(d.id, d.def); }
/** tira todos os veículos da rua; a rua enche de novo com as regras de agora */
export function respawnTraffic() {
  const v = life.veh; if (!v) { life.trains?.clear(); return; }
  for (let i = v.list.length - 1; i >= 0; i--) v.remove(v.list[i]);
  v.fill = 2; v.spawnT = 0;
  life.trains?.clear();
}
export function trafficStats() {
  const v = life.veh, n = life.net, by = { cars: 0, motos: 0, bus: 0, trucks: 0 };
  let sum = 0, stopped = 0, atSig = 0;
  if (v) for (const a of v.list) { sum += a.v; by[KIND[a.T.id]]++; if (a.v < 0.4) { stopped++; if (a.sig) atSig++; } }
  const count = v ? v.list.length : 0;
  return { on: !!v, count, target: v ? v.target : 0, drawn: v ? v.nDraw : 0, kmh: count ? (sum / count) * 3.6 : 0, stopped, atSig, by,
    trains: life.trains ? life.trains.list.length : 0, rails: n ? n.rails.length : 0, edges: n ? n.edges.length : 0, nodes: n ? n.nodes.length : 0, signals: n ? n.ctls.length : 0, region: life.region?.id || '', mph: !!life.region?.mph };
}
if (typeof window !== 'undefined') window.life = life; // depuração no console
