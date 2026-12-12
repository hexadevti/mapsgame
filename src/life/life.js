// Vida (grupo de camadas "Vida"): trânsito, pedestres, sinalização e pássaros sobre a rede de vias do motor.
//
// Tudo sai de UMA rede: os eixos das vias de cada bloco próximo (z16), que o worker manda junto com as malhas
// quando a opção `life` do mundo está ligada (engine/roads.js → packNet: eixo, cota final da pista, faixas, mão,
// classe). Aqui os pedaços viram um grafo (nó = ponto em comum entre vias) e sobre ele rodam:
//   - veículos: carros (hatch, sedã, SUV, picape), vans, ônibus, caminhões, carretas e motos; andam na faixa e
//     na mão do país, seguem o da frente (distância segura), param no vermelho e no PARE, dão a vez nos
//     cruzamentos, trocam de faixa quando travados; moto anda no corredor; ônibus para no ponto;
//   - pedestres: andam pelas calçadas (ao lado da pista, no chão), atravessam nas esquinas, param um pouco;
//   - sinalização: semáforos nos cruzamentos de vias importantes (dois tempos, onda por cruzamento), placas de
//     PARE / dê a preferência nas vias menores e de velocidade máxima nas maiores;
//   - pássaros: bandos em círculos sobre a cidade e planadores no alto.
// Hora: a quantidade de carros, ônibus, caminhões e gente segue a curva do dia (picos da manhã e da tarde,
// madrugada vazia, fim de semana mais calmo, caminhão de madrugada); faróis acendem ao anoitecer; pássaros
// só de dia, mais ao amanhecer e ao entardecer. Lugar: mão inglesa onde se dirige pela esquerda, limites e
// placas do país (km/h ou mph, PARE / ALTO / STOP), muita moto onde há muita moto, cor de táxi e de ônibus.
//
// Para tirar do projeto: apagar esta pasta e as linhas marcadas com "life" em app.js, engine/world.js,
// engine/worker.js e engine/roads.js. Desligadas, as camadas não custam nada.

import * as THREE from 'three';

// ------------------------------------------------------------------------------------------------ tabelas
const RANK = [6, 5, 4, 3, 2, 1, 1, 0, 0, 0]; // motorway, trunk, primary, secondary, tertiary, minor, busway, service, track, pedestrian
const BUSWAY = 6, SERVICE = 7, PEDWAY = 9;
const R_VEH = 650, R_PED = 330, MAXV = 520, MAXP = 420, MAXB = 400;
// veículos por km de faixa no pico, por classe; pedestres por km de via (as duas calçadas) no pico
const V_DENS = [20, 20, 22, 19, 12, 4.5, 1.5];
const P_DENS = [0, 0, 60, 55, 40, 16, 20, 6, 0, 80];
// peso de cada classe na escolha do caminho num cruzamento
const ROUTE_W = [6, 5, 4, 3, 2, 0.8, 0];
// curva do dia (0–23 h): fração do pico
const DAY_V = [0.10, 0.06, 0.05, 0.05, 0.08, 0.22, 0.55, 0.90, 1.0, 0.80, 0.70, 0.72, 0.78, 0.74, 0.72, 0.76, 0.86, 1.0, 0.98, 0.80, 0.58, 0.42, 0.30, 0.18];
const END_V = [0.16, 0.12, 0.08, 0.06, 0.05, 0.07, 0.12, 0.22, 0.36, 0.50, 0.62, 0.70, 0.72, 0.68, 0.64, 0.64, 0.66, 0.68, 0.66, 0.60, 0.52, 0.44, 0.34, 0.24];
const DAY_P = [0.04, 0.02, 0.01, 0.01, 0.02, 0.10, 0.35, 0.75, 0.90, 0.70, 0.65, 0.80, 1.0, 0.95, 0.70, 0.65, 0.70, 0.90, 1.0, 0.75, 0.50, 0.32, 0.18, 0.08];
const END_P = [0.08, 0.05, 0.03, 0.02, 0.02, 0.04, 0.10, 0.20, 0.35, 0.55, 0.75, 0.90, 0.95, 0.85, 0.80, 0.85, 0.90, 0.90, 0.80, 0.65, 0.50, 0.38, 0.25, 0.14];
const BUS_F = [0.15, 0.05, 0.03, 0.03, 0.2, 0.7, 1.0, 1.0, 1.0, 0.8, 0.7, 0.7, 0.7, 0.7, 0.7, 0.8, 0.9, 1.0, 1.0, 0.9, 0.7, 0.6, 0.45, 0.3];
const TRUCK_F = [2.6, 2.8, 2.8, 2.6, 2.2, 1.4, 0.8, 0.5, 0.6, 0.9, 1.0, 1.0, 0.9, 1.0, 1.0, 0.9, 0.6, 0.4, 0.5, 0.8, 1.2, 1.8, 2.2, 2.5];
const BIRD_F = [0, 0, 0, 0, 0, 0.5, 1.0, 1.0, 0.85, 0.7, 0.55, 0.5, 0.45, 0.45, 0.5, 0.6, 0.8, 1.0, 0.9, 0.3, 0, 0, 0, 0];
const tab = (T, h) => { h = ((h % 24) + 24) % 24; const i = Math.floor(h), f = h - i; return T[i] + (T[(i + 1) % 24] - T[i]) * f; };
const WEEKEND = [0, 6].includes(new Date().getDay());
const rnd = Math.random;
const hash2 = (x, z) => { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s); };
const pickW = (items, wOf) => { let t = 0; for (const it of items) t += wOf(it); let r = rnd() * t; for (const it of items) { r -= wOf(it); if (r <= 0) return it; } return items[items.length - 1]; };
const hex = (h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; }; // linear

// país pelo ponto do cenário (caixas aproximadas): mão, unidade, placas, frota
function regionOf(lat, lng) {
  const B = (a, b, c, d) => lat >= a && lat <= b && lng >= c && lng <= d;
  const R = { id: 'eu', left: false, mph: false, rect: false, stop: 'STOP', limits: [110, 90, 50, 50, 50, 30, 50], moto: 0.05, taxi: '#e8c21a', bus: ['#c9cdd2', '#2c5fa8', '#d8d8d8'], soar: 0.5 };
  if (B(-34, 5.3, -74, -34.7)) Object.assign(R, { id: 'br', stop: 'PARE', limits: [90, 70, 50, 50, 40, 30, 50], moto: 0.2, taxi: '#f2f2f0', bus: ['#1d62b3', '#1f8a4c', '#c8102e', '#e8b40f', '#ef7d1a', '#6a2c8c', '#8a8d91'], soar: 1 });
  else if (B(14, 32.7, -118, -86)) Object.assign(R, { id: 'mx', stop: 'ALTO', limits: [110, 80, 60, 50, 40, 30, 50], moto: 0.12, taxi: '#e83c8c', soar: 1 });
  else if (B(-56, 14, -92, -34)) Object.assign(R, { id: 'la', stop: 'PARE', limits: [100, 80, 60, 50, 40, 30, 50], moto: 0.18, taxi: '#f0c419', soar: 1 });
  else if (B(24.5, 49.5, -125, -66)) Object.assign(R, { id: 'us', mph: true, rect: true, limits: [65, 55, 40, 35, 30, 25, 30], moto: 0.02, taxi: '#f7c81e', bus: ['#e9e9e6', '#2a62ac', '#d9dadc'] });
  else if (B(41.5, 72, -141, -52)) Object.assign(R, { id: 'ca', rect: true, limits: [100, 80, 60, 50, 50, 40, 50], moto: 0.02 });
  else if (B(49.8, 61, -10.8, 1.9)) Object.assign(R, { id: 'uk', left: true, mph: true, limits: [70, 60, 40, 30, 30, 20, 30], moto: 0.03, taxi: '#141414', bus: ['#d11f2a'] });
  else if (B(24, 46, 123, 146)) Object.assign(R, { id: 'jp', left: true, limits: [100, 60, 60, 50, 40, 30, 40], moto: 0.08, taxi: '#1b1b1b', bus: ['#e7e3d6', '#2f8f5b', '#c7d6e8'] });
  else if (B(-48, -9, 112, 180)) Object.assign(R, { id: 'au', left: true, limits: [110, 80, 60, 60, 50, 40, 50], moto: 0.03, taxi: '#f2f2f2' });
  else if (B(5, 37, 60.5, 97.5)) Object.assign(R, { id: 'in', left: true, limits: [100, 80, 60, 50, 40, 30, 40], moto: 0.38, taxi: '#f2c318', soar: 1 });
  else if (B(-11, 20.5, 95, 141) && !B(8.5, 20.5, 105.7, 141)) Object.assign(R, { id: 'sea', left: true, limits: [110, 90, 60, 50, 40, 30, 40], moto: 0.4, taxi: '#3aa0e0', soar: 1 });
  else if (B(-35, -8, 11, 41) || B(-12, 5, 29, 42)) Object.assign(R, { id: 'af', left: true, limits: [120, 100, 60, 60, 50, 40, 50], moto: 0.1, taxi: '#f1f1ef', soar: 1 });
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
const SHIRT = ['#e8e6e0', '#1f2a44', '#8a1c22', '#2f5f8f', '#3c3c3e', '#d9b23a', '#4d7a4a', '#c05a2e', '#7e4a8a', '#9aa5ad', '#111214', '#e39ab0', '#2aa39a', '#f1efe9', '#5a3b28'];
const PANTS = ['#1c2333', '#2b2b2d', '#3d4a66', '#5a4a3a', '#101012', '#6b6f75', '#2e3b2c', '#8a7a62'];
const SKIN = ['#f0c8a8', '#d9a47c', '#b97f55', '#8d5a3a', '#5c3a26', '#e6b592'];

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

// ------------------------------------------------------------------------------------------------ rede
// amostra de um trecho na distância sA (a partir da ponta a): posição, tangente a→b suavizada e rampa
const SMP = { x: 0, y: 0, z: 0, tx: 0, tz: 1, g: 0 };
function sample(e, sA, ag) {
  const cum = e.cum, n = e.n; let k = ag.k;
  if (k > n - 2) k = n - 2; if (k < 0) k = 0;
  while (k < n - 2 && cum[k + 1] < sA) k++;
  while (k > 0 && cum[k] > sA) k--;
  ag.k = k;
  const l = cum[k + 1] - cum[k] || 1e-6, t = Math.min(1, Math.max(0, (sA - cum[k]) / l)), u = 1 - t;
  SMP.x = e.x[k] * u + e.x[k + 1] * t; SMP.y = e.y[k] * u + e.y[k + 1] * t; SMP.z = e.z[k] * u + e.z[k + 1] * t;
  let tx = e.tx[k] * u + e.tx[k + 1] * t, tz = e.tz[k] * u + e.tz[k + 1] * t; const tl = Math.hypot(tx, tz) || 1;
  SMP.tx = tx / tl; SMP.tz = tz / tl; SMP.g = (e.y[k + 1] - e.y[k]) / l;
  return SMP;
}

class Net {
  constructor() { this.chunks = new Map(); this.edges = []; this.nodes = []; this.ctls = []; this.ver = 0; this.eid = 0; }

  /** Acompanha os blocos z16 visíveis com rede; devolve true se o grafo mudou. */
  sync(world, side) {
    const want = new Map();
    for (const c of world.visible) if (c.z === 16 && c.net && c.net.length) want.set(c.key, c);
    let changed = false;
    for (const [k, rec] of this.chunks) if (want.get(k)?.net !== rec.net) { for (const e of rec.edges) e.dead = true; this.chunks.delete(k); changed = true; }
    for (const [k, c] of want) if (!this.chunks.has(k)) { this.chunks.set(k, { net: c.net, edges: this.parse(c) }); changed = true; }
    if (changed) this.relink(side);
    return changed;
  }

  parse(c) {
    const A = c.net, ox = c.box.x0, oz = c.box.z0, S = c.box.S, pieces = [];
    for (let i = 0; i < A.length;) {
      const n = A[i]; pieces.push({ n, cls: A[i + 1], lanes: A[i + 2], lw: A[i + 3], w: A[i + 4], ow: A[i + 5], kind: A[i + 6], ramp: A[i + 7], o: i + 8 });
      i += 8 + n * 3;
    }
    // nó = ponta de pedaço ou vértice em comum com outro pedaço (as vias que se cruzam em nível dividem o vértice)
    const grid = new Map(), cell = (x, z) => Math.floor(x * 2) * 73856 + Math.floor(z * 2);
    pieces.forEach((p, pi) => { for (let k = 0; k < p.n; k++) { const c2 = cell(A[p.o + k * 3], A[p.o + k * 3 + 2]); let l = grid.get(c2); if (!l) grid.set(c2, (l = [])); l.push(pi, k); } });
    const edges = [];
    pieces.forEach((p, pi) => {
      const cuts = [0];
      for (let k = 1; k < p.n - 1; k++) {
        const x = A[p.o + k * 3], y = A[p.o + k * 3 + 1], z = A[p.o + k * 3 + 2]; let hit = false;
        for (let dx = -0.5; dx <= 0.5 && !hit; dx += 0.5) for (let dz = -0.5; dz <= 0.5 && !hit; dz += 0.5) {
          const l = grid.get(cell(x + dx, z + dz)); if (!l) continue;
          for (let j = 0; j < l.length; j += 2) {
            if (l[j] === pi) continue;
            const q = pieces[l[j]], o = q.o + l[j + 1] * 3;
            if (Math.abs(A[o] - x) < 0.35 && Math.abs(A[o + 2] - z) < 0.35 && Math.abs(A[o + 1] - y) < 1.5) { hit = true; break; }
          }
        }
        if (hit) cuts.push(k);
      }
      cuts.push(p.n - 1);
      for (let ci = 0; ci < cuts.length - 1; ci++) {
        const k0 = cuts[ci], n = cuts[ci + 1] - k0 + 1;
        const e = { id: this.eid++, cls: p.cls, rank: RANK[p.cls] ?? 0, lanes: Math.max(1, Math.round(p.lanes)), lw: p.lw, w: p.w, ow: p.ow, kind: p.kind, ramp: p.ramp, n,
          x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), tx: new Float32Array(n), tz: new Float32Array(n), cum: new Float32Array(n), len: 0,
          na: null, nb: null, ena: null, enb: null, q: [[], []], dead: false };
        for (let k = 0; k < n; k++) {
          const o = p.o + (k0 + k) * 3; e.x[k] = A[o] + ox; e.y[k] = A[o + 1]; e.z[k] = A[o + 2] + oz;
          if (k) e.cum[k] = e.cum[k - 1] + Math.hypot(e.x[k] - e.x[k - 1], e.z[k] - e.z[k - 1]);
        }
        e.len = e.cum[n - 1];
        if (e.len < 0.05) continue;
        for (let k = 0; k < n; k++) {
          const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1), l = Math.hypot(e.x[b] - e.x[a], e.z[b] - e.z[a]) || 1;
          e.tx[k] = (e.x[b] - e.x[a]) / l; e.tz[k] = (e.z[b] - e.z[a]) / l;
        }
        // ponta na divisa do bloco: a via continua no bloco vizinho (se ele não está carregado, é borda da área viva)
        const edgeOf = (k) => { const lx = e.x[k] - ox, lz = e.z[k] - oz; return lx < 0.4 || lz < 0.4 || lx > S - 0.4 || lz > S - 0.4; };
        e.openA = edgeOf(0); e.openB = edgeOf(n - 1);
        e.nd = e.ow ? e.lanes : Math.max(1, e.lanes >> 1);                // faixas por sentido
        e.lwd = e.ow ? e.lw : Math.min(e.lw, e.w / 2 / e.nd);
        e.mx = (e.x[0] + e.x[n - 1]) / 2; e.mz = (e.z[0] + e.z[n - 1]) / 2;
        edges.push(e);
      }
    });
    return edges;
  }

  relink(side = 1) {
    this.ver++;
    this.edges = []; this.nodes = []; this.ctls = [];
    const grid = new Map(), cell = (x, z) => Math.floor(x * 2) * 73856 + Math.floor(z * 2);
    const nodeAt = (x, y, z) => {
      for (let dx = -0.5; dx <= 0.5; dx += 0.5) for (let dz = -0.5; dz <= 0.5; dz += 0.5) {
        const l = grid.get(cell(x + dx, z + dz)); if (!l) continue;
        for (const n of l) if (Math.abs(n.x - x) < 0.4 && Math.abs(n.z - z) < 0.4 && Math.abs(n.y - y) < 1.5) return n;
      }
      const n = { id: this.nodes.length, x, y, z, e: [], ve: 0, ctl: null, box: [], open: false };
      this.nodes.push(n); const c = cell(x, z); let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(n);
      return n;
    };
    for (const rec of this.chunks.values()) for (const e of rec.edges) {
      this.edges.push(e);
      const L = e.n - 1;
      e.na = nodeAt(e.x[0], e.y[0], e.z[0]); e.nb = nodeAt(e.x[L], e.y[L], e.z[L]);
      // braço: direção para fora do nó; `arr` = dá para chegar ao nó por aqui; `dep` = dá para sair
      e.ena = { edge: e, end: 0, dx: e.tx[0], dz: e.tz[0], arr: e.ow !== 1, dep: e.ow !== -1, ph: -2, stop: 0, axis: 0, sd: 2, ped: 0, pw: 0 };
      e.enb = { edge: e, end: 1, dx: -e.tx[L], dz: -e.tz[L], arr: e.ow !== -1, dep: e.ow !== 1, ph: -2, stop: 0, axis: 0, sd: 2, ped: 0, pw: 0 };
      e.na.e.push(e.ena); e.nb.e.push(e.enb);
    }
    const sigNodes = [];
    for (const n of this.nodes) {
      const ve = n.e.filter((en) => en.edge.cls <= BUSWAY);
      n.ve = ve.length;
      n.open = n.e.length === 1 && (n.e[0].end === 0 ? n.e[0].edge.openA : n.e[0].edge.openB);
      if (ve.length < 3) continue;
      // eixo principal = o do braço de maior classe; quem está alinhado com ele é o tempo 0 (e a via preferencial)
      ve.sort((a, b) => b.edge.rank - a.edge.rank || b.edge.w - a.edge.w);
      const m = ve[0]; let r1 = -1, arr0 = false, arr1 = false, bad = false;
      for (const en of ve) {
        const cs = Math.abs(en.dx * m.dx + en.dz * m.dz);
        en.axis = cs > 0.77 ? 0 : 1;
        if (en.axis) { r1 = Math.max(r1, en.edge.rank); arr1 ||= en.arr; } else arr0 ||= en.arr;
        if (en.edge.kind || en.edge.ramp || en.edge.rank >= 5) bad = true;
        // linha de retenção: antes da borda da via cruzada
        let sd = 2;
        for (const o of ve) if (o !== en && Math.abs(o.dx * en.dx + o.dz * en.dz) < 0.8) sd = Math.max(sd, o.edge.w / 2 + 1.2);
        en.sd = Math.min(sd, en.edge.len * 0.45);
      }
      const r0 = m.edge.rank;
      n.r0 = r0; n.r1 = r1;
      if (!bad && arr0 && arr1 && ((r0 >= 3 && r1 >= 2) || (r0 >= 4 && r1 >= 1 && hash2(Math.round(n.x), Math.round(n.z)) < 0.4))) sigNodes.push(n);
      else for (const en of ve) if (en.axis && en.arr && en.edge.rank < r0) en.stop = en.edge.ramp ? 2 : 1; // 1 = PARE, 2 = dê a preferência
    }
    // semáforos: nós a menos de 32 m (as pistas de uma avenida dupla) formam UM cruzamento, com um plano só
    const used = new Set();
    for (const n of sigNodes) {
      if (used.has(n)) continue;
      const grp = [n]; used.add(n);
      for (let i = 0; i < grp.length; i++) for (const o of sigNodes) if (!used.has(o) && Math.hypot(o.x - grp[i].x, o.z - grp[i].z) < 32) { used.add(o); grp.push(o); }
      const best = grp.reduce((a, b) => (b.r0 > a.r0 ? b : a));
      const m = best.e.filter((en) => en.edge.cls <= BUSWAY).sort((a, b) => b.edge.rank - a.edge.rank || b.edge.w - a.edge.w)[0];
      const r0 = Math.max(...grp.map((g) => g.r0)), r1 = Math.max(...grp.map((g) => g.r1));
      const g0 = 26 + r0 * 5, g1 = 18 + r1 * 4, Y = 4, AR = 2;
      const ctl = { g0, g1, Y, AR, cyc: g0 + g1 + 2 * (Y + AR), off: hash2(Math.round(best.x / 8), Math.round(best.z / 8)) * 120, code: -1, heads: [] };
      for (const g of grp) {
        g.ctl = ctl;
        for (const en of g.e) {
          if (en.edge.cls > BUSWAY) continue;
          en.ph = Math.abs(en.dx * m.dx + en.dz * m.dz) > 0.77 ? 0 : 1;
          en.stop = 0;
        }
      }
      for (const g of grp) for (const en of g.e) { // trecho dentro do cruzamento (entre as duas pistas): sempre livre
        const o = en.end === 0 ? en.edge.nb : en.edge.na;
        if (o.ctl === ctl && en.edge.len < 45) en.ph = -1;
      }
      this.ctls.push(ctl);
    }
    // braços em volta de cada nó (para as esquinas dos pedestres); faixa de pedestres e linha de retenção;
    // pontos de entrada e de saída de cada braço na área do cruzamento (conflito entre movimentos)
    for (const n of this.nodes) {
      for (const en of n.e) en.ang = Math.atan2(en.dz, en.dx);
      n.e.sort((a, b) => a.ang - b.ang);
      n.e.forEach((en, i) => {
        const e = en.edge; en.idx = i;
        // pistas que chegam quase paralelas (junção em ângulo fechado): as duas se sobrepõem antes do nó, numa zona de entrelaçamento
        en.mg = null;
        if (en.arr && e.cls <= BUSWAY) for (const o of n.e) {
          if (o === en || !o.arr || o.edge.cls > BUSWAY) continue;
          const dt = en.dx * o.dx + en.dz * o.dz; if (dt < 0.88) continue;
          const sn = Math.sqrt(Math.max(0, 1 - dt * dt));
          (en.mg ||= []).push({ o, sn, z: Math.min(70, 5 / Math.max(0.07, sn)) + en.sd });
        }
        en.zebra = n.ve >= 3 && e.cls <= BUSWAY && !e.kind && !e.ramp && e.rank < 5 && e.len > 2 * en.sd + 16 && (n.ctl ? en.ph >= 0 : en.stop > 0 || n.r0 <= 2);
        en.xd = Math.min(en.sd + 1.7, e.len / 2);            // eixo da faixa de pedestres (ou do canto da calçada)
        en.sl = en.zebra ? en.sd + 4.4 : en.sd;              // linha de retenção: onde para a frente do carro
        const off = e.ow ? 0 : e.w / 4, rx = en.dz * side, rz = -en.dx * side; // direita de quem chega ao nó
        en.inX = n.x + en.dx * en.sd + rx * off; en.inZ = n.z + en.dz * en.sd + rz * off;
        en.outX = n.x + en.dx * en.sd - rx * off; en.outZ = n.z + en.dz * en.sd - rz * off;
      });
    }
  }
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
const SC = { k: 0 };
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
    if (e.cls === BUSWAY) return K.has('bus') ? this.T.bus : null;
    const R = this.L.region, big = e.rank >= 5 ? 2.5 : e.rank <= 1 ? 0.3 : 1, tf = tab(TRUCK_F, h), mt = R.moto * 100;
    const W = [['hatch', 30], ['sedan', 26], ['suv', 18], ['pickup', 6], ['van', 5 + tf], ['bus', e.rank >= 2 && e.rank <= 4 ? 4.5 * tab(BUS_F, h) : e.rank === 1 ? 0.6 * tab(BUS_F, h) : 0.8],
      ['truck', 3 * tf * big], ['semi', e.rank >= 4 ? 1.1 * tf * big : 0], ['moto', mt * (R.moto > 0.1 ? 0.55 : 1)], ['motobox', R.moto > 0.1 ? mt * 0.45 : 0]];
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
  laneOff(e, lane, cor, a) {
    const nd = e.nd;
    let o = e.ow ? (lane - (nd - 1) / 2) * e.lw : (lane + 0.5) * e.lwd;
    if (cor) o = e.ow ? (0.5 - (nd - 1) / 2) * e.lw : e.lwd;       // moto no corredor, entre as duas faixas
    else o += a.mo;
    return o * this.L.region.side;
  }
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
      route: [], rEnd: false, cv: null, sig: false, blk: 0, replan: false, stopped: false, wt: 0, slowT: 0, off: 0, yaw: 0, g: 0, x: 0, y: 0, z: 0, has: false,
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
    a.v = this.L.region.ms[e.cls] * a.fac * 0.6;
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
  pick(a, e, dir, lane, strict) {
    const n = dir > 0 ? e.nb : e.na, me = dir > 0 ? e.enb : e.ena, side = this.L.region.side, c = [];
    let anyLegal = false;
    for (const en of n.e) {
      const f = en.edge;
      if (f === e || !en.dep || f.cls > BUSWAY || f.dead) continue;
      if (f.cls === BUSWAY && a.T.id !== 'bus') continue;
      const cs = -(me.dx * en.dx + me.dz * en.dz);                          // 1 = em frente
      if (cs < -0.8) continue;
      const ts = cs > 0.7 ? 0 : me.dz * en.dx - me.dx * en.dz > 0 ? 1 : -1; // 1 = vira à direita, -1 = à esquerda
      const inner = ts * side < 0, legal = e.nd === 1 || ts === 0 || (inner ? lane === 0 : lane === e.nd - 1);
      let w = ROUTE_W[f.cls] * (cs > 0.7 ? 1 : cs > -0.3 ? 0.3 : 0.08) * (f.cls === e.cls ? 2 : 1);
      if (f.cls === BUSWAY) w = 20;
      if (a.heavy && a.T.id !== 'bus' && f.rank <= 1) w *= 0.15;
      if (f.cls !== BUSWAY) {
        const al = en.dx * a.hx + en.dz * a.hz;                              // quanto esse braço leva para o destino
        w *= 0.12 + 1.9 * Math.max(0, al) ** 2 + (al > 0 ? 0.25 : 0);
        const fn = en.end === 0 ? f.nb : f.na;
        if (fn.e.length === 1 && !fn.open) w *= 0.03;                        // não entra em rua sem saída
      }
      c.push({ en, w, cs, ts, inner, legal }); anyLegal ||= legal;
    }
    if (!c.length) return null;
    const p = pickW(strict && anyLegal ? c.filter((x) => x.legal) : c, (x) => x.w), f = p.en.edge;
    return { edge: f, dir: p.en.end === 0 ? 1 : -1, en: p.en, turn: Math.acos(Math.min(1, Math.max(-1, p.cs))), inner: p.ts !== 0 && p.inner, st: p.ts === 0,
      lane: p.ts === 0 ? Math.min(lane, f.nd - 1) : p.inner ? 0 : f.nd - 1,     // entra na faixa mais próxima
      need: p.ts === 0 || e.nd === 1 ? -1 : p.inner ? 0 : e.nd - 1 };            // faixa em que tem de estar antes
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
  mustStop(a, n, en, nx, dist, now) {
    const out = nx.en, ctl = n.ctl && en.ph >= 0 ? n.ctl : null, inner = nx.inner;
    if (ctl) {
      const st = sigState(ctl, en.ph, now);
      if (st === 1 && dist > (a.v * a.v) / 7 && !(inner && a.wt > 2)) return 2;
      if (st === 2 && !(inner && a.wt > 2 && sigClear(ctl, en.ph, now))) return 2;
    }
    if (n.ve < 3) return 0;
    if (dist > (a.v * a.v) / 5 + 10) return 0;                                 // ainda longe: decide quando chegar perto
    if (en.ped > 0 || out.ped > 0) return 1;                                   // gente na faixa de pedestres
    if (!ctl && a.wt < 10 && ((en.pw > 0 && en.zebra) || (out.pw > 0 && out.zebra)) && dist > (a.v * a.v) / 7) return 1; // alguém esperando para atravessar: para e dá passagem
    if (en.stop === 1 && !a.stopped) { if (a.v < 0.7 && dist < 2.6) a.stopped = true; else return 1; }
    const box = n.box;
    for (let i = box.length - 1; i >= 0; i--) {
      const b = box[i];
      if (!boxLive(b, now)) { box.splice(i, 1); continue; }
      if (movX(en, out, b.from, b.to)) return 1;
    }
    // quem tem preferência e vem chegando
    const gapT = a.wt > 20 ? 2.5 : 4.5;
    for (const o of n.e) {
      if (o === en || !o.arr || o.edge.cls > BUSWAY) continue;
      if (ctl && o.ph >= 0 && sigState(n.ctl, o.ph, now) === 2) continue;
      const prio = !ctl && (en.stop ? 1 : 0) !== (o.stop ? 1 : 0) ? !!en.stop : 0;   // true: eu dou a vez; false: ele; 0: empate
      if (prio === false) continue;
      const q = o.edge.q[o.end === 0 ? 1 : 0];
      for (let j = 0; j < q.length && j < 2; j++) {
        const b = q[j], bn = b.route[0];
        if (!bn || b.hold === n || b.v < 1.5) continue;
        if (prio === 0 && !(inner && !bn.inner)) continue;                     // empate: só quem cruza a contramão dá a vez
        const db = o.edge.len - o.sl - b.s;
        if (db < b.v * gapT + 4 && movX(en, out, o, bn.en)) return 1;
      }
    }
    if (a.zipT === now) return 1;                                              // atrás de alguém no zíper: a vez é dele
    box.push({ a, from: en, to: out, t: now }); a.hold = n;
    return 0;
  }

  // curva dentro do cruzamento: da faixa em que está (no fim do trecho) até a faixa de destino (no começo do próximo)
  curve(a, e, dir, en, nx) {
    const f = nx.edge, ra = Math.min(en.sd, e.len * 0.45), rb = Math.min(nx.en.sd, f.len * 0.45);
    SC.k = dir > 0 ? e.n - 2 : 0;
    let p = sample(e, dir > 0 ? e.len - ra : ra, SC);
    const t0x = p.tx * dir, t0z = p.tz * dir, x0 = p.x - t0z * a.off, z0 = p.z + t0x * a.off, y0 = p.y;
    SC.k = nx.dir > 0 ? 0 : f.n - 2;
    p = sample(f, nx.dir > 0 ? rb : f.len - rb, SC);
    const t3x = p.tx * nx.dir, t3z = p.tz * nx.dir, o3 = this.laneOff(f, nx.lane, a.T.moto && f.nd >= 2, a), x3 = p.x - t3z * o3, z3 = p.z + t3x * o3;
    const k = 0.38 * Math.hypot(x3 - x0, z3 - z0);
    a.cv = { x0, z0, x1: x0 + t0x * k, z1: z0 + t0z * k, x2: x3 - t3x * k, z2: z3 - t3z * k, x3, z3, y0, y3: p.y, ra, tot: ra + rb, from: e, to: f };
  }

  update(dt, h, frustum, cam, focus, night) {
    const L = this.L, R = L.region, now = L.t, net = L.net;
    if (this.fill > 0) this.fill -= dt;
    // ---- população: quanto cabe agora (hora × vias em volta) e onde nascer
    if ((this.spawnT -= dt) <= 0) {
      this.spawnT = 1.5;
      const f = tab(WEEKEND ? END_V : DAY_V, h);
      this.pool = []; this.poolW = 0;
      for (const e of net.edges) {
        if (e.cls > BUSWAY || e.len < 30) continue;
        const d = Math.hypot(e.mx - focus.x, e.mz - focus.z);
        if (d > R_VEH) continue;
        const w = (e.len / 1000) * e.lanes * V_DENS[e.cls] * (e.cls === BUSWAY ? tab(BUS_F, h) : f);
        this.pool.push({ e, w }); this.poolW += w;
      }
      this.target = Math.min(MAXV, Math.round(this.poolW));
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
    for (const a of this.list) { if (!a.has) continue; const key = Math.floor(a.x / 16) * 8192 + Math.floor(a.z / 16); let c = GR.get(key); if (!c) GR.set(key, (c = [])); c.push(a); }

    const PX = L.ped ? L.ped.list.filter((p) => p.xing) : [];        // pedestres atravessando agora

    // ---- cada veículo
    for (let i = this.list.length - 1; i >= 0; i--) {
      const a = this.list[i]; let e = a.edge;
      if (a.route.length < 3 && !a.rEnd) this.plan(a);
      const nx = a.route[0], n = a.dir > 0 ? e.nb : e.na, en = a.dir > 0 ? e.enb : e.ena, rem = e.len - a.s, zr = Math.min(en.sd, e.len * 0.45);
      if (nx && nx.st) nx.lane = Math.min(a.lane, nx.edge.nd - 1);     // em frente: segue na mesma faixa
      let vmax = R.ms[e.cls] * a.fac;
      if (e.ramp) vmax = Math.min(vmax, 12.5);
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
          if (rem > m.z + 12) continue;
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
        if (nx && dist > -1 && dist < 110 && a.hold !== n) {
          const st = full && n.ve >= 3 ? 1 : this.mustStop(a, n, en, nx, dist, now);
          if (st) { why = st; if (dist + 1.2 < gap) { gap = dist + 1.2; vl = 0; a.blk = full ? 5 : 3 + st * 3; } }
        }
        if (nx && nx.turn > 0.5) { const vt = 3.2 + 4.5 * (1 - Math.min(1, nx.turn / 1.6)); vmax = Math.min(vmax, Math.sqrt(vt * vt + 3.2 * Math.max(0, rem - en.sd))); }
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
            if (g2 < gap) { gap = g2; vl = Math.max(0, b.v * co); a.blk = 4; lead = b; }
          }
        }
        // pedestre atravessando logo à frente: para antes dele, sempre
        for (const p of PX) {
          const dx = p.x - a.x, dz = p.z - a.z, fw = dx * fx + dz * fz;
          if (fw <= 0 || fw > a.L / 2 + 4 + a.v * 0.9 || Math.abs(dx * fz - dz * fx) > a.T.W / 2 + 0.9 || Math.abs(p.y - a.y) > 2.5) continue;
          const g2 = fw - a.L / 2 - 0.4;
          if (g2 < gap) { gap = g2; vl = 0; a.blk = 6; lead = null; }
        }
      }
      if (a.slowT > 0) { a.slowT -= dt; vmax = Math.min(vmax, 6); }
      // ônibus: para no ponto (faixa de fora) a cada poucas quadras
      if (a.bus) {
        if (a.dwell > 0) { a.dwell -= dt; vmax = 0; if (a.dwell <= 0) a.bus = 250 + rnd() * 350; }
        else if (a.bus < 40 && e.rank <= 4 && !e.kind && rem > en.sl + 25) { vmax = Math.min(vmax, Math.sqrt(2.4 * Math.max(0, a.bus))); if (a.bus < 0.6 && a.v < 0.5) a.dwell = 9 + rnd() * 9; }
      }
      // ---- velocidade: distância segura do que está à frente; nunca avança mais do que o espaço livre
      let vt = vmax;
      if (gap < Infinity) { const g = gap - 1.6 - (a.T.moto ? 0 : 0.6); vt = Math.min(vt, g <= 0 ? 0 : Math.sqrt(vl * vl * 0.9 + 5.2 * g)); }
      a.v = Math.max(0, a.v + Math.min(a.T.acc * dt, Math.max(-9 * dt, vt - a.v)));
      let ds = a.v * dt;
      if (gap < Infinity) { const lim = Math.max(0, gap - 0.6); if (ds > lim) { ds = lim; a.v = ds / dt; } }
      a.s += ds; if (a.bus > 0 && a.dwell <= 0) a.bus -= ds;
      a.sig = why === 2 && a.blk !== 4 ? true : !!(lead && lead.sig && lead.v < 0.4);   // parado por sinal fechado (ou na fila de quem está)
      if (a.v < 0.4 && !a.sig && a.dwell <= 0) a.wt += dt; else if (a.v > 2) a.wt = 0;
      if (a.wt > 90 && !a.dying) a.dying = true;

      // ---- faixa: vai para a faixa da próxima conversão (caminhão e ônibus, para a de fora); travado, tenta a do lado
      const to = this.laneOff(e, a.lane, a.cor, a);
      if (a.laneOld >= 0 && Math.abs(to - a.off) < 0.45) a.laneOld = -1;
      if (!a.cor && e.nd > 1 && a.laneOld < 0 && !a.cv) {
        const need = nx ? nx.need : -1, want = need >= 0 ? need : a.heavy ? e.nd - 1 : -1;
        if (rem > en.sl + 10) {
          let nl = -1;
          if (want >= 0) { if (want !== a.lane) nl = a.lane + Math.sign(want - a.lane); }
          else if (a.dwell <= 0 && (a.lcT -= dt) <= 0 && (a.wt > 2.5 || (vt < vmax * 0.7 && gap < 45))) {
            a.lcT = 1.2 + rnd();
            let best = Math.min(gap, 200) + 12;                                             // só vale se a outra faixa tiver bem mais espaço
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
            if (free) { a.laneOld = a.lane; a.lane = nl; a.wt = 0; }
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
            a.route.length = 0; a.rEnd = false; a.slowT = 3; a.laneOld = -1; a.off = this.laneOff(e, a.lane, a.cor, a);
            const rb = Math.min(7, e.len * 0.4), p = sample(e, a.dir > 0 ? rb : e.len - rb, a), tx = p.tx * a.dir, tz = p.tz * a.dir, x3 = p.x - tz * a.off, z3 = p.z + tx * a.off;
            const k = Math.max(4.5, 0.38 * Math.hypot(x3 - a.x, z3 - a.z)), sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
            a.cv = { x0: a.x, z0: a.z, x1: a.x + sy * k, z1: a.z + cy * k, x2: x3 - tx * k, z2: z3 - tz * k, x3, z3, y0: a.y, y3: p.y, ra: 0, tot: rb, from: null, to: e };
          } else { this.remove(a); continue; }
        } else {
          if (!a.cv || a.cv.to !== nx.edge || a.cv.from !== e) this.curve(a, e, a.dir, en, nx);
          this.unq(a); a.route.shift();
          a.s -= e.len; a.edge = e = nx.edge; a.dir = nx.dir; a.di = nx.dir > 0 ? 0 : 1; a.lane = nx.lane; a.laneOld = -1; a.k = nx.dir > 0 ? 0 : e.n - 2;
          a.cor = !!a.T.moto && e.nd >= 2; a.stopped = false; a.replan = false; a.off = this.laneOff(e, a.lane, a.cor, a); if (nx.turn > 0.5) a.slowT = 1.2;
          if (a.s > e.len - 0.1) a.s = e.len - 0.1;
          e.q[a.di].push(a); a.qi = e.q[a.di].length - 1; this.busy.add(e);
        }
      } else if (nx && !a.cv && rem - ds <= zr) this.curve(a, e, a.dir, en, nx);

      // ---- posição: na faixa, ou na curva do cruzamento
      const p = sample(e, a.dir > 0 ? a.s : e.len - a.s, a), cv = a.cv;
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
        const tx = p.tx * a.dir, tz = p.tz * a.dir, md = 0.3 * ds;                      // só desloca de lado andando para a frente
        a.off += Math.min(md, Math.max(-md, to - a.off));
        X = p.x - tz * a.off; Z = p.z + tx * a.off;
      }
      if (!a.has) { a.has = true; a.yaw = Math.atan2(p.tx * a.dir, p.tz * a.dir); a.x = X; a.z = Z; }
      const mdx = X - a.x, mdz = Z - a.z;
      if (mdx * mdx + mdz * mdz > 1e-6) { let dy = Math.atan2(mdx, mdz) - a.yaw; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI; a.yaw += dy * Math.min(1, dt * 12); }
      a.x = X; a.z = Z; a.y = Y; a.g += (G - a.g) * Math.min(1, dt * 4);

      // ---- saída de cena (longe da área viva, ou sobrando para a hora) e entrada/saída suaves
      const dfx = a.x - focus.x, dfz = a.z - focus.z;
      if (!a.dying && (dfx * dfx + dfz * dfz > (R_VEH + 140) ** 2 || (extra > 0 && (i & 7) === 0)) && !frustum.containsPoint(V3.set(a.x, a.y + 1, a.z))) { if (extra > 0) extra--; this.remove(a); continue; }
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
const V3 = new THREE.Vector3(), SPH = new THREE.Sphere(), LOD_NEAR = 170, P_NEAR = 110, P_FAR = 300;

// ------------------------------------------------------------------------------------------------ pedestres
// Andam pela calçada de um lado da via. Na esquina (canto entre dois braços do cruzamento) seguem pela calçada
// do braço vizinho ou atravessam um dos dois braços — só na faixa de pedestres, e só quando é seguro: sinal
// fechado para os carros daquele braço (ou, sem sinal, nenhum carro chegando) e ninguém já dentro do cruzamento
// indo para lá. Com gente na faixa, os carros esperam na linha de retenção (Vehicles.mustStop).
class Peds {
  constructor(L) {
    this.L = L; this.list = []; this.spawnT = 0; this.fill = 2; this.pool = []; this.poolW = 0; this.target = 0; this.nCross = 0; this.nDone = 0; this.dn = []; this.df = []; this.nDraw = 0;
    this.group = new THREE.Group(); L.ctx.scene.add(this.group);
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const torso = new GB(), head = new GB(), leg = new GB();
    torso.box(0, 1.1, 0, 0.19, 0.29, 0.11, WHITE);
    for (const sx of [-1, 1]) torso.box(sx * 0.245, 1.08, 0, 0.05, 0.28, 0.06, [0.9, 0.9, 0.9]);
    head.box(0, 1.545, 0.005, 0.095, 0.115, 0.1, WHITE); head.box(0, 1.665, -0.012, 0.1, 0.035, 0.108, [0.12, 0.09, 0.07]);
    head.box(0, 1.56, -0.1, 0.1, 0.09, 0.02, [0.12, 0.09, 0.07]); head.box(0, 1.41, 0, 0.05, 0.03, 0.05, WHITE);
    leg.box(0, -0.4, 0, 0.075, 0.4, 0.08, WHITE); leg.box(0, -0.79, 0.035, 0.078, 0.03, 0.115, [0.12, 0.12, 0.12]);
    const mk = (g) => { const m = new THREE.InstancedMesh(g.build(), this.mat, MAXP); m.count = 0; m.frustumCulled = false; m.receiveShadow = true; m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAXP * 3), 3); this.group.add(m); return m; };
    this.torso = mk(torso); this.head = mk(head); this.legL = mk(leg); this.legR = mk(leg);
    this.parts = [this.torso, this.head, this.legL, this.legR];
  }
  dispose() { for (const p of this.list) { this.unwait(p); if (p.xing) p.xing.ped--; } this.L.ctx.scene.remove(this.group); for (const m of this.parts) { m.geometry.dispose(); m.dispose(); } this.mat.dispose(); }
  onRelink() { for (let i = this.list.length - 1; i >= 0; i--) { const p = this.list[i]; p.xing = null; p.xw = null; if (p.edge.dead) this.remove(i); } this.spawnT = 0; if (this.list.length < 5) this.fill = 2; }
  remove(i) { const p = this.list[i]; this.unwait(p); if (p.xing) { p.xing.ped--; p.xing = null; } const l = this.list.pop(); if (i < this.list.length) { this.list[i] = l; this.paint(i, l); } }
  paint() {} // as cores vão por quadro, junto com as matrizes dos que são desenhados
  unwait(p) { if (p.xw && p.xw.w) { p.xw.w = 0; p.xw.x.pw--; } }
  walkable(e) { return !e.dead && !e.kind && e.rank < 5 && P_DENS[e.cls] > 0; }
  place(p) { // ponto na calçada: ao lado da pista (ou no meio do calçadão)
    const e = p.edge, s = sample(e, p.s, p), lat = e.cls === PEDWAY ? p.lat - 1.4 : e.w / 2 + p.lat;
    p.tx = s.x - s.tz * lat * p.side; p.tz = s.z + s.tx * lat * p.side;
  }
  // passa para a calçada de outro braço (ou do mesmo), na ponta junto ao nó; vai andando até lá
  hop(p, arm, side) {
    const e = arm.edge; p.edge = e; p.side = side; p.dir = arm.end === 0 ? 1 : -1;
    p.s = arm.end === 0 ? Math.min(arm.xd, e.len / 2) : Math.max(e.len - arm.xd, e.len / 2); p.k = arm.end === 0 ? 0 : e.n - 2;
    this.place(p); p.ex = p.x - p.tx; p.ez = p.z - p.tz;
  }
  // dá para atravessar o braço x agora?
  safe(x, n, waited) {
    const e = x.edge;
    if (e.cls > BUSWAY) return true;                                           // via sem trânsito simulado
    for (const b of n.box) if (boxLive(b, this.L.t) && (b.to === x || b.from === x)) return false;
    const qin = e.q[x.end === 0 ? 1 : 0], qout = e.q[x.end === 0 ? 0 : 1];
    if (n.ctl && x.ph >= 0) { if (sigState(n.ctl, x.ph, this.L.t) !== 2) return false; }
    const gap = waited > 15 ? 2 : 3.5;
    for (let j = 0; j < qin.length && j < 2; j++) { const b = qin[j], db = e.len - x.sl - b.s - b.L / 2; if (db < -0.5 || (b.v > 0.6 && db < b.v * gap + 3)) return false; }
    for (let j = qout.length - 1; j >= 0 && j >= qout.length - 2; j--) { const b = qout[j]; if (b.s - b.L / 2 < x.sl) return false; }
    return true;
  }
  // lado da via que tem calçada: em pista de mão única de avenida (pista dupla) só o de fora — o outro é o canteiro
  kerb(e, side) { return !(e.ow && e.rank >= 3) || side === e.ow * this.L.region.side; }
  // está na esquina do braço `en` (chegou pela calçada dele ou acabou de atravessá-lo: `crossed`): escolhe por onde
  // segue — calçada do braço vizinho, ou atravessa um dos dois braços da esquina na faixa. Falso = saiu da área viva.
  arrive(p, n, en, crossed) {
    const m = n.e.length, cw = en.end === 0 ? p.side : -p.side, k = cw > 0 ? en.idx : (en.idx - 1 + m) % m, opts = [];
    const sideAt = (o) => { const ocw = o === n.e[k] ? 1 : -1; return o.end === 0 ? ocw : -ocw; };      // lado do braço `o` que dá nesta esquina
    if (m > 1) for (const o of [n.e[k], n.e[(k + 1) % m]]) {
      if (!this.walkable(o.edge) || (o === en && !crossed)) continue;
      const side = o === en ? p.side : sideAt(o);
      const al = o.dx * p.hx + o.dz * p.hz;                                    // esse braço leva para onde ele quer ir?
      opts.push({ o, side, x: null, w: P_DENS[o.edge.cls] * (this.kerb(o.edge, side) ? 1 : 0.03) * (0.15 + 1.85 * Math.max(0, al) ** 2) });
    }
    if (m >= 3) for (const x of [n.e[(k + 1) % m], n.e[k]]) if (x !== crossed && (x.edge.cls > BUSWAY ? !x.edge.kind : x.zebra)) {
      const al = -sideAt(x) * (x.end === 0 ? 1 : -1) * (-x.dz * p.hx + x.dx * p.hz);   // atravessar vai no rumo dele?
      opts.push({ o: null, x, w: P_DENS[en.edge.cls] * (0.06 + 1.1 * Math.max(0, al) ** 2) });
    }
    if (!opts.length) { if (n.open && !crossed) return false; p.dir = en.end === 0 ? 1 : -1; p.hx = -p.hx; p.hz = -p.hz; return true; }
    const c = pickW(opts, (o) => o.w);
    if (c.x) { if (c.x !== en) this.hop(p, c.x, sideAt(c.x)); p.xw = { x: c.x, n, t: 0 }; this.nCross++; }
    else if (c.o === en) p.dir = en.end === 0 ? 1 : -1;
    else this.hop(p, c.o, c.side);
    return true;
  }
  spawn(frustum, cam) {
    if (!this.poolW || this.list.length >= MAXP) return;
    let r = rnd() * this.poolW, e = null;
    for (const it of this.pool) { r -= it.w; if (r <= 0) { e = it.e; break; } }
    if (!e || e.dead) return;
    const kid = rnd() < 0.06, jog = !kid && rnd() < 0.04, lo = Math.min(e.ena.xd, e.len / 2), hi = Math.max(e.len - e.enb.xd, e.len / 2);
    const p = { edge: e, s: lo + rnd() * (hi - lo), k: 0, dir: rnd() < 0.5 ? 1 : -1, side: rnd() < 0.5 ? 1 : -1, lat: 0.9 + rnd() * 1.5, v0: jog ? 2.9 + rnd() * 0.6 : 1.05 + rnd() * 0.55, idle: rnd() < 0.12 ? 4 + rnd() * 25 : 0,
      sc: kid ? 0.62 + rnd() * 0.12 : 0.9 + rnd() * 0.17, ph: rnd() * 6.28, ex: 0, ez: 0, x: 0, y: 0, z: 0, yaw: rnd() * 6.28, yT: 0, ty: null, grow: 0, tx: 0, tz: 0, xw: null, xing: null, hx: 0, hz: 0, mv: 0, sw: 0, bob: 0,
      c0: hex(SHIRT[(rnd() * SHIRT.length) | 0]), c1: hex(SKIN[(rnd() * SKIN.length) | 0]), c2: hex(PANTS[(rnd() * PANTS.length) | 0]) };
    if (!this.kerb(e, p.side)) p.side = -p.side;
    { const r = rnd() * 6.2832; p.hx = Math.sin(r); p.hz = Math.cos(r); const al = (e.tx[0] * p.hx + e.tz[0] * p.hz) * p.dir; if (al < 0) p.dir = -p.dir; } // tem um rumo e começa andando para ele
    this.place(p);
    if (this.fill <= 0) { const dx = p.tx - cam.x, dz = p.tz - cam.z; if (dx * dx + dz * dz < 200 * 200 && frustum.containsPoint(V3.set(p.tx, SMP.y + 1, p.tz))) return; }
    p.x = p.tx; p.z = p.tz; p.y = SMP.y - 0.2;
    this.paint(this.list.length, p); this.list.push(p);
  }
  update(dt, h, frustum, cam, focus) {
    const L = this.L, net = L.net, world = L.ctx.world, c = L.ctx.focus ? focus : cam;
    if (this.fill > 0) this.fill -= dt;
    if ((this.spawnT -= dt) <= 0) {
      this.spawnT = 1.5;
      const f = tab(WEEKEND ? END_P : DAY_P, h);
      this.pool = []; this.poolW = 0;
      for (const e of net.edges) {
        if (!this.walkable(e) || e.len < 14 || Math.hypot(e.mx - c.x, e.mz - c.z) > R_PED) continue;
        const w = (e.len / 1000) * P_DENS[e.cls] * f; this.pool.push({ e, w }); this.poolW += w;
      }
      this.target = Math.min(MAXP, Math.round(this.poolW));
    }
    for (let i = this.fill > 0 ? 50 : 3; i > 0 && this.list.length < this.target; i--) this.spawn(frustum, cam);
    let extra = this.list.length - this.target - 6;
    const MT = this.torso.instanceMatrix.array, MH = this.head.instanceMatrix.array, ML = this.legL.instanceMatrix.array, MR = this.legR.instanceMatrix.array;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i]; let e = p.edge, v = p.v0;
      if (p.xw) v = 0;
      else if (p.idle > 0) { p.idle -= dt; v = 0; } else if (rnd() < dt * 0.012) p.idle = 3 + rnd() * 14;
      if (v > 0) {
        p.s += v * dt * p.dir;
        const lo = Math.min(e.ena.xd, e.len / 2), hi = Math.max(e.len - e.enb.xd, e.len / 2);
        if (p.dir > 0 ? p.s >= hi : p.s <= lo) {
          p.s = p.dir > 0 ? hi : lo;
          if (!this.arrive(p, p.dir > 0 ? e.nb : e.na, p.dir > 0 ? e.enb : e.ena)) { this.remove(i); continue; }
          e = p.edge;
        }
      }
      this.place(p);
      let el = Math.hypot(p.ex, p.ez);
      if (el > 1e-3) { const x = p.xing, hurry = x && p.xw.n.ctl && x.ph >= 0 && sigState(p.xw.n.ctl, x.ph, L.t) !== 2;   // o sinal abriu para os carros: aperta o passo
        const k = Math.max(0, el - (x ? (hurry ? 2.9 : 1.45) : Math.max(p.v0, 1.2)) * dt) / el; p.ex *= k; p.ez *= k; el *= k; }
      if (p.xw && el < 0.25) {
        const w = p.xw;
        if (p.xing) {                                                          // chegou do outro lado
          p.xing.ped--; p.xing = null; p.xw = null; this.nDone++;
          this.arrive(p, w.n, w.x, w.x);
        } else if ((w.w || (w.w = 1, w.x.pw++), (w.t += dt) > 0.7) && this.safe(w.x, w.n, w.t)) { // pisa na faixa
          this.unwait(p); w.x.ped++; p.xing = w.x;
          const ox = p.tx, oz = p.tz; p.side = -p.side; this.place(p); p.ex += ox - p.tx; p.ez += oz - p.tz;
        }
      }
      const nx = p.tx + p.ex, nz = p.tz + p.ez, mdx = nx - p.x, mdz = nz - p.z, mv = Math.hypot(mdx, mdz);
      if (mv > 1e-4) { let dy = Math.atan2(mdx, mdz) - p.yaw; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI; p.yaw += dy * Math.min(1, dt * 6); p.ph += mv * 4.3 / p.sc; }
      p.x = nx; p.z = nz;
      if ((p.yT -= dt) <= 0) { p.yT = 0.22 + rnd() * 0.1; p.ty = world.heightAt(p.x, p.z); if (p.ty == null) p.ty = SMP.y - 0.25; }
      p.y += (p.ty - p.y) * Math.min(1, dt * 9);
      const dcx = p.x - c.x, dcz = p.z - c.z, far = dcx * dcx + dcz * dcz > (R_PED + 50) ** 2;
      if (!p.xing && (far || (extra > 0 && (i & 3) === 0)) && (far || !frustum.containsPoint(V3.set(p.x, p.y + 1, p.z)))) { if (extra > 0) extra--; this.remove(i); continue; }
      if (p.grow < 1) p.grow = Math.min(1, p.grow + dt * 2);
      // ---- o que desenhar: fora do quadro ou longe demais, nada; a meia distância, sem as pernas
      p.mv = mv; p.sw = mv > 1e-4 ? Math.sin(p.ph) * Math.min(0.62, 0.3 + (mv / dt) * 0.16) : 0;
      const ddx = p.x - cam.x, ddy = p.y - cam.y, ddz = p.z - cam.z, d2 = ddx * ddx + ddy * ddy + ddz * ddz;
      if (d2 > P_FAR * P_FAR) continue;
      SPH.center.set(p.x, p.y + 0.9, p.z); SPH.radius = 1.4;
      if (!frustum.intersectsSphere(SPH)) continue;
      (d2 < P_NEAR * P_NEAR ? this.dn : this.df).push(p);
    }
    // ---- matrizes: tronco e cabeça juntos; cada perna gira no quadril. Os de perto primeiro (só eles têm pernas)
    const dn = this.dn, df = this.df, nN = dn.length, nA = nN + df.length;
    const CT = this.torso.instanceColor.array, CH = this.head.instanceColor.array, CL = this.legL.instanceColor.array, CR = this.legR.instanceColor.array;
    for (let i = 0; i < nA; i++) {
      const p = i < nN ? dn[i] : df[i - nN], o = i * 16, c = i * 3;
      const s = p.sc * p.grow, sy = Math.sin(p.yaw), cy = Math.cos(p.yaw), sw = p.sw, bob = Math.abs(Math.cos(p.ph)) * 0.025 * s;
      CT[c] = p.c0[0]; CT[c + 1] = p.c0[1]; CT[c + 2] = p.c0[2]; CH[c] = p.c1[0]; CH[c + 1] = p.c1[1]; CH[c + 2] = p.c1[2];
      for (const M of [MT, MH]) {
        M[o] = cy * s; M[o + 1] = 0; M[o + 2] = -sy * s; M[o + 3] = 0; M[o + 4] = 0; M[o + 5] = s; M[o + 6] = 0; M[o + 7] = 0;
        M[o + 8] = sy * s; M[o + 9] = 0; M[o + 10] = cy * s; M[o + 11] = 0; M[o + 12] = p.x; M[o + 13] = p.y + bob; M[o + 14] = p.z; M[o + 15] = 1;
      }
      if (i >= nN) continue;
      CL[c] = CR[c] = p.c2[0]; CL[c + 1] = CR[c + 1] = p.c2[1]; CL[c + 2] = CR[c + 2] = p.c2[2];
      for (let g = 0; g < 2; g++) {
        const M = g ? MR : ML, a = g ? -sw : sw, ca = Math.cos(a), sa = Math.sin(a), hx = (g ? -0.095 : 0.095) * s;
        M[o] = cy * s; M[o + 1] = 0; M[o + 2] = -sy * s; M[o + 3] = 0;
        M[o + 4] = sy * sa * s; M[o + 5] = ca * s; M[o + 6] = cy * sa * s; M[o + 7] = 0;
        M[o + 8] = sy * ca * s; M[o + 9] = -sa * s; M[o + 10] = cy * ca * s; M[o + 11] = 0;
        M[o + 12] = p.x + cy * hx; M[o + 13] = p.y + 0.82 * s + bob; M[o + 14] = p.z - sy * hx; M[o + 15] = 1;
      }
    }
    dn.length = 0; df.length = 0; this.nDraw = nA;
    for (const m of this.parts) { const leg = m === this.legL || m === this.legR; m.count = leg ? nN : nA; m.visible = m.count > 0; if (m.count) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; } }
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

// ------------------------------------------------------------------------------------------------ pássaros
// Cada pássaro voa em círculo em volta do centro do seu bando (tudo no shader: o processador não faz nada por
// quadro). Bandos nascem por célula de 350 m em volta da câmera; planadores (urubus, gaviões) giram no alto.
class Birds {
  constructor(L) {
    this.L = L; this.cell = null;
    const N = MAXB, pos = new Float32Array(N * 9 * 3), wing = new Float32Array(N * 9), b1 = new Float32Array(N * 9 * 4), b2 = new Float32Array(N * 9 * 4), b3 = new Float32Array(N * 9 * 4);
    // corpo (triângulo comprido) + duas asas; x = envergadura, z = frente
    const SH = [[0, 0, 0.55], [-0.12, 0, -0.45], [0.12, 0, -0.45], [0.05, 0, 0.3], [0.05, 0, -0.25], [1, 0, -0.1], [-0.05, 0, 0.3], [-1, 0, -0.1], [-0.05, 0, -0.25]];
    for (let i = 0; i < N; i++) for (let v = 0; v < 9; v++) { pos.set(SH[v], (i * 9 + v) * 3); wing[i * 9 + v] = Math.abs(SH[v][0]) > 0.5 ? 1 : 0; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aWing', new THREE.BufferAttribute(wing, 1));
    g.setAttribute('aB1', new THREE.BufferAttribute(b1, 4)); g.setAttribute('aB2', new THREE.BufferAttribute(b2, 4)); g.setAttribute('aB3', new THREE.BufferAttribute(b3, 4));
    this.b = [b1, b2, b3]; this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uAct: { value: 1 }, uLight: { value: 1 }, uCam: { value: new THREE.Vector3() } },
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float aWing; attribute vec4 aB1, aB2, aB3;
        uniform float uTime, uAct; uniform vec3 uCam;
        varying float vShade;
        void main() {
          float a = aB2.x + uTime * aB2.y, r = aB1.w, soar = aB3.w, size = aB2.w;
          vec3 c = aB1.xyz + vec3(cos(a) * r, sin(uTime * 0.21 + aB2.x * 3.0) * aB3.x, sin(a) * r);
          vec2 d = vec2(-sin(a), cos(a)) * sign(aB2.y);
          // bate as asas em rajadas (planador: asas abertas, levemente em V)
          float burst = smoothstep(0.25, 0.4, fract(uTime * 0.19 + aB2.x * 1.7));
          float flap = mix(sin(uTime * aB2.z + aB2.x * 11.0) * 0.65 * burst + 0.08, 0.16, soar);
          float act = step(aB3.y, uAct) * step(soar, 0.5 + uAct) * (1.0 - smoothstep(650.0, 800.0, distance(c, uCam)));
          vec3 p = c + (vec3(d.y, 0.0, -d.x) * position.x + vec3(d.x, 0.0, d.y) * position.z + vec3(0.0, aWing * flap, 0.0)) * size * act;
          vShade = 0.75 + 0.5 * aWing * flap;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uLight; varying float vShade;
        void main() {
          gl_FragColor = vec4(vec3(0.085, 0.08, 0.078) * vShade * uLight, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; L.ctx.scene.add(this.mesh);
  }
  dispose() { this.L.ctx.scene.remove(this.mesh); this.geo.dispose(); this.mat.dispose(); }
  fill(cx, cz, groundY) {
    const [b1, b2, b3] = this.b, world = this.L.ctx.world, CS = 350, soarK = this.L.region.soar; let n = 0;
    const put = (x, y, z, r, ph, w, flap, size, bob, hide, soar) => {
      if (n >= MAXB) return;
      for (let v = 0; v < 9; v++) { const o = (n * 9 + v) * 4; b1[o] = x; b1[o + 1] = y; b1[o + 2] = z; b1[o + 3] = r; b2[o] = ph; b2[o + 1] = w; b2[o + 2] = flap; b2[o + 3] = size; b3[o] = bob; b3[o + 1] = hide; b3[o + 2] = 0; b3[o + 3] = soar; }
      n++;
    };
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
      const gx = cx + i, gz = cz + j, h = (k) => hash2(gx * 1.37 + k * 17.1, gz * 2.11 - k * 5.3);
      const x = (gx + 0.2 + 0.6 * h(1)) * CS, z = (gz + 0.2 + 0.6 * h(2)) * CS, gy = world.heightAt(x, z) ?? groundY;
      if (h(3) < 0.62) { // bando (pombos, andorinhas, maritacas)
        const cnt = 4 + Math.floor(h(4) * 11), r = 28 + h(5) * 45, alt = 45 + h(6) * 70, sp = 9 + h(7) * 4, dirS = h(8) < 0.5 ? 1 : -1, hide = h(9) * 0.9;
        for (let b = 0; b < cnt; b++) { const q = (k) => hash2(gx * 3.1 + b * 7.7 + k, gz * 1.3 - b * 2.9 + k * 3.3);
          put(x + (q(1) - 0.5) * 9, gy + alt + (q(2) - 0.5) * 7, z + (q(3) - 0.5) * 9, r + (q(4) - 0.5) * 8, h(10) * 6.28 + (q(5) - 0.5) * 0.5, (sp / r) * dirS, 13 + q(6) * 5, 0.42 + q(7) * 0.16, 2 + q(8) * 4, hide, 0); }
      }
      if (h(11) < 0.3 * soarK) { // planadores em térmica
        const cnt = 1 + Math.floor(h(12) * 3.4), dirS = h(13) < 0.5 ? 1 : -1;
        for (let b = 0; b < cnt; b++) { const q = (k) => hash2(gx * 5.3 + b * 3.1 + k, gz * 4.7 + b * 9.1 - k);
          put(x + 90, gy + 160 + q(1) * 150, z - 60, 45 + q(2) * 70, q(3) * 6.28, (7.5 / (45 + q(2) * 70)) * dirS, 0, 1.15 + q(4) * 0.5, 6, 0.3 + q(5) * 0.5, 1); }
      }
    }
    for (let k = n * 36; k < b2.length; k++) b2[k] = 0; // sobras: tamanho zero
    for (const a of ['aB1', 'aB2', 'aB3']) this.geo.attributes[a].needsUpdate = true;
    this.count = n;
  }
  update(dt, h, cam, groundY, sunY) {
    const cx = Math.floor(cam.x / 350), cz = Math.floor(cam.z / 350), key = cx + ',' + cz + ',' + this.L.originKey;
    if (key !== this.cell || (this.retry -= dt) <= 0) { this.cell = key; this.retry = 6; this.fill(cx, cz, groundY); }
    const u = this.mat.uniforms;
    u.uTime.value += dt; u.uAct.value = tab(BIRD_F, h); u.uCam.value.copy(cam);
    u.uLight.value = 0.25 + 0.75 * Math.min(1, Math.max(0, sunY * 4 + 0.2));
    this.mesh.visible = u.uAct.value > 0.01;
  }
}

// ------------------------------------------------------------------------------------------------ conjunto
const life = { parts: new Set(), kinds: new Set(), ctx: null, net: null, region: null, originKey: '', t: 0, syncT: 0, veh: null, ped: null, furn: null, birds: null, frustum: new THREE.Frustum(), pm: new THREE.Matrix4() };
const ORDER = ['veh', 'ped', 'furn', 'birds'];
// cada item liga e desliga sozinho; a parte (simulação) existe enquanto houver algum item dela ligado
const PART = { cars: 'veh', motos: 'veh', bus: 'veh', trucks: 'veh', ped: 'ped', sig: 'furn', signs: 'furn', marks: 'furn', birds: 'birds' };
const KINDS = Object.keys(PART);

function enable(kind, ctx) {
  const part = PART[kind];
  life.ctx = ctx; life.kinds.add(kind); life.parts.add(part);
  if (part === 'furn' && life.furn) life.furn.rebuild();
  if (part !== 'birds') ctx.world.setOption('life', true); // os blocos próximos passam a trazer a rede de vias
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
    life.originKey = ok; life.region = regionOf(world.lat0, world.lng0); life.net = new Net();
    for (const p of ORDER) if (life[p]) { life[p].dispose(); life[p] = null; }
  }
  const on = (p) => life.parts.has(p);
  if (on('veh') && !life.veh) life.veh = new Vehicles(life);
  if (on('ped') && !life.ped) life.ped = new Peds(life);
  if (on('furn') && !life.furn) { life.furn = new Furniture(life); life.furn.rebuild(); }
  if (on('birds') && !life.birds) life.birds = new Birds(life);
  life.t += dt;
  if ((life.syncT -= dt) <= 0) {
    life.syncT = 0.4;
    if (life.net.sync(world, life.region.side)) { life.veh?.onRelink(); life.ped?.onRelink(); life.furn?.rebuild(); }
  }
  const h = ctx.hour ? ctx.hour() : 12, cam = ctx.camera.position, focus = ctx.focus ? ctx.focus() : cam, sunY = ctx.sunDir ? ctx.sunDir.y : 1;
  const night = Math.min(1, Math.max(0, (0.06 - sunY) / 0.14));
  life.frustum.setFromProjectionMatrix(life.pm.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse));
  life.veh?.update(dt, h, life.frustum, cam, focus, night);
  life.ped?.update(dt, h, life.frustum, cam, focus);
  life.furn?.update(night);
  life.birds?.update(dt, h, cam, world.heightAt(cam.x, cam.z) ?? 0, sunY);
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
  mk('ped', 'life-ped', 'Pedestres', 'gente andando pelas calçadas e atravessando na faixa, mais nos horários de movimento'),
  mk('sig', 'life-furn', 'Semáforos', 'semáforos funcionando nos cruzamentos importantes (desligado, os carros continuam obedecendo o sinal)'),
  mk('signs', 'life-furn', 'Placas', 'placas de PARE, de preferência e de velocidade do país'),
  mk('marks', 'life-furn', 'Faixas de pedestres', 'faixas de pedestres e linhas de retenção pintadas no asfalto (desligado, a regra continua valendo)'),
  mk('birds', 'life-birds', 'Pássaros', 'bandos em círculos sobre a cidade e planadores no alto, só de dia'),
];
if (typeof window !== 'undefined') window.life = life; // depuração no console
