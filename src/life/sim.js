// Simulação do trânsito (veículos, trens, tempos dos semáforos e a geometria da sinalização), sem three.js: roda
// no Web Worker (life/sim-worker.js). A página só manda a câmera e os blocos com rede e recebe, a cada quadro, as
// matrizes prontas para as malhas instanciadas (life/life.js).

import { BUSWAY, hash2, sample, Net, laneOffset, junctionCurve, bezPrep, bezAt, bezK, surfY, surfK, movements, exitLane } from './net.js';
import { SH_W, SH_L, MAXV, MAXC, LOD_NEAR, V_DENS, ROUTE_W, DAY_V, END_V, BUS_F, TRUCK_F, tpDefaults, tab, hexLin, regionOf, tuneCtl, sigState, sigClear,
  KIND, VTYPES, CAR_COL, TRUCK_COL, MOTO_COL, RAILT, RAIL_KEYS, MAXT, GB, WHITE, Frust } from './common.js';

export const TP = tpDefaults(); // a página manda os valores guardados logo ao criar o worker
const TRAC = 1.5, TRAIL = 7.5;   // carreta: m de caminho em que o cavalo alinha; do pino ao meio dos eixos da carreta (8,7 no desenho: um pouco menos, para não cortar tanto a esquina)
const MIX = { cars: 'mixCars', motos: 'mixMotos', bus: 'mixBus', trucks: 'mixTrucks' };
const WEEKEND = [0, 6].includes(new Date().getDay());
const rnd = Math.random;

// ------------------------------------------------------------------------------------------------ rodas e suspensão
// Só desenho: nada aqui muda o andar do veículo. A partir do movimento do quadro (posição, rumo, rampa) cada
// veículo desenhado de perto ganha: o giro das rodas (distância andada ÷ raio), o esterço das da frente (modelo de
// bicicleta: entre-eixos × curvatura do caminho) e a carroceria sobre molas com amortecedor — afunda a frente na
// freada e a traseira na arrancada (arfagem), deita para fora da curva (rolagem) e quica nas lombadas, nas
// emendas do asfalto e na troca de rampa (o fim da descida comprime, o topo da subida alivia). A moto não rola
// para fora: inclina para dentro da curva, o ângulo que equilibra a força centrífuga.
// Saída por veículo (6 números): giro (rad), velocidade do giro (rad/s, a página adianta entre quadros), esterço
// (rad), deslocamento vertical da carroceria (m), arfagem (rad, + = frente para baixo), rolagem (rad, + = lado
// direito para baixo).
const SUS = {   // f = frequência da mola (Hz), z = amortecimento (fração do crítico), kp/kr = rad por m/s² de aceleração
  car: { f: 1.45, z: 0.32, kp: 0.0065, kr: 0.0105, bump: 0.035 },
  heavy: { f: 1.1, z: 0.28, kp: 0.0045, kr: 0.0125, bump: 0.05 },
  moto: { f: 2.2, z: 0.4, kp: 0.012, kr: 0, bump: 0.025 },
};
const TAU = Math.PI * 2;
const wrapPi = (a) => a - TAU * Math.floor((a + Math.PI) / TAU);
function susNew() { return { n: -2, x: 0, y: 0, z: 0, yaw: 0, g: 0, v: NaN, ax: 0, ay: 0, ang: rnd() * TAU, rate: 0, st: 0, nb: 3 + rnd() * 20, h: 0, hv: 0, p: 0, pv: 0, r: 0, rv: 0 }; }
function suspend(s, T, rn, dt, yw, px, py, pz, g, W, k) {
  const fx = Math.sin(yw), fz = Math.cos(yw), P = T.moto ? SUS.moto : T.L > 6 ? SUS.heavy : SUS.car;
  const dx = px - s.x, dz = pz - s.z, ds = dx * fx + dz * fz;
  if (s.n !== rn - 1 || Math.abs(ds) > 40 || !(dt > 0)) {   // primeiro quadro de perto (ou salto): parte do repouso
    if (s.n !== rn - 1 || Math.abs(ds) > 40) { s.v = NaN; s.ax = s.ay = s.st = s.h = s.hv = s.p = s.pv = s.r = s.rv = 0; }
    s.x = px; s.y = py; s.z = pz; s.yaw = yw; s.g = g; s.n = rn; s.rate = 0;
  } else {
    const v = ds / dt, dyaw = wrapPi(yw - s.yaw), lo = Math.min(1, dt * 7);
    if (s.v !== s.v) s.v = v;                                                                        // primeiro passo: já vinha andando
    s.ax += (Math.max(-12, Math.min(8, (v - s.v) / dt)) - s.ax) * lo;                                 // aceleração ao longo do veículo
    s.ay += (Math.max(-10, Math.min(10, v * dyaw / dt)) - s.ay) * lo;                                  // aceleração centrípeta (+ = para a esquerda)
    if (Math.abs(ds) > 0.02 && T.wb) s.st += (Math.max(-0.62, Math.min(0.62, Math.atan(T.wb * dyaw / ds))) - s.st) * Math.min(1, dt * 9);
    s.ang = (s.ang + ds / T.wr) % TAU; s.rate = v / T.wr;
    // forças na carroceria: troca de rampa (aceleração vertical da pista ≈ v·dg/dt) e lombadas/emendas a cada tantos m
    s.hv -= Math.max(-4, Math.min(4, v * (g - s.g) / dt)) * dt;                                        // a pista sobe por baixo: a mola comprime
    if ((s.nb -= Math.abs(ds)) <= 0) {                                                                 // lombada/emenda: pancada para cima, a frente antes
      s.nb = 6 + rnd() * 30; const b = P.bump * Math.min(1, Math.abs(v) / 12) * (0.4 + rnd());
      s.hv += b * 8; s.pv -= b * 3 * Math.sign(v);
    }
    s.v = v; s.x = px; s.y = py; s.z = pz; s.yaw = yw; s.g = g; s.n = rn;
    const w = TAU * P.f, w2 = w * w, c = 2 * P.z * w, kp = T.kp ? 0 : P.kp;
    const pT = Math.max(-0.06, Math.min(0.06, -s.ax * kp)) * (T.moto ? 0.6 : 1);
    const rT = T.moto ? -Math.atan(s.ay / 9.81) : Math.max(-0.07, Math.min(0.07, s.ay * P.kr));
    for (let t = dt; t > 1e-6; t -= 1 / 90) {                                                          // mola + amortecedor, passos curtos
      const h = Math.min(t, 1 / 90);
      s.hv += (-w2 * s.h - c * s.hv) * h; s.h += s.hv * h;
      s.pv += (w2 * (pT - s.p) - c * s.pv) * h; s.p += s.pv * h;
      if (T.moto) { s.r += (rT - s.r) * Math.min(1, h * 6); s.rv = 0; }                               // a moto deita sem balançar
      else { s.rv += (w2 * (rT - s.r) - c * s.rv) * h; s.r += s.rv * h; }
    }
    s.h = Math.max(-0.09, Math.min(0.09, s.h)); s.p = Math.max(-0.08, Math.min(0.08, s.p)); s.r = Math.max(-0.8, Math.min(0.8, s.r));
  }
  const o = k * 8;
  W[o] = s.ang; W[o + 1] = s.rate; W[o + 2] = s.st; W[o + 3] = s.h; W[o + 4] = T.kp ? 0 : s.p; W[o + 5] = s.r;
}
// LUZES de cada veículo (W[k·8 + 6..7], ver life.js): seta e freio. Seta (−1 esquerda, +1 direita, o sinal de `sd`
// das conversões e de d.turn): a pedida no modo dirigir; senão a conversão que a rota faz no próximo cruzamento (a
// 60 m dele e durante a curva) ou a troca de faixa em curso. Sai com o lado do modelo (+x = esquerda) e a fase do
// pisca de cada veículo: ±(1 + fase). Freio: parado, ou desacelerando mais que ~0,8 m/s² (segura 0,35 s, sem piscar).
// lado da seta de uma saída `m` vista da chegada `me` (−1 esquerda, 1 direita, 0 em frente): conversão (ts) ou saída
// de bifurcação (div), a mesma conta para quem é dirigido e para os outros veículos
function turnSide(m, me) {
  return m.ts !== 0 ? m.ts : m.div ? (me.dz * m.en.dx - me.dx * m.en.dz > 0 ? 1 : -1) : 0;
}
function lightsOf(a, rn, dt, W, k) {
  let L = a.lt;
  if (!L || L.n < rn - 1) L = a.lt = { n: rn - 1, v: NaN, ac: 0, h: 0, b: 0, ph: ((a.sid * 0.618) % 1) * 0.9 };
  if (L.n !== rn) {                                                    // a carreta pede de novo no mesmo quadro: já está pronto
    const d = a.drv, v = a.fr ? a.fr.v : d && d.rev ? -(d.rv || 0) : a.v;
    if (dt > 0) {
      if (L.v === L.v) L.ac += ((v - L.v) / dt - L.ac) * Math.min(1, dt * 6);
      L.h = Math.abs(v) < 0.3 || L.ac < -0.8 ? 0.35 : L.h - dt;
    }
    L.v = v; L.n = rn;
    const nx = a.route && a.route[0], e = a.edge, near = nx && nx.sd && e && e.len - a.s < (d ? 70 : 60) ? nx.sd : 0;
    L.b = (d && (a.fr ? d.gb : d.turn)) || (a.cv ? a.cvsd || 0 : near) || (a.fr ? 0 : a.lc || 0);
  }
  const o = k * 8;
  W[o + 6] = L.b ? -L.b * (1 + L.ph) : 0; W[o + 7] = L.h > 0 ? 1 : 0;
}
// PÉ NO FREIO (e no acelerador) de um motorista: a aceleração não salta para o que a velocidade-alvo pede — cresce
// aos poucos (limite de "tranco", m/s³) e, perto de parar, ele alivia o freio para o carro não dar o solavanco do fim.
// Cada freada tem seu jeito: firmeza e alívio variam (B.f), e de vez em quando (~5%) o motorista se distrai — demora
// um instante e freia brusco, sem aliviar no fim (o carro balança). O limite de espaço (gap) continua valendo por fora.
// velocidade para parar em g m atrás de quem anda a vl: freada constante (v² = k·g) de longe e, no último ~1,2 m, a
// freada vai sumindo aos poucos (v² = k·g²/(g + 1,2)) — o carro encosta sem o tranco do fim
const KST = 4.2;   // v² = k·g: freada de ~2,1 m/s² até quem está parado (a confortável de um motorista comum, 1,5–2,5)
function stopV(g, k, vl) { return g <= 0 ? 0 : Math.sqrt(vl * vl * 0.9 + (k * g * g) / (g + 1.2)); }
// O QUE O MOTORISTA VÊ do carro da frente (lead): cada um tem seu tempo de reação (dr.rt, 0,3–1,2 s — a velocidade
// do da frente chega a ele atrasada: quem demora, freia tarde e mais forte) e sua antecipação (dr.an, 0–1: quem é
// atento já tira o pé ao ver a luz de freio do da frente ou o carro logo adiante dele — no máximo um à frente — frear)
function leadSeen(a, lead, vl, dt) {
  let r = a.dr; if (!r) r = a.dr = { rt: 0.3 + rnd() * 0.9, an: rnd() < 0.15 ? 0 : 0.3 + 0.7 * rnd(), pv: vl, ld: null };
  if (r.ld !== lead) { r.ld = lead; r.pv = vl; }
  r.pv += (vl - r.pv) * Math.min(1, dt / r.rt);
  let p = Math.max(vl - 1.5, Math.min(vl + 3, r.pv));
  if (r.an > 0) {
    const bk = lead.bk; if (bk && bk.ac < -0.8) p = Math.min(p, vl + bk.ac * r.an * 0.9);   // luz de freio acesa: prevê a queda
    const l2 = lead.gl; if (l2 && l2.alive && l2.v < vl - 1) p = Math.min(p, vl - (vl - l2.v) * 0.6 * r.an);   // o de lá na frente já está parando
  }
  return Math.max(0, p);
}
// TROCA DE FAIXA — modelo de jerk mínimo. O deslocamento lateral é um polinômio de grau 5 na distância andada, que
// sai do estado em que o carro está (posição, inclinação a.ol e curvatura a.oc do caminho em relação à faixa) e
// chega ao meio da faixa nova com inclinação e curvatura 0: volante e rumo mudam sem salto em nenhum instante (o
// controle antigo, de inclinação limitada, virava a curvatura de +máx para −máx de uma vez — o tranco no meio da
// manobra). O comprimento vem do conforto: o pico de aceleração lateral da quíntica é 5,77·Δ·v²/D², então
// D ≥ v·√(5,77·Δ/a) — com a = 1 m/s² (carro), 0,7 (ônibus, caminhão) e 2 (moto), uns 4,5 s para trocar 3,5 m, como
// um motorista faz; devagar, o limite é o esterço: a inclinação de pico 1,875·Δ/D não passa de 0,55 (moto 0,88).
// Mudou o alvo no meio (outra faixa, ultrapassagem, corredor) ou a velocidade cresceu: replaneja do estado atual,
// sem quebra — mas nunca mais longo do que a inclinação que já leva permite sem passar do meio da faixa.
const lcTau = (a, ad) => Math.sqrt(5.77 * ad / (a.T.moto ? 2 : a.heavy ? 0.7 : 1)) || 1;   // s de manobra no conforto
const lcMin = (a, ad) => 1.875 * ad / (a.T.moto ? 0.88 : 0.55);                                 // m: o esterço de pico
function lcLen(a, d, v, cap) {
  const ad = Math.abs(d);
  return Math.max(lcMin(a, ad), Math.min(cap, v * lcTau(a, ad)), 0.5);
}
// velocidade de projeto (a.lpV): aquela para a qual o comprimento D dá a aceleração lateral de conforto. Se a
// velocidade real se afasta dela, o que falta é reescalado (aceleração lateral ∝ v²/D²: D ∝ v a mantém)
function lcPlan(a, to, D, x0, vp) {
  const q = a.lq || (a.lq = new Float64Array(6)), d = to - a.off, v0 = a.ol, a0 = a.oc || 0, D2 = D * D;
  q[0] = a.off; q[1] = v0; q[2] = a0 / 2;
  q[3] = (20 * d - 12 * v0 * D - 3 * a0 * D2) / (2 * D2 * D);
  q[4] = (-30 * d + 16 * v0 * D + 3 * a0 * D2) / (2 * D2 * D2);
  q[5] = (12 * d - 6 * v0 * D - a0 * D2) / (2 * D2 * D2 * D);
  a.lpD = D; a.lpX = x0; a.lpT = to; a.lpV = vp;
}
// avança a troca até `x` m andados desde o começo dela; devolve false quando acabou
function lcAt(a, x) {
  const q = a.lq;
  if (x >= a.lpD) { a.off = a.lpT; a.ol = 0; a.oc = 0; a.lpD = 0; return false; }
  a.off = q[0] + x * (q[1] + x * (q[2] + x * (q[3] + x * (q[4] + x * q[5]))));
  a.ol = q[1] + x * (2 * q[2] + x * (3 * q[3] + x * (4 * q[4] + x * 5 * q[5])));
  a.oc = 2 * q[2] + x * (6 * q[3] + x * (12 * q[4] + x * 20 * q[5]));
  return true;
}
// fração da troca (0..1 da distância D) em que a quíntica chega à fração `f` do deslocamento (smootherstep inversa)
function lcFrac(f) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2, y = m * m * m * (m * (m * 6 - 15) + 10); if (y < f) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
function footStep(a, vt, dt) {
  let B = a.bk; if (!B) B = a.bk = { ac: 0, f: 1, m: 0, on: false, w: 0, pv: vt, dv: 0 };
  const amax = a.T.acc * TP.accel, v = a.v;
  // o alvo já vem caindo (aproximando-se de quem está parado): acompanha a queda dele, sem ficar para trás
  if (dt > 0) B.dv += (Math.max(-6, Math.min(0, (vt - B.pv) / dt)) - B.dv) * Math.min(1, dt * 8); B.pv = vt;
  let want = Math.max(-9, Math.min(amax, (vt - v) / (B.m ? 0.22 : 0.45 * B.f) + (v > vt - 0.5 ? B.dv : 0)));
  if (want < -0.5 && !B.on) {                                                      // começa uma freada: sorteia o jeito dela
    B.on = true; B.d = 0; B.f = 0.75 + rnd() * 0.6; B.m = v > 3 && rnd() < 0.05 ? 1 : 0; B.w = B.m ? 0.2 + rnd() * 0.35 : 0;
  } else if (want > 0.3 && !B.d) B.on = false;
  if (B.w > 0) { B.w -= dt; if (want > -6) want = Math.max(want, 0); }             // distraído: ainda não tirou o pé (a não ser em emergência)
  if (B.m && B.on && v < 4 && (B.d || vt < v + 0.5)) {                                       // brusco: não alivia — freada constante até o ponto, para de uma vez (balança)
    if (!B.d) { const k = KST / TP.gap, v2 = vt * vt, g = (v2 + Math.sqrt(v2 * v2 + 4.8 * k * v2)) / (2 * k); B.d = Math.min(3.5, (v * v) / (2 * Math.max(g, 0.3))); }   // g: a distância que o alvo (stopV) supõe
    want = Math.min(want, -B.d);
  } else {
    B.d = 0;
    if (want < 0 && v < 2.5 && vt < v - 0.05) want = Math.max(want, -(0.4 + 1.5 * v) * B.f);   // parando: alivia o freio no fim
  }
  const J = want < B.ac ? (B.m || want < -5 ? 20 : 7 / B.f) : 5;                    // tranco: firme no freio brusco/emergência
  B.ac += Math.max(-J * dt, Math.min(J * dt, want - B.ac));
  let nv = v + B.ac * dt;
  if (nv <= 0 || (vt < 0.1 && nv < 0.1 && B.ac > -0.8)) { nv = 0; if (B.ac < 0) B.ac = 0; B.d = 0; B.on = false; }
  return nv;
}
let SID = 0;   // id de cada veículo e composição, para o som (life/sound.js) seguir a mesma fonte de um quadro a outro
const VIDX = Object.fromEntries(VTYPES.map((t, i) => [t.id, i]));
const SND_V = 12, SND_T = 3, SND_R = 900;   // som: quantos veículos e trens mais perto da câmera, e até onde
// velocidade máxima do próprio veículo (m/s), o teto do modo dirigir com "acelerar acima do limite": ~190 km/h no
// carro, ~220 na moto, ~110 no ônibus e no caminhão
// MODO LIVRE (estilo GTA): ruas perto de (x, z) — as que podem estar debaixo do carro nos próximos segundos
function nearEdges(edges, x, z, r, out) {
  out.length = 0;
  for (const e of edges) if (!e.dead && Math.hypot(e.x[0] - x, e.z[0] - z) < e.len + r) out.push(e);
  return out;
}
// cota da pista debaixo de (x, z) mais perto da cota atual y0 (viaduto ou rua de baixo); null fora da pista
// SUPERFÍCIE DO ASFALTO em (x, z): cada via é a sua seção (eixo + caimento até cada borda, surfY em net.js), e no
// cruzamento as seções das vias que chegam se sobrepõem até o centro do nó — o que se vê é a DE CIMA (a secundária
// fica no plano da principal até o caimento máximo, roads.js). Medido contra a malha desenhada (Finglas, Dublin):
// ±2 cm em 98 % das rodas, contra até 0,5 m da reta entre as cotas de entrada e saída da curva.
// secY: cota da seção do trecho k de e em (x, z), ou NaN fora dela (pad = folga além da borda do asfalto)
function secY(e, k, x, z, pad) {
  const x0 = e.x[k], z0 = e.z[k], sx = e.x[k + 1] - x0, sz = e.z[k + 1] - z0, L2 = sx * sx + sz * sz || 1e-9, tr = ((x - x0) * sx + (z - z0) * sz) / L2;
  if ((tr < -0.01 && k > 0) || (tr > 1.01 && k < e.n - 2)) return NaN;            // o pé cai em outro trecho da mesma via
  const t = tr < 0 ? 0 : tr > 1 ? 1 : tr, u = 1 - t, qx = x0 + sx * t, qz = z0 + sz * t, sl = Math.sqrt(L2);
  const o = ((z - qz) * sx - (x - qx) * sz) / sl, ao = Math.abs(o);
  if (Math.hypot(x - qx, z - qz) - ao > 0.3) return NaN;                           // além da ponta da via
  const hb = (e.w / 2) * ((e.pv[k] * u + e.pv[k + 1] * t) || 1) || 1;
  if (ao > hb + pad) return NaN;
  const dd = o >= 0 ? e.dp[k] * u + e.dp[k + 1] * t : e.dm[k] * u + e.dm[k + 1] * t;
  return e.y[k] * u + e.y[k + 1] * t + (dd || 0) * Math.min(1, ao / hb);
}
// topo do asfalto entre os pedaços `cov` ([via, k0, k1, ...]) com cota a até tol m de yh; null se nenhum cobre
function topY(cov, x, z, yh, tol, pad) {
  let best = null;
  for (let i = 0; i < cov.length; i += 3) {
    const e = cov[i], k1 = cov[i + 2];
    for (let k = cov[i + 1]; k < k1; k++) { const y = secY(e, k, x, z, pad); if (y === y && Math.abs(y - yh) <= tol && (best === null || y > best)) best = y; }
  }
  return best;
}
// pedaços das vias de um nó até R m dele (as seções que formam o piso do cruzamento)
function nodeCov(n, R) {
  const out = [];
  for (const en of n.e) {
    const g = en.edge; if (!g) continue;
    if (en.end === 0) { let k = 0; while (k < g.n - 2 && g.cum[k + 1] < R) k++; out.push(g, 0, k + 1); }
    else { let k = g.n - 2; while (k > 0 && g.len - g.cum[k] < R) k--; out.push(g, k, g.n - 1); }
  }
  return out;
}
// modo livre: o nível da pista mais perto de y0 (viaduto e rua de baixo são níveis diferentes) e, nele, o topo
const RCOV = [];
function roadY(cand, x, z, y0) {
  let near = null, bd = 2.5;
  RCOV.length = 0;
  for (const e of cand) {
    RCOV.push(e, 0, e.n - 1);
    for (let k = 0; k < e.n - 1; k++) { const y = secY(e, k, x, z, 0.5); if (y === y && Math.abs(y - y0) < bd) { bd = Math.abs(y - y0); near = y; } }
  }
  return near === null ? null : topY(RCOV, x, z, near, 0.5, 0.5);
}
// APOIO NAS RODAS: o veículo é rígido e fica sobre os pneus, não com o meio cravado na cota da pista. Na faixa, os
// eixos (a meio entre-eixos para a frente e para trás, na mesma distância do eixo da via) ficam na superfície
// (surfY): a altura do meio é a da reta entre eles e a arfagem é a inclinação dela — numa lombada ou baixada o meio
// não afunda as rodas. A rolagem vem do caimento da seção (surfK), convertida para o lado +x do modelo (esquerda).
const AXL = { k: 0 }, REST = { y: 0, g: 0 }, NODE_R = 20;
function laneRest(e, dir, s, o, h) {
  const len = e.len, sF = Math.min(len, s + h), sR = Math.max(0, s - h);
  let p = sample(e, dir > 0 ? sF : len - sF, AXL); const yF = surfY(e, p, o);
  p = sample(e, dir > 0 ? sR : len - sR, AXL); const yR = surfY(e, p, o);
  const L = sF - sR;
  if (L < 0.3) return false;
  REST.g = (yF - yR) / L; REST.y = yR + REST.g * (s - sR);
  return true;
}
// MODO LIVRE: obstáculos de cada bloco numa grade de 8 m (coordenadas do bloco). walls: [x0, z0, x1, z1, pé, topo] por
// lado de prédio; poles: tudo o que é redondo e fino, [x, y, z, raio, altura] (postes de luz, de semáforo e de placa,
// troncos de árvore) — montado por obsPoles com o que cada camada manda
const OC = 8, OK = 4096, POLE_S = 5;
function obsPoles(lights, trees, trunks, shrubs, garden) {
  const out = [];
  if (lights) for (let i = 0; i < lights.length; i += 9) out.push(lights[i], lights[i + 1], lights[i + 2], 0.18, lights[i + 6]);   // layers/lighting.js: x, y, z, ax, az, tipo, altura, ...
  if (trees) for (let i = 0; i < trees.length; i += 5) out.push(trees[i], trees[i + 1], trees[i + 2], 0.3 * Math.min(1.4, trees[i + 3]), 4);   // engine/world.js: x, y, z, escala, espécie
  if (trunks) for (let i = 0; i < trunks.length; i += 5) out.push(trunks[i], trunks[i + 1], trunks[i + 2], 0.3 * trunks[i + 4], trunks[i + 3]);   // tronco de copa: x, y, z, altura, raio (×0,25..0,4)
  if (shrubs) for (let i = 0; i < shrubs.length; i += 5) out.push(shrubs[i], shrubs[i + 1], shrubs[i + 2], 0.45 * Math.min(1.5, shrubs[i + 3]), 1.2);   // moitas: x, y, z, escala, espécie
  if (garden) for (let i = 0; i < garden.length; i += 6) if (garden[i + 3] !== 1) out.push(garden[i], garden[i + 1], garden[i + 2], garden[i + 3] === 2 ? 0.55 : 0.45, 1.1);   // jardim (sidewalk.js GARDEN): arbusto, cerca viva, floreira; a touceira de flores é baixa e passa
  return out.length ? new Float32Array(out) : null;
}
// carros estacionados (parked.js parkedBoxes: x, z, y, rumo, meio comprimento, meia largura) viram quatro paredes
// baixas cada, junto com as dos prédios e dos muros
function obsWalls(walls, boxes) {
  if (!boxes) return walls;
  const n0 = walls ? walls.length : 0, w = new Float32Array(n0 + (boxes.length / 6) * 24);
  if (walls) w.set(walls);
  let j = n0;
  for (let i = 0; i < boxes.length; i += 6) {
    const x = boxes[i], z = boxes[i + 1], y = boxes[i + 2], fx = Math.sin(boxes[i + 3]), fz = Math.cos(boxes[i + 3]), hl = boxes[i + 4], hw = boxes[i + 5];
    const cx = [hl, hl, -hl, -hl], cw = [hw, -hw, -hw, hw];
    for (let k = 0; k < 4; k++) {
      const k1 = (k + 1) & 3;
      w[j++] = x + fx * cx[k] + fz * cw[k]; w[j++] = z + fz * cx[k] - fx * cw[k];
      w[j++] = x + fx * cx[k1] + fz * cw[k1]; w[j++] = z + fz * cx[k1] - fx * cw[k1];
      w[j++] = y - 0.3; w[j++] = y + 1.5;
    }
  }
  return w;
}
function obsIndex(walls, poles) {
  const cells = new Map(), put = (ix, iz, v) => { const k = ix * OK + iz; let l = cells.get(k); if (!l) cells.set(k, (l = [])); l.push(v); };
  if (walls) for (let i = 0; i < walls.length; i += 6) {
    const x0 = walls[i], z0 = walls[i + 1], x1 = walls[i + 2], z1 = walls[i + 3];
    for (let ix = Math.floor(Math.min(x0, x1) / OC); ix <= Math.floor(Math.max(x0, x1) / OC); ix++)
      for (let iz = Math.floor(Math.min(z0, z1) / OC); iz <= Math.floor(Math.max(z0, z1) / OC); iz++) put(ix, iz, i);
  }
  if (poles) for (let i = 0; i < poles.length; i += POLE_S) put(Math.floor(poles[i] / OC), Math.floor(poles[i + 2] / OC), -1 - i);   // negativo: poste
  return cells;
}
// o retângulo do carro (centro x, z; frente fx, fz; meio comprimento hl, meia largura hw; da cota y a y + 1,6) bate
// em parede ou poste? Sim: true e out.nx/out.nz = normal (do obstáculo para o carro)
function obsHit(obs, x, z, y, fx, fz, hl, hw, out) {
  const r = Math.hypot(hl, hw) + 0.3, yt = y + 1.6;
  for (const o of obs.values()) {
    const lx = x - o.x0, lz = z - o.z0;
    for (let ix = Math.floor((lx - r) / OC); ix <= Math.floor((lx + r) / OC); ix++) for (let iz = Math.floor((lz - r) / OC); iz <= Math.floor((lz + r) / OC); iz++) {
      const l = o.cells.get(ix * OK + iz); if (!l) continue;
      for (const v of l) {
        if (v < 0) {                                                                    // poste: círculo contra o retângulo
          const P = o.poles, i = -1 - v, py = P[i + 1];
          if (y > py + P[i + 4] || yt < py) continue;
          const dx = P[i] - lx, dz = P[i + 2] - lz, u = dx * fx + dz * fz, w = dx * fz - dz * fx;
          const cu = Math.max(-hl, Math.min(hl, u)), cw = Math.max(-hw, Math.min(hw, w)), du = u - cu, dw = w - cw;
          if (du * du + dw * dw > P[i + 3] * P[i + 3]) continue;
          const nx = -dx, nz = -dz, nl = Math.hypot(nx, nz) || 1; out.nx = nx / nl; out.nz = nz / nl; return true;
        }
        const W = o.walls; if (y > W[v + 5] || yt < W[v + 4]) continue;                 // passa por baixo (prédio suspenso) ou por cima
        // segmento no referencial do carro (u: para a frente, w: para o lado) recortado pela caixa [-hl, hl] × [-hw, hw]
        const ax = W[v] - lx, az = W[v + 1] - lz, bx = W[v + 2] - lx, bz = W[v + 3] - lz;
        const u0 = ax * fx + az * fz, w0 = ax * fz - az * fx, du = (bx * fx + bz * fz) - u0, dw = (bx * fz - bz * fx) - w0;
        let t0 = 0, t1 = 1, ok = true;
        for (const [p, q] of [[-du, u0 + hl], [du, hl - u0], [-dw, w0 + hw], [dw, hw - w0]]) {
          if (Math.abs(p) < 1e-9) { if (q < 0) { ok = false; break; } continue; }
          const t = q / p; if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { ok = false; break; } if (t < t1) t1 = t; }
        }
        if (!ok) continue;
        const sx = bx - ax, sz = bz - az, sl = Math.hypot(sx, sz) || 1;
        let nx = -sz / sl, nz = sx / sl; if (nx * -ax + nz * -az < 0) { nx = -nx; nz = -nz; }   // virada para o lado do carro
        out.nx = nx; out.nz = nz; return true;
      }
    }
  }
  return false;
}
const OHIT = { nx: 0, nz: 0 }, OHIT2 = { nx: 0, nz: 0 };
// MODO LIVRE, ajuste fino na via: trecho e ponto (u, m desde a ponta A) do eixo mais perto de (x, z) na cota y,
// dentro da pista; false se o carro não está sobre rua nenhuma
function onRoad(cand, x, z, y, out) {
  let bd = Infinity;
  for (const e of cand) for (let k = 0; k < e.n - 1; k++) {
    const sx = e.x[k + 1] - e.x[k], sz = e.z[k + 1] - e.z[k], t = Math.min(1, Math.max(0, ((x - e.x[k]) * sx + (z - e.z[k]) * sz) / (sx * sx + sz * sz || 1e-9)));
    const d = Math.hypot(e.x[k] + sx * t - x, e.z[k] + sz * t - z);
    if (d >= bd || d > e.w / 2 + 0.5 || Math.abs(e.y[k] + (e.y[k + 1] - e.y[k]) * t - y) > 2.5) continue;
    bd = d; out.e = e; out.u = e.cum[k] + (e.cum[k + 1] - e.cum[k]) * t;
  }
  return bd < Infinity;
}
const ROAD = { e: null, u: 0 }, FAG = { k: 0 };
const vTop = (a) => (a.T.moto ? 61 : a.T.id === 'bus' || a.T.id === 'truck' || a.T.id === 'semi' ? 30 : 53 * a.T.vf);
const SHORT = 60, RH = { x: 0, z: 1 };   // m: trecho mais curto que isso é miolo de cruzamento/canteiro (ver RETORNO PROIBIDO em pick)
const pickW = (items, wOf) => { let t = 0; for (const it of items) t += wOf(it); let r = rnd() * t; for (const it of items) { r -= wOf(it); if (r <= 0) return it; } return items[items.length - 1]; };

// ------------------------------------------------------------------------------------------------ veículos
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

// reserva da área do cruzamento: vale enquanto o veículo não tiver saído inteiro dela
const boxLive = (b, now) => b.a.alive && now - b.t < 40 && (b.a.edge === b.from.edge || (b.a.edge === b.to.edge && b.a.s - b.a.L / 2 < b.to.sd + 1));

// VIAGEM (origem → destino escolhidos no mapa). O caminho vem pronto de um roteador (page: life/trip.js), como uma
// linha no chão [x, z, ...]. O veículo da viagem não sorteia saída nos cruzamentos: pega a que acompanha a linha.
const mkTrip = (pts) => {
  const n = pts.length >> 1, cum = new Float32Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
  return { pts, cum, n, tot: cum[n - 1], i: 0, s: 0, off: 0, done: false, doneT: 0, replan: false };
};
// ponto da linha mais perto de (x, z), do segmento i0 até `win` m de linha adiante → TQ { d, s (m desde o começo), tx, tz, i }
const TQ = { d: 0, s: 0, tx: 0, tz: 1, i: 0 };
function tripNear(t, x, z, i0, win) {
  const p = t.pts, lim = t.cum[i0] + win; let bd = Infinity;
  for (let i = i0; i < t.n - 1 && t.cum[i] <= lim; i++) {
    const ax = p[i * 2], az = p[i * 2 + 1], sx = p[i * 2 + 2] - ax, sz = p[i * 2 + 3] - az, l2 = sx * sx + sz * sz;
    if (l2 < 1e-6) continue;
    const u = Math.min(1, Math.max(0, ((x - ax) * sx + (z - az) * sz) / l2)), d = Math.hypot(ax + sx * u - x, az + sz * u - z);
    if (d < bd) { bd = d; const l = Math.sqrt(l2); TQ.i = i; TQ.s = t.cum[i] + l * u; TQ.tx = sx / l; TQ.tz = sz / l; }
  }
  TQ.d = bd; return TQ;
}

class Vehicles {
  constructor(L) {
    this.L = L; this.list = []; this.busy = new Set(); this.fill = 2; this.uturnBlocked = 0; this.laneChanges = 0; this.corIn = 0; this.busStops = 0; this.kept = 0; this.spawnT = 0; this.pool = []; this.poolW = 0; this.target = 0; this.grid = new Map(); this.draw = []; this.nDraw = 0; this.nNear = 0;
    this.types = VTYPES.map((t) => ({ ...t, list: [] }));
    this.T = Object.fromEntries(this.types.map((t) => [t.id, t]));
    for (const t of this.types) if (t.part) t.list = this.T[t.part].list;   // a carreta é desenhada para cada cavalo
  }
  dispose() { for (const a of this.list) { this.unq(a); this.release(a); a.alive = false; } this.list.length = 0; }
  unq(a) { const q = a.edge.q[a.di], i = q.indexOf(a); if (i < 0) return; q.splice(i, 1); for (let j = i; j < q.length; j++) q[j].qi = j; } // a fila continua com os índices certos
  release(a) { const n = a.hold; if (!n) return; a.hold = null; const i = n.box.findIndex((b) => b.a === a); if (i >= 0) n.box.splice(i, 1); }

  onRelink() {
    for (let i = this.list.length - 1; i >= 0; i--) { const a = this.list[i]; a.hold = null; a.route.length = 0; a.prev.length = 0; a.rEnd = false; a.cv = null;
      if (!a.edge.dead) continue;
      if (a !== this.sel) this.remove(a, true); else if (a.fr) a.fr.ct = 0; else if (!this.reseat(a)) { a.lost = true; a.v = 0; }
    }
    this.busy = new Set(this.list.map((a) => a.edge));
    this.spawnT = 0;
    if (this.list.length < 10) this.fill = 2;
  }
  // VEÍCULO ESCOLHIDO NÃO SOME COM A REDE. O trecho em que ele andava saiu (bloco refeito por um parâmetro ou uma
  // camada): ele passa para o trecho novo que ficou no mesmo lugar, no sentido em que ia. Sem trecho ali (o bloco
  // ainda não voltou), fica parado onde está (a.lost) e tenta de novo a cada rede refeita.
  reseat(a) {
    const hit = this.nearest(a.x, a.z, a.y, Math.sin(a.yaw), Math.cos(a.yaw), a.T.id === 'bus', 2);
    if (!hit) return false;
    const e = hit.e, bdir = hit.dir, bu = hit.u, di = bdir > 0 ? 0 : 1;
    a.edge = e; a.dir = bdir; a.di = di; a.k = 0; a.s = Math.min(e.len - 0.1, Math.max(0.01, bdir > 0 ? bu : e.len - bu));
    a.lane = Math.min(a.lane, e.nd - 1); a.laneOld = -1; a.ol = 0; a.cor = a.cor && e.nd >= 2; if (a.cor) a.cl = Math.min(a.cl, e.nd - 2);
    e.q[di].push(a); a.qi = e.q[di].length - 1; a.lost = false;
    return true;
  }
  /** trecho vivo mais perto de (x, z) em que dá para andar no rumo (hx, hz): { e, dir, u (m desde a ponta A) } ou null.
   *  Vale até `extra` m além da beira da pista; `y` (cota) separa viaduto de rua embaixo — null: tanto faz. */
  nearest(x, z, y, hx, hz, bus, extra) {
    let best = null, bd = Infinity, bu = 0, bdir = 1;
    for (const e of this.L.net.edges) {
      if (e.dead || e.cls > BUSWAY || (e.cls === BUSWAY && !bus)) continue;
      for (let k = 0; k < e.n - 1; k++) {
        const sx = e.x[k + 1] - e.x[k], sz = e.z[k + 1] - e.z[k], t = Math.min(1, Math.max(0, ((x - e.x[k]) * sx + (z - e.z[k]) * sz) / (sx * sx + sz * sz || 1e-9)));
        const d = Math.hypot(e.x[k] + sx * t - x, e.z[k] + sz * t - z);
        if (d >= bd || d > e.w / 2 + extra || (y != null && Math.abs(e.y[k] + (e.y[k + 1] - e.y[k]) * t - y) > 3)) continue;
        const dir = sx * hx + sz * hz >= 0 ? 1 : -1;
        if (e.ow && e.ow !== dir) continue;
        best = e; bd = d; bdir = dir; bu = e.cum[k] + (e.cum[k + 1] - e.cum[k]) * t;
      }
    }
    return best ? { e: best, dir: bdir, u: bu } : null;
  }
  // ------------------------------------------------------------------------------- MODO LIVRE (estilo GTA)
  // O dirigido deixa a rede: não está em fila nenhuma (os outros o veem pela grade de posições, como obstáculo) e
  // anda como um carro de verdade — modelo de bicicleta: volante (A/D) que esterça menos quanto mais depressa,
  // acelerador e freio (W/S; parado, S é ré), freio de mão (Espaço). Cota: a da pista debaixo dele (viaduto incluído)
  // ou a do terreno que a página manda (d.gy); sem chão debaixo, cai. Bateu em outro veículo: volta e quica.
  freeOn(a) {
    this.unq(a); this.release(a);
    a.route.length = 0; a.rEnd = false; a.cv = null; a.ov = false; a.cor = false; a.laneOld = -1; a.tp = null;
    const d = a.drv, v = d && d.rev ? -(d.rv || 0) : a.v;
    if (d) { d.rev = false; d.rv = 0; d.turn = 0; d.lane = -1; d.ovt = false; d.n = 0; d.opts = null; d.gb = 0; d.gba = 0; }
    a.prev.length = 0; a.fr = { v, st: 0, vy: 0, rt: 0.4, ct: 0, cand: [] };
  }
  freeStep(a, d, dt, GR) {
    const f = a.fr, T = a.T, thr = d ? d.thr : 0, steer = d ? d.steer || 0 : 0, hb = d ? d.hb : 0, top = vTop(a);
    // ---- velocidade (m/s, negativa = ré)
    let v = f.v;
    if (thr > 0) v += v < -0.3 ? 10 * dt : T.acc * 1.6 * TP.accel * Math.max(0.15, 1 - v / top) * dt;
    else if (thr < 0) v += v > 0.3 ? -10 * dt : -3 * dt;
    else v -= Math.sign(v) * Math.min(Math.abs(v), (1.2 + 0.004 * v * v) * dt);
    if (hb) v -= Math.sign(v) * Math.min(Math.abs(v), 7 * dt);
    v = Math.max(-8, Math.min(top, v));
    // ---- volante: a tecla enche um "quanto esterçar" (f.si, 0..1 por lado) em ~0,5 s / sensibilidade; o ângulo segue a
    // curva f.si^curva (curva > 1: toque curto corrige pouco, segurar chega ao máximo); ao soltar volta ao centro mais
    // rápido do que foi. A SENSIBILIDADE CAI COM A VELOCIDADE, como num carro de verdade: o ângulo máximo é o que a
    // aderência aguenta — aceleração lateral v²·tan(δ)/entre-eixos <= AL (~0,8 g; freio de mão: derrapa, o dobro) —,
    // então o raio mínimo cresce com v² (54 km/h ≈ 30 m, 100 km/h ≈ 100 m); e a tecla enche o volante mais devagar
    // em alta (a 100 km/h, ~3× mais devagar que parado), para corrigir de leve sem guinada.
    // Quanto disso vale é o controle "perda com a velocidade" (sl): 0 = volante igual em qualquer velocidade, 1 = o descrito acima.
    const k = TP.driveSteer || 1.15, cu = TP.driveCurve || 0.9, sl = TP.driveSpeedLoss ?? 0.55, va = Math.abs(v), wb = Math.max(1.2, a.L * 0.6), AL = (T.moto ? 9 : 8) * (hb ? 2 : 1);
    const smax = Math.min(1, k * (T.moto ? 0.7 : 0.6), Math.atan(k * AL * wb / Math.max(1, sl * va * va)));
    const fill = 2 * k * dt / (1 + sl * va / 14), back = 5 * dt;
    if (steer && (f.si || 0) * steer >= 0) f.si = Math.max(-1, Math.min(1, (f.si || 0) + steer * fill));
    else f.si = Math.sign(f.si || 0) * Math.max(0, Math.abs(f.si || 0) - back);     // soltou ou trocou de lado: volta ao centro antes
    const want = Math.sign(f.si) * Math.pow(Math.abs(f.si), cu) * smax, rate = 6 * k;
    // ajuste fino na via (opção): andando para a frente sobre uma rua, quase no rumo dela, o volante só mantém a
    // DIREÇÃO — corrige o erro de rumo para seguir paralelo à rua (inclusive nas curvas), onde quer que o carro
    // esteja na largura dela: não puxa de volta para a faixa nem para o trilho. Some na proporção em que você
    // esterça, e longe do rumo da rua (> 35°) não age — dá para trocar de faixa, ir para a contramão ou sair dela.
    let aim = want;
    if (TP.driveAssist && v > 1.5 && f.cand.length && onRoad(f.cand, a.x, a.z, a.y, ROAD)) {
      const e = ROAD.e, p = sample(e, ROAD.u, FAG), fx0 = Math.sin(a.yaw), fz0 = Math.cos(a.yaw), dir = p.tx * fx0 + p.tz * fz0 >= 0 ? 1 : -1;
      const tx = p.tx * dir, tz = p.tz * dir;
      let dyaw = Math.atan2(tx, tz) - a.yaw; dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
      if (Math.abs(dyaw) < 0.6) {
        const ak = TP.driveAssistK ?? 0.7;   // intensidade (painel): ganho da correção e o teto dela
        const fix = -dyaw * Math.min(1, ak), lim = smax * Math.min(0.9, 0.6 * ak), ast = Math.max(-lim, Math.min(lim, fix));   // st > 0 vira à direita
        aim = want + ast * (1 - Math.min(1, Math.abs(f.si || 0) * 1.5)) * (1 - Math.abs(dyaw) / 0.6);
      }
    }
    f.st += Math.max(-rate * dt, Math.min(rate * dt, aim - f.st));
    const ox = a.x, oz = a.z, oy = a.yaw;
    a.yaw -= (v * Math.tan(f.st) / wb) * dt;                                         // rumo cresce de +z para +x, que é a ESQUERDA de quem olha para +z: direita (st > 0) diminui o rumo
    // seta (Q/E): desarma sozinha como num carro de verdade — só depois de o carro ter virado de fato para o lado dela
    // (> ~25° de rumo, o que uma troca de faixa não chega a fazer) e o volante voltar ao centro
    if (d && d.gb) {
      d.gba = Math.max(0, (d.gba || 0) + (oy - a.yaw) * d.gb);
      if (d.gba > 0.44 && f.st * d.gb < 0.03 && (f.si || 0) * d.gb <= 0) { d.gb = 0; d.gba = 0; }
    }
    a.x += Math.sin(a.yaw) * v * dt; a.z += Math.cos(a.yaw) * v * dt;
    // ---- batida: outro veículo (de qualquer trecho, pela grade) ocupando o lugar novo
    const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw), gx = Math.floor(a.x / 16), gz = Math.floor(a.z / 16);
    let hit = false;
    for (let ix = gx - 1; ix <= gx + 1 && !hit; ix++) for (let iz = gz - 1; iz <= gz + 1 && !hit; iz++) {
      const cell = GR.get(ix * 8192 + iz); if (!cell) continue;
      for (const b of cell) {
        if (b === a || !b.alive || Math.abs(b.y - a.y) > 2.5) continue;
        const dx = b.x - a.x, dz = b.z - a.z, bx = Math.sin(b.yaw), bz = Math.cos(b.yaw), ac = Math.abs(fx * bx + fz * bz), as = Math.sqrt(Math.max(0, 1 - ac * ac));
        if (Math.abs(dx * fx + dz * fz) < a.L / 2 + ac * b.L / 2 + as * b.T.W / 2 && Math.abs(dx * fz - dz * fx) < T.W / 2 + as * b.L / 2 + ac * b.T.W / 2) { hit = true; break; }
      }
    }
    if (hit) { a.x = ox; a.z = oz; a.yaw = oy; v *= -0.25; f.st *= 0.5; }
    // ---- prédio ou poste: de frente para, quica pouco; de raspão, escorrega junto da parede perdendo velocidade
    else if (this.L.obs.size && obsHit(this.L.obs, a.x, a.z, a.y, fx, fz, a.L / 2, T.W / 2, OHIT) && !obsHit(this.L.obs, ox, oz, a.y, Math.sin(oy), Math.cos(oy), a.L / 2, T.W / 2, OHIT2)) {   // já preso antes (entrou no modo livre encostado): deixa sair
      const c = -(fx * OHIT.nx + fz * OHIT.nz) * Math.sign(v || 1);                       // 1: de frente para a parede
      a.x = ox; a.z = oz; a.yaw = oy;
      if (c > 0.6) { v *= -0.2; f.st *= 0.5; }
      else {
        v *= Math.max(0.3, 1 - c * 1.2);
        const tx = OHIT.nz, tz = -OHIT.nx, sg = Math.sign(tx * Math.sin(oy) + tz * Math.cos(oy)) || 1;   // tangente da parede no sentido do carro
        let dy = Math.atan2(tx * sg, tz * sg) - oy; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        if (v < 0) dy = Math.atan2(Math.sin(dy + Math.PI), Math.cos(dy + Math.PI));
        a.yaw = oy + dy * 0.35;
        a.x = ox + OHIT.nx * 0.03; a.z = oz + OHIT.nz * 0.03;                                // descola um pouco
        if (obsHit(this.L.obs, a.x, a.z, a.y, Math.sin(a.yaw), Math.cos(a.yaw), a.L / 2, T.W / 2, OHIT)) { a.x = ox; a.z = oz; a.yaw = oy; v *= -0.2; }
      }
    }
    f.v = v; a.v = v;
    a.rx = a.x - Math.sin(a.yaw) * T.ra; a.rz = a.z - Math.cos(a.yaw) * T.ra;
    // ---- cota: pista debaixo (as candidatas mudam a cada segundo), senão o terreno; sem chão, cai
    if ((f.ct -= dt) <= 0) { f.ct = 1; nearEdges(this.L.net.edges, a.x, a.z, 120, f.cand); }
    // apoio nas 4 rodas (APOIO NAS RODAS): na pista, a altura e a arfagem saem dos eixos e a rolagem das rodas de cada lado
    const sh = Math.sin(a.yaw), ch = Math.cos(a.yaw), h2 = (T.wb || a.L * 0.6) / 2, w2 = T.W * 0.4;
    const yF = roadY(f.cand, a.x + sh * h2, a.z + ch * h2, a.y), yB = roadY(f.cand, a.x - sh * h2, a.z - ch * h2, a.y);
    const yL = T.moto ? null : roadY(f.cand, a.x + ch * w2, a.z - sh * w2, a.y), yR = yL == null ? null : roadY(f.cand, a.x - ch * w2, a.z + sh * w2, a.y);
    const ry = yF != null && yB != null ? (yF + yB) / 2 : roadY(f.cand, a.x, a.z, a.y), gy = ry != null ? ry : d && d.gy != null ? d.gy : a.y, y0 = a.y;
    // SEM ATRASO: a cota vem das rodas, que já andam contínuas sobre a pista; perseguir a cota com atraso (como
    // antes, ~1/12 s) deixava o carro dirigido 10 cm abaixo do asfalto subindo a ladeira e acima dele descendo — os
    // do trilho não têm esse atraso. Só um degrau de verdade (meio-fio, > 0,3 m) é vencido aos poucos, ou em queda.
    const wheels = yF != null && yB != null;
    a.cr = yL != null && yR != null ? (yL - yR) / (2 * w2) : (a.cr || 0) * Math.max(0, 1 - dt * 10);
    if (gy < a.y - 0.3) { f.vy -= 9.8 * dt; a.y = Math.max(gy, a.y + f.vy * dt); if (a.y === gy) f.vy = 0; }
    else if (gy > a.y + 0.3) { f.vy = 0; a.y += (gy - a.y) * Math.min(1, dt * 12); }
    else { f.vy = 0; a.y = gy; }
    if (wheels && !f.vy) a.g = (yF - yB) / (2 * h2);
    else { const ds = Math.abs(v * dt); if (ds > 1e-3 && !f.vy) a.g += ((a.y - y0) / (v * dt) - a.g) * Math.min(1, dt * 4); }
    a.sc = 1; a.dying = false; a.wt = 0;
  }
  // volta para a rede: sobre uma rua (até 6 m do eixo), entra na faixa mais perto por uma curva desde onde está
  freeOff(a) {
    const f = a.fr; if (f.v < -0.5 || f.vy) return false;                              // de ré ou caindo: espera
    const hx = Math.sin(a.yaw), hz = Math.cos(a.yaw), hit = this.nearest(a.x, a.z, a.y, hx, hz, false, 6);
    if (!hit) return false;
    const e = hit.e, dir = hit.dir, di = dir > 0 ? 0 : 1, su = dir > 0 ? hit.u : e.len - hit.u, side = this.L.region.side, ag = { k: 0 }, v = Math.max(0, f.v);
    const p0 = sample(e, hit.u, ag), t0x = p0.tx * dir, t0z = p0.tz * dir, oc = ((a.z - p0.z) * t0x - (a.x - p0.x) * t0z) / (p0.sc || 1);
    let lane = 0, lb = Infinity; for (let l = 0; l < e.nd; l++) { const dl = Math.abs(laneOffset(e, l, false, 0, side) - oc); if (dl < lb) { lb = dl; lane = l; } }
    const s1 = Math.max(0.02, Math.min(e.len - 0.5, su + 4 + v * 1.2)), q3 = sample(e, dir > 0 ? s1 : e.len - s1, ag);
    const off = laneOffset(e, lane, false, 0, side), tx = q3.tx * dir, tz = q3.tz * dir;
    const x3 = q3.x - tz * off * q3.sc, z3 = q3.z + tx * off * q3.sc, ch = Math.hypot(x3 - a.x, z3 - a.z);
    const s0 = Math.max(0.01, Math.min(s1 - 0.01, s1 - Math.max(4, ch * 1.2))), k = Math.max(2, bezK(hx, hz, tx, tz, ch));
    a.fr = null; a.edge = e; a.dir = dir; a.di = di; a.s = s0; a.k = 0; a.lane = lane; a.laneOld = -1; a.off = this.laneOff(e, lane, -1, a); a.ol = 0; a.v = v;
    a.prev.length = 0; a.route.length = 0; a.rEnd = false; a.stopped = false; a.replan = false;
    a.cv = bezPrep({ x0: a.x, z0: a.z, x1: a.x + hx * k, z1: a.z + hz * k, x2: x3 - tx * k, z2: z3 - tz * k, x3, z3, y0: a.y, y3: surfY(e, q3, dir * off * q3.sc), ra: -s0, tot: s1 - s0, from: null, to: e, vc: Math.max(5, v) });
    if (a.drv) { a.drv.re = false; a.drv.lane = -1; }
    e.q[di].push(a); a.qi = e.q[di].length - 1; this.busy.add(e);
    return true;
  }
  // MODO DIRIGIR: o carro estacionado p (parked.js: x, y, z, yaw, type, col) vira veículo da simulação, parado. Ele
  // fica na faixa de fora da rua mais perto e SAI DA VAGA por uma curva (a.cv, como a do nó) que começa no lugar e no
  // rumo do carro parado e termina na faixa alguns metros adiante. null se não há rua perto.
  unpark(p) {
    const T = this.T[p.type] || this.T.sedan; if (!T) return null;
    const hx = Math.sin(p.yaw), hz = Math.cos(p.yaw);
    const hit = this.nearest(p.x, p.z, p.y, hx, hz, false, 60) || this.nearest(p.x, p.z, p.y, -hx, -hz, false, 60);
    if (!hit) return null;
    const e = hit.e, dir = hit.dir, di = dir > 0 ? 0 : 1, su = dir > 0 ? hit.u : e.len - hit.u, lane = e.nd - 1, ag = { k: 0 };
    const s1 = Math.max(0.02, Math.min(e.len - 0.5, su + 5 + T.L / 2)), q3 = sample(e, dir > 0 ? s1 : e.len - s1, ag);
    const off = laneOffset(e, lane, false, 0, this.L.region.side), tx = q3.tx * dir, tz = q3.tz * dir;
    const x3 = q3.x - tz * off * q3.sc, z3 = q3.z + tx * off * q3.sc, y3 = surfY(e, q3, dir * off * q3.sc), ch = Math.hypot(x3 - p.x, z3 - p.z);
    const s0 = Math.max(0.01, Math.min(s1 - 0.01, s1 - Math.max(6, ch * 1.25))), k = Math.max(2.5, bezK(hx, hz, tx, tz, ch));
    const a = this.make(T, e, dir, s0);
    a.lane = lane; a.off = this.laneOff(e, lane, -1, a); a.fac = T.vf; a.v = 0;
    for (let i = e.q[di].length - 1; i >= 0; i--) { const b = e.q[di][i]; if (Math.abs(b.s - s1) < (a.L + b.L) / 2 + 2 && (b.lane === lane || b.laneOld === lane)) this.remove(b); }   // abre lugar na saída
    a.cv = bezPrep({ x0: p.x, z0: p.z, x1: p.x + hx * k, z1: p.z + hz * k, x2: x3 - tx * k, z2: z3 - tz * k, x3, z3, y0: p.y, y3, ra: -s0, tot: s1 - s0, from: null, to: e, vc: 5 });
    a.has = true; a.x = p.x; a.y = p.y; a.z = p.z; a.yaw = p.yaw; a.rx = p.x - hx * T.ra; a.rz = p.z - hz * T.ra;
    this.enter(a);
    if (p.col) a.col = p.col;                                                         // a mesma cor que tinha na vaga
    return a;
  }
  remove(a, deadEdge = false) {
    if (!deadEdge) this.unq(a);
    this.release(a); a.alive = false; if (this.drv === a) { this.drv = null; a.drv = null; }
    const T = a.T, l = T.list.pop();
    if (l !== a) { T.list[a.slot] = l; l.slot = a.slot; }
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
  purge() { const K = this.L.kinds; for (let i = this.list.length - 1; i >= 0; i--) if (!K.has(KIND[this.list[i].T.id]) && this.list[i] !== this.sel) this.remove(this.list[i]); }
  pickColor(T) {
    const R = this.L.region, j = 0.85 + rnd() * 0.3;
    let c;
    if (T.id === 'bus') c = hexLin(R.bus[(rnd() * R.bus.length) | 0]);
    else if (T.id === 'sedan' && rnd() < 0.12) c = hexLin(R.taxi);
    else c = hexLin(pickW(T.moto ? MOTO_COL : T.id === 'truck' || T.id === 'semi' || T.id === 'van' ? TRUCK_COL : CAR_COL, (w) => w[1])[0]);
    return [c[0] * j, c[1] * j, c[2] * j];
  }
  // distância do eixo até o meio da faixa (positivo = à direita de quem anda); faixa 0 = a de dentro (junto ao eixo)
  // `cl` >= 0: no corredor entre as faixas cl e cl+1 (só moto); senão no meio da faixa (a moto, num dos lados dela: a.mo)
  // posição na faixa: o meio dela, mais o "jeito" de cada motorista (a.lb): uns andam um pouco mais para a direita,
  // outros mais para a esquerda — até ±30 cm no carro, ±12 cm no veículo largo; a moto já tem o seu lado (a.mo)
  laneOff(e, lane, cl, a) {
    const sd = this.L.region.side; if (cl >= 0) return laneOffset(e, cl + 0.5, false, 0, sd);
    let o = laneOffset(e, lane, false, a.mo, sd);
    if (!a.T.moto && !a.drv) { if (a.lb === undefined) a.lb = (rnd() * 2 - 1) * (a.T.W > 2.2 ? 0.12 : 0.3) * Math.sqrt(rnd()); o += a.lb; }
    return o;
  }
  corOf(cl, f, lane) { return Math.max(0, Math.min(f.nd - 2, Math.max(lane - 1, Math.min(cl, lane)))); }   // o corredor de (f) ao lado da faixa `lane`, o mais perto do atual
  // MOTOS. Andam na faixa como carro (e trocam de faixa como eles); duas motos dividem a faixa, cada uma de um
  // lado (sinal de a.mo). Com o trânsito parado entram no corredor entre duas faixas (a.cor, a.cl) e passam; quem
  // está no corredor não ocupa faixa nenhuma: os carros seguem na deles, e só quem cruza o corredor espera a moto.
  conflict(a, b) {
    if (a.cor !== b.cor) {
      const m = a.cor ? a : b, c = a.cor ? b : a;
      if (m.laneOld >= 0 && (c.lane === m.laneOld || c.laneOld === m.laneOld)) return Math.abs(a.off - b.off) < (a.T.W + b.T.W) / 2 + 0.15;   // a moto ainda está saindo de trás dele para o corredor
      if (c.T.moto && (c.lane === m.cl || c.lane === m.cl + 1)) return Math.abs(a.off - b.off) < (a.T.W + b.T.W) / 2 + 0.1;                // moto na beira da faixa, junto ao corredor
      return c.laneOld >= 0 && Math.abs(c.lane - c.laneOld) === 1 && Math.min(c.lane, c.laneOld) === m.cl;    // cruzando o corredor da moto
    }
    if (a.cor) return a.cl === b.cl;
    const same = b.lane === a.lane || b.laneOld === a.lane || (a.laneOld >= 0 && b.lane === a.laneOld);       // trocando de faixa ocupa as duas
    if (same && a.T.moto && b.T.moto && a.mo * b.mo < 0 && Math.abs(a.off - b.off) > 0.8) return false;         // duas motos lado a lado na mesma faixa
    return same;
  }

  spawn(h, frustum, cam) {
    if (!this.poolW) return false;
    let r = rnd() * this.poolW, e = null;
    for (const it of this.pool) { r -= it.w; if (r <= 0) { e = it.e; break; } }
    if (!e || e.dead) return false;
    const T = this.pickType(e, h);
    if (!T || T.list.length >= MAXV) return false;
    let dir = e.ow || (rnd() < 0.5 ? 1 : -1); if (!e.ow && (dir > 0 ? e.ena : e.enb).cul) dir = -dir;   // em via sem saída nasce saindo dela
    const di = dir > 0 ? 0 : 1, en = dir > 0 ? e.enb : e.ena;
    const lo = T.L / 2 + 1, hi = e.len - en.sl - T.L / 2 - 1.5;      // nunca nasce depois da linha de retenção
    if (hi < lo) return false;
    const s = lo + rnd() * (hi - lo), a = this.make(T, e, dir, s);
    for (const b of e.q[di]) if (Math.abs(b.s - s) < (a.L + b.L) / 2 + 7 && (this.conflict(a, b) || b.laneOld >= 0)) return false;
    const p = sample(e, dir > 0 ? s : e.len - s, a);
    if (this.fill <= 0) {
      // só não nasce na cara de quem olha: a distância é a real até a câmera (do alto a rua inteira está longe e
      // pode nascer em qualquer ponto dela, surgindo aos poucos: é o que mantém a vista cheia)
      const dx = p.x - cam.x, dy = p.y - cam.y, dz = p.z - cam.z;
      if (dx * dx + dy * dy + dz * dz < 350 * 350 && frustum.containsPoint(p.x, p.y + 1, p.z)) return false;
    }
    { // destino: um rumo geral (o do trecho em que nasce, com algum desvio) que ele persegue a cada cruzamento
      const r = (rnd() - 0.5) * 2.1, cr = Math.cos(r), sr = Math.sin(r), tx = p.tx * dir, tz = p.tz * dir;
      a.hx = tx * cr - tz * sr; a.hz = tx * sr + tz * cr;
    }
    a.v = this.L.region.ms[e.cls] * a.fac * TP.speed * 0.6;
    this.enter(a);
    return true;
  }
  // veículo novo no metro s do trecho (e), sentido dir — ainda fora das listas (enter)
  make(T, e, dir, s) {
    const di = dir > 0 ? 0 : 1, heavy = T.id === 'bus' || T.id === 'truck' || T.id === 'semi';
    const a = { sid: ++SID, T, edge: e, dir, di, s, k: 0, lane: 0, laneOld: -1, cor: false, cl: 0, corT: 0, moT: 0, mo: T.moto ? (rnd() < 0.5 ? -1 : 1) * (0.5 + 0.15 * rnd()) : 0, heavy, v: 0, alive: true, sc: 0, dying: false, hold: null,
      route: [], rEnd: false, cv: null, sig: false, blk: 0, replan: false, stopped: false, wt: 0, slowT: 0, off: 0, ol: 0, oc: 0, lpD: 0, lpX: 0, lpT: 0, lpE: 0, lpV: 0, lq: null, yaw: 0, g: 0, x: 0, y: 0, z: 0, rx: 0, rz: 0, ux: 0, uz: 1, kx: 0, kz: 0, qx: 0, qz: 0, bx: 0, bz: 0, tyaw: 0, lyaw: 0, has: false, ov: false, drv: null,
      bus: T.id === 'bus' ? 150 + rnd() * 350 : 0, dwell: 0, L: T.L, col: null, qi: 0, hx: 0, hz: 0, lcT: rnd() * 1.5, prev: [], pullT: 0, pullG: 0, byp: false };
    a.fac = (0.84 + rnd() * 0.24) * T.vf;
    a.lane = heavy ? e.nd - 1 : (rnd() * e.nd) | 0;
    a.off = this.laneOff(e, a.lane, -1, a);
    return a;
  }
  enter(a) {
    a.col = this.pickColor(a.T);
    a.slot = a.T.list.length; a.T.list.push(a); a.gi = this.list.length; this.list.push(a);
    a.edge.q[a.di].push(a); this.busy.add(a.edge);
  }

  // próximo trecho depois de (e, dir) para quem está na faixa `lane`. Conversão só da faixa certa: para o lado
  // de dentro (esquerda na mão direita) pela faixa de dentro, para o lado de fora pela faixa de fora. Com
  // `strict` (não há mais espaço para trocar de faixa) só valem os movimentos permitidos da faixa atual.
  // `re` = saída que ele tinha escolhido e está parada: reconsidera, pesando contra ela e contra as saídas com fila
  // `ri` = posição de (e) no caminho já planejado (-1: o trecho em que ele está), para saber de onde ele vem.
  pick(a, e, dir, lane, strict, re = null, ri = -1) {
    if (a.drv) return this.pickDrive(a, e, dir, lane, strict, ri);
    let c = [];
    const alt = [], side = this.L.region.side, ms = this.L.region.ms, bus = a.T.id === 'bus';
    let anyLegal = false;
    // RETORNO PROIBIDO (TP.maxTurn): não vale a conversão que deixa o veículo a mais de maxTurn graus do rumo em
    // que vinha. O rumo de referência é o da VIA de onde ele vem, não o do pedacinho em que está: o trecho curto
    // que atravessa o canteiro de uma avenida de pista dupla faz o retorno em duas conversões de 90°.
    const cm = Math.cos(TP.maxTurn * Math.PI / 180) - 1e-3;
    this.ref(a, ri, 0); const rx = RH.x, rz = RH.z;
    // ROTA: ninguém sorteia a saída a cada cruzamento (era o que fazia o carro rodar em círculo pelo bairro). Quem
    // viaja segue a linha do roteador; os outros seguem o caminho procurado na malha rumo ao destino (roamSearch).
    // Só quem desiste de uma saída parada (re) sorteia outra — e o caminho é procurado de novo dali.
    if (re) a.tp = null;
    const want = re ? null : this.tripExit(a, e, dir);
    for (const m of movements(e, dir, side, ms)) {
      const { en, cs, ts, inner } = m;
      const f = en.edge;
      if (f.cls === BUSWAY && !bus) continue;
      if (a.trip) { const legal = m.need < 0 || lane === m.need; c.push({ en, w: en === want ? 1e9 : this.tripW(a, en), cs, ts, inner, legal, m }); anyLegal ||= legal; continue; }
      // MÃO ÚNICA QUE CHEGA NUMA VIA DE MÃO DUPLA: entra-se para qualquer um dos dois lados, sem condição — a via
      // de mão dupla tem um sentido para cada lado, então nenhuma das duas conversões é retorno nem conversão
      // proibida de avenida (as duas regras abaixo são para pista de sentido único: avenida de pista dupla, canteiro).
      const free = ts !== 0 && e.ow && !f.ow;
      let ban = !free && ts !== 0 && rx * en.dx + rz * en.dz < cm;
      if (!free && !ban && cm > -1 && f.len < SHORT) {
        // trecho curto de onde só se sai voltando (a alça de retorno, o miolo do canteiro): não entra nele
        this.ref(a, ri, f.len); let n2 = 0, ok = 0;
        for (const m2 of movements(f, en.end === 0 ? 1 : -1, side, ms)) {
          if (m2.en.edge.cls === BUSWAY && !bus) continue;
          n2++; if (m2.ts === 0 || RH.x * m2.en.dx + RH.z * m2.en.dz >= cm) ok++;
        }
        ban = n2 > 0 && !ok;
      }
      const legal = m.need < 0 || lane === m.need;
      let w = ROUTE_W[f.cls] * (cs > 0.7 ? 1 : cs > -0.3 ? 0.3 : 0.08) * (f.cls === e.cls ? 2 : 1);
      if (f.cls === BUSWAY) w = 20;
      if (a.heavy && a.T.id !== 'bus' && f.rank <= 1) w *= 0.15;
      if (f.cls !== BUSWAY) {
        const al = en.dx * a.hx + en.dz * a.hz;                              // quanto esse braço leva para o destino
        w *= 0.12 + 1.9 * Math.max(0, al) ** 2 + (al > 0 ? 0.25 : 0);
      }
      if (re) {
        let jam = 0; const q = f.q[en.end === 0 ? 0 : 1];
        for (const b of q) if (b.s < 90 && b.v < 1) jam++;
        w = (w + 0.3) / (1 + 1.5 * jam) * (f === re ? 0.05 : 1);              // a parada quase nunca; as outras, quanto mais livres melhor
      }
      // CONVERSÃO À ESQUERDA PROIBIDA EM AVENIDA (TP.leftTurn desligado): num cruzamento em que a via de onde se vem
      // ou a via em que se entra tem 2 ou mais faixas por sentido, não se vira para o lado de dentro da mão (à
      // esquerda onde se dirige pela direita; à direita na mão inglesa). Saída/bifurcação e alça não são conversão.
      // Como o retorno: se for a única saída do nó, vale assim mesmo.
      const noLeft = !free && !ban && !TP.leftTurn && ts !== 0 && inner && !m.div && !e.ramp && !f.ramp && (e.nd >= 2 || f.nd >= 2);
      if (noLeft) { alt.push({ en, w, cs, ts, inner, legal, m }); continue; }
      if (en.cul && !e.ena.cul && !e.enb.cul) { alt.push({ en, w: w * 0.02, cs, ts, inner, legal, m }); continue; } // VIA SEM SAÍDA: não entra (só se não houver outra saída); quem já está dentro circula
      if (ban) { this.uturnBlocked++; alt.push({ en, w, cs, ts, inner, legal, m }); continue; }
      c.push({ en, w, cs, ts, inner, legal, m }); anyLegal ||= legal;
    }
    if (!c.length) { c = alt; anyLegal = c.some((x) => x.legal); }             // só há retorno: melhor voltar do que sumir no meio da rua
    if (!c.length) return null;
    const pool = strict && anyLegal ? c.filter((x) => x.legal) : c;
    const wp = want && !a.trip ? pool.find((x) => x.en === want) : null;
    if (!a.trip && !wp) a.tp = null;                                           // a saída da rota não vale aqui (regra de conversão, faixa): sorteia esta e procura de novo adiante
    const p = a.trip ? pool.reduce((b, x) => (x.w > b.w ? x : b)) : wp || pickW(pool, (x) => x.w), f = p.en.edge;
    let ln = exitLane(e, p.m.need >= 0 ? p.m.need : lane, p.m, this.L.region.side);   // em frente: segue na faixa que está à sua frente
    // VIAGEM: entra no trecho já na faixa da conversão seguinte (tl); se for seguindo em frente, a troca de faixa é
    // feita ANTES, neste trecho (pre = a faixa daqui que dá de frente para aquela)
    let pre = -1, tl = null;
    if (want && p.en === want) {
      const nl = this.tripLane(a, f, p.en.end === 0 ? 1 : -1);
      if (nl >= 0) {
        ln = Math.min(f.nd - 1, nl);
        if (p.ts === 0 && p.m.need < 0) { tl = ln; for (let l = 0; l < e.nd; l++) if (exitLane(e, l, p.m, this.L.region.side) === ln) { pre = l; break; } }
      }
    }
    return { edge: f, dir: p.en.end === 0 ? 1 : -1, en: p.en, turn: Math.acos(Math.min(1, Math.max(-1, p.cs))), inner: p.ts !== 0 && p.inner, st: p.ts === 0,
      lane: ln, pre, tl,
      need: p.m.need, ra: p.m.ra, rb: p.m.rb, vc: p.m.vc, m: p.m,                                     // faixa em que tem de estar antes; transição da alça
      sd: turnSide(p.m, dir > 0 ? e.enb : e.ena) };                                                   // seta: o lado da conversão (lightsOf)
  }
  // ---------------------------------------------------------------------------------------- MODO DIRIGIR
  // Um veículo (this.drv, sempre o escolhido) é dirigido pelo usuário, SEMPRE NO TRILHO: ele continua sendo um veículo
  // da simulação (faixa, curva do cruzamento, distância do da frente, sinal, preferência — tudo automático) e o
  // motorista só decide quatro coisas, guardadas em a.drv:
  //   thr   acelerador (1), solto (0: perde velocidade aos poucos) ou freio (-1). A velocidade que as regras permitem
  //         é o teto; o motorista escolhe quanto dele usar. É por isso que ele freia sozinho atrás de quem parou.
  //   turn  seta: -1 esquerda, 1 direita, 0 nenhuma. Vale para a PRÓXIMA esquina do caminho em que existe conversão
  //         permitida para aquele lado (pickDrive); `opt` escolhe entre as saídas daquele lado. Feita a conversão, apaga.
  //   lane  faixa pedida (-1: nenhuma): a troca é a mesma dos outros veículos, quando houver espaço.
  //   ovt   ultrapassagem em via de mão dupla: anda pela faixa de dentro da contramão (a.ov) até pedir para voltar
  //         (`back`) — ou até vir alguém de frente ou o cruzamento chegar, quando volta sozinho assim que couber.
  driveStart(a) {
    if (this.drv === a) return;
    this.driveEnd();
    a.drv = { thr: 0, turn: 0, opt: 0, n: 0, opts: null, lane: -1, ovt: false, back: false, re: true, auto: false, deny: -9, fac: a.fac, bus: a.bus };
    a.fac = 1.15 * a.T.vf; a.bus = 0; a.dwell = 0; a.byp = false; a.dying = false; this.drv = a;
  }
  driveEnd() {
    const a = this.drv; if (!a) return;
    const d = a.drv; this.drv = null; a.drv = null; a.fac = d.fac; a.bus = d.bus; a.tp = null;
    if (!a.cv) { this.release(a); a.route.length = 0; a.rEnd = false; }             // volta a escolher o caminho como os outros
  }
  // tecla da seta (sd = -1 esquerda, 1 direita): liga; de novo para o mesmo lado, a saída seguinte; para o outro lado, desliga
  driveTurn(a, sd) {
    if (a.fr) return;                                                                   // modo livre: A/D é o volante
    const d = a.drv, h = a.route[0];
    if (a.cv && h && h.int && a.cv.from === a.edge) return;                           // já está fazendo a conversão
    if (!d.turn) { d.turn = sd; d.opt = 0; } else if (d.turn === sd) d.opt++; else { d.turn = 0; d.opt = 0; }
    d.n = 0; d.opts = null; d.re = true;
  }
  // tecla de faixa (k = -1 para a esquerda, 1 para a direita)
  driveLane(a, k) {
    if (a.fr) return;
    const d = a.drv, e = a.edge, st = k * this.L.region.side, en = a.dir > 0 ? e.enb : e.ena;   // st < 0: para o lado do eixo (da contramão)
    if (a.cv || a.cor) return;
    if (a.ov) { if (d.ovt) d.back = st > 0; return; }                                   // ultrapassando: volta (ou desiste de voltar)
    const nl = (d.lane >= 0 ? d.lane : a.lane) + st;
    if (nl >= 0 && nl < e.nd) { d.lane = nl === a.lane ? -1 : nl; return; }
    if (nl < 0 && !e.ow && a.lane === 0 && a.laneOld < 0) {
      // ULTRAPASSAGEM: só com pista adiante (longe do cruzamento) e sem ninguém vindo de frente perto
      if (TP.driveOpp || (e.len - a.s > en.sl + 70 && this.oncoming(a, e) > 40 + (a.v + this.onV) * 4)) { a.ov = true; d.ovt = true; d.back = false; d.lane = -1; }   // opção driveOpp: sem restrição
      else d.deny = this.L.t;
    }
  }
  // quem vem de frente pela faixa de dentro da contramão, adiante de (a): distância livre até ele (m); this.onV = velocidade dele
  oncoming(a, e) {
    let g = Infinity; this.onV = 0;
    for (const b of e.q[1 - a.di]) {
      if (b.cor || (b.lane !== 0 && b.laneOld !== 0)) continue;
      const x = e.len - b.s - a.s - (a.L + b.L) / 2;
      if (x > -2 && x < g) { g = x; this.onV = b.v; }
    }
    return g;
  }
  // a faixa `nl` tem lugar para (a) entrar? Ninguém ao lado, e quem vem atrás consegue frear sem susto
  laneFree(a, q, nl) {
    for (const b of q) if (b !== a && (b.cor ? Math.min(nl, a.lane) === b.cl : b.lane === nl || b.laneOld === nl) && b.s - a.s > -(8 + b.v * 1.2 + Math.max(0, b.v - a.v) * 1.5) - b.L / 2 && b.s - a.s < 8 + a.v * 1.2 + b.L / 2) return false;
    return true;
  }
  // ultrapassando: volta para a mão quando pedido — ou sozinho, com o cruzamento chegando ou alguém vindo de frente
  driveOvt(a, d, e, q, rem, en) {
    if (!d.ovt) return;
    if (!d.back && !TP.driveOpp && (rem < en.sl + 50 || a.ovG < 25 + (a.v + a.ovV) * 3)) d.back = true;
    if (d.back && this.laneFree(a, q, 0)) { d.ovt = false; d.back = false; }
  }
  // velocidade pedida pelo motorista, dentro do que as regras permitem (vt)
  driveSpeed(a, d, vt, vmax, dt, rem, zr, en, free) {
    if (a.ov && !free && !TP.driveOpp) vt = Math.min(vt, Math.sqrt(5 * Math.max(0, rem - Math.max(zr, en.sl) - 5)));   // na contramão não entra no cruzamento: para antes e espera a vez de voltar
    d.auto = a.blk > 0 && vt + 0.5 < vmax && vt < a.v + 0.3;                             // é o trânsito (não o motorista) que está segurando
    if (d.thr < 0) vt = Math.min(vt, Math.max(0, a.v - 6.5 * dt)); else if (!d.thr) vt = Math.min(vt, Math.max(0, a.v - 0.45 * dt));
    return vt;
  }
  // MARCHA RÉ: parado e com o freio (S) segurado um instante, engata a ré (d.rev). Na ré, S acelera para trás (até
  // ~15 km/h), solto perde velocidade e W freia; parado de novo com W, volta para a frente. Carreta não dá ré.
  driveGear(a, d, dt) {
    if (d.thr < 0 && a.v < 0.15 && !a.T.kp) { if ((d.rt = (d.rt || 0) + dt) > 0.35) { d.rev = true; d.rv = 0; return true; } }
    else d.rt = 0;
    return false;
  }
  // metros que (a) anda para trás neste passo: para no veículo de trás (de qualquer trecho, pela grade) e no fim da rede
  driveBack(a, d, dt, GR) {
    const want = d.thr < 0 ? 4.2 : 0;
    d.rv = Math.max(0, d.rv + Math.min(2.2 * dt, Math.max((d.thr > 0 ? -6.5 : -1.5) * dt, want - d.rv)));
    if (d.thr > 0 && d.rv < 0.05) { d.rev = false; d.rv = 0; d.rt = 0; return 0; }   // parou com o acelerador: engata a frente
    let back = d.rv * dt; if (back <= 0) return 0;
    const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw), gx = Math.floor(a.x / 16), gz = Math.floor(a.z / 16);
    let g = Infinity;
    for (let ix = gx - 1; ix <= gx + 1; ix++) for (let iz = gz - 1; iz <= gz + 1; iz++) {
      const cell = GR.get(ix * 8192 + iz); if (!cell) continue;
      for (const b of cell) {
        if (b === a || !b.alive || Math.abs(b.y - a.y) > 2.5) continue;
        const dx = b.x - a.x, dz = b.z - a.z, fw = -(dx * fx + dz * fz); if (fw <= 0) continue;   // fw: quanto atrás
        const bx = Math.sin(b.yaw), bz = Math.cos(b.yaw), ac = Math.abs(fx * bx + fz * bz), as = Math.sqrt(Math.max(0, 1 - ac * ac));
        const hb = ac * b.L / 2 + as * b.T.W / 2, wb = as * b.L / 2 + ac * b.T.W / 2;
        if (Math.abs(dx * fz - dz * fx) > a.T.W / 2 + wb + 0.2) continue;
        g = Math.min(g, fw - hb - a.L / 2);
      }
    }
    if (back > g - 0.4) { back = Math.max(0, g - 0.4); d.rv = 0; }
    if (a.s - back < 0.01 && !a.prev.length) { back = Math.max(0, a.s - 0.01); d.rv = 0; }   // atrás não há rede conhecida
    return back;
  }
  // de ré passou do começo do trecho: volta para o trecho de onde veio (a.prev); o caminho adiante é escolhido de novo
  backEdge(a, e) {
    const p = a.prev[a.prev.length - 1], pe = p && p.edge;
    if (!pe || pe.dead) { a.s = 0.01; if (a.drv) a.drv.rv = 0; return e; }
    a.prev.pop(); this.unq(a); this.release(a);
    a.edge = pe; a.dir = p.dir; a.di = p.dir > 0 ? 0 : 1; a.s = Math.max(0.01, pe.len + a.s); a.k = p.dir > 0 ? pe.n - 2 : 0;
    a.lane = Math.min(a.lane, pe.nd - 1); a.laneOld = -1; a.off = p.off; a.ol = 0; a.ov = false; a.cor = false;
    if (a.cv && a.cv.from !== pe) a.cv = null;                                         // a curva do nó de onde ele veio continua valendo
    a.route.length = 0; a.rEnd = false; a.tp = null;
    if (a.drv) { a.drv.lane = -1; a.drv.ovt = false; a.drv.back = false; a.drv.n = 0; a.drv.opts = null; }
    pe.q[a.di].push(a); a.qi = pe.q[a.di].length - 1; this.busy.add(pe);
    return pe;
  }
  // A SAÍDA DO MOTORISTA no fim de (e, dir). Sem seta: em frente (a continuação da pista; onde não há, a saída que
  // menos vira). Com seta: a primeira esquina do caminho que tem saída para aquele lado — conversão ou saída de
  // bifurcação (ts/div) — fica com a seta (`int`); as saídas daquele lado, da que menos vira para a que mais vira,
  // são as opções (d.opt). Vale toda conversão que a rede permite (mão, alça); retorno só se não houver outra saída.
  // `strict` (sem espaço para trocar de faixa): só o que a faixa atual permite — a seta fica para a esquina seguinte.
  pickDrive(a, e, dir, lane, strict, ri) {
    const d = a.drv, side = this.L.region.side, ms = this.L.region.ms, bus = a.T.id === 'bus', me = dir > 0 ? e.enb : e.ena;
    const cm = Math.cos(TP.maxTurn * Math.PI / 180) - 1e-3;
    this.ref(a, ri, 0); const rx = RH.x, rz = RH.z;
    const all = [], ok = [];
    for (const m of movements(e, dir, side, ms)) {
      const en = m.en, f = en.edge;
      if (f.cls === BUSWAY && !bus) continue;
      const x = { m, sd: turnSide(m, me), legal: m.need < 0 || lane === m.need };
      all.push(x);
      if (m.ts !== 0 && !(e.ow && !f.ow) && rx * en.dx + rz * en.dz < cm) continue;      // retorno
      ok.push(x);
    }
    const c = ok.length ? ok : all; if (!c.length) return null;
    const pool = strict && c.some((x) => x.legal) ? c.filter((x) => x.legal) : c;
    let p = null, int = false;
    if (d.turn && !a.route.some((h) => h.int)) {
      const o = pool.filter((x) => x.sd === d.turn).sort((x, y) => y.m.cs - x.m.cs);
      if (o.length) { d.n = o.length; d.opt %= o.length; p = o[d.opt]; int = true; d.opts = o.map((x) => x.m.en); }
    }
    if (!p) for (const x of pool) if (!p || (x.sd === 0) > (p.sd === 0) || ((x.sd === 0) === (p.sd === 0) && x.m.cs > p.m.cs)) p = x;
    const m = p.m;
    return { edge: m.en.edge, dir: m.en.end === 0 ? 1 : -1, en: m.en, turn: Math.acos(Math.min(1, Math.max(-1, m.cs))), inner: m.ts !== 0 && m.inner, st: m.ts === 0,
      lane: exitLane(e, m.need >= 0 ? m.need : lane, m, side), pre: -1, tl: null, need: m.need, ra: m.ra, rb: m.rb, vc: m.vc, m, int, sd: p.sd };
  }
  // VIAGEM: a saída a tomar no fim de (e, dir). A linha do roteador não é a malha do jogo (ruas a mais, a menos, nós em
  // outro lugar), então o caminho é PROCURADO na malha: o mais curto até um ponto da linha 400 m adiante (ou até o
  // destino), encarecendo o que anda longe da linha. Vale para seguir a linha, para voltar a ela depois de um desvio e
  // para sair no sentido errado. O caminho achado fica guardado e é consumido trecho a trecho.
  tripExit(a, e, dir) {
    const tp = a.tp;
    if (tp) for (let k = tp.k; k < tp.list.length; k++) { const h = tp.list[k]; if (h.from === e && h.fdir === dir) { tp.k = k; return h.en; } }
    const list = a.trip ? this.tripSearch(a, e, dir) : this.roamSearch(a, e, dir);
    a.tp = list.length ? { list, k: 0 } : null;
    return list.length ? list[0].en : null;
  }
  // quem viaja sabe a conversão seguinte: já entra no trecho (f, fd) pela faixa de que ela precisa (-1: tanto faz) —
  // num trecho curto não haveria onde trocar, e a regra de faixa o mandaria para outra saída
  tripLane(a, f, fd) {
    const tp = a.tp; if (!tp) return -1;
    if (tp.k + 1 >= tp.list.length) { const more = a.trip ? this.tripSearch(a, f, fd) : this.roamSearch(a, f, fd); for (const h of more) tp.list.push(h); }
    const nx = tp.list[tp.k + 1];
    if (!nx || nx.from !== f || nx.fdir !== fd) return -1;
    for (const m of movements(f, fd, this.L.region.side, this.L.region.ms)) if (m.en === nx.en) return m.need;
    return -1;
  }
  tripSearch(a, e0, dir0) {
    const t = a.trip, side = this.L.region.side, ms = this.L.region.ms, bus = a.T.id === 'bus', i0 = Math.max(0, t.i - 1);
    const n = t.n - 1, ex = t.pts[n * 2], ez = t.pts[n * 2 + 1];
    let pd = 0;
    // avanço na linha no fim do trecho; -1 se o fim não está sobre a linha (perto dela E no sentido dela: a outra pista da avenida não vale)
    const prog = (e, dir) => {
      const k = dir > 0 ? e.n - 1 : 0, k2 = dir > 0 ? e.n - 2 : 1, hx = e.x[k] - e.x[k2], hz = e.z[k] - e.z[k2], q = tripNear(t, e.x[k], e.z[k], i0, 3000);
      pd = q.d; return q.d < 25 && hx * q.tx + hz * q.tz > 0.3 * Math.hypot(hx, hz) ? q.s : -1;
    };
    const atEnd = (e) => {
      for (let k = 0; k < e.n - 1; k++) {
        const sx = e.x[k + 1] - e.x[k], sz = e.z[k + 1] - e.z[k], u = Math.min(1, Math.max(0, ((ex - e.x[k]) * sx + (ez - e.z[k]) * sz) / (sx * sx + sz * sz || 1e-9)));
        if (Math.hypot(e.x[k] + sx * u - ex, e.z[k] + sz * u - ez) < 20) return true;
      }
      return false;
    };
    const p0 = prog(e0, dir0), base = p0 >= 0 ? p0 : t.s, target = base + 400, toEnd = target >= t.tot - 15;
    const start = { e: e0, dir: dir0, c: 0, prev: null, en: null }, open = [start], seen = new Map();
    let goal = null, best = null, bs = -Infinity;
    for (let pops = 0; open.length && pops < 900; pops++) {
      let bi = 0; for (let i = 1; i < open.length; i++) if (open[i].c < open[bi].c) bi = i;
      const u = open[bi]; open[bi] = open[open.length - 1]; open.pop();
      const sc = seen.get(u.e); if (sc && sc[u.dir > 0 ? 0 : 1] < u.c) continue;
      if (u !== start) {
        const pr = prog(u.e, u.dir);
        if (toEnd ? atEnd(u.e) || pr >= t.tot - 15 : pr >= target) { goal = u; break; }
        const v = pr >= 0 ? pr - base : -1e4 - pd;               // sem chegar lá: o que mais avança na linha; fora dela, o mais perto
        if (v > bs) { bs = v; best = u; }
      }
      if (u.c > 6000) break;
      for (const m of movements(u.e, u.dir, side, ms)) {
        const f = m.en.edge; if (f.cls === BUSWAY && !bus) continue;
        const fd = m.en.end === 0 ? 1 : -1, k = (f.n - 1) >> 1, km = f.n > 2 ? k : 0;
        const mx = f.n > 2 ? f.x[k] : (f.x[0] + f.x[1]) / 2, mz = f.n > 2 ? f.z[km] : (f.z[0] + f.z[1]) / 2;
        const c = u.c + f.len * (1 + Math.min(150, tripNear(t, mx, mz, i0, 3000).d) / 40) + (m.ts !== 0 ? 15 : 0);
        let g = seen.get(f); if (!g) seen.set(f, (g = [Infinity, Infinity]));
        const gi = fd > 0 ? 0 : 1; if (c >= g[gi]) continue;
        g[gi] = c; open.push({ e: f, dir: fd, c, prev: u, en: m.en });
      }
    }
    const list = [];
    for (let u = goal || best; u && u.prev; u = u.prev) list.push({ from: u.prev.e, fdir: u.prev.dir, en: u.en });
    return list.reverse();
  }
  // SEM VIAGEM: o destino é um rumo (a.hx, a.hz), e a rota é o caminho MAIS RÁPIDO na malha que avança 500 m nesse
  // rumo — ou que chega à borda do mapa carregado, por onde o veículo sai. Vale o que vale em pick: sem retorno, sem
  // conversão proibida, sem entrar em via sem saída. Cada rota termina 500 m adiante da anterior, então o veículo
  // sempre vai embora de onde está; preso num bolsão sem saída para aquele lado, troca o rumo pelo da rua em que está.
  roamSearch(a, e0, dir0) {
    const side = this.L.region.side, ms = this.L.region.ms, bus = a.T.id === 'bus', GOAL = 500;
    const cm = Math.cos(TP.maxTurn * Math.PI / 180) - 1e-3, inCul = e0.ena.cul || e0.enb.cul;
    const k0 = dir0 > 0 ? e0.n - 1 : 0, x0 = e0.x[k0], z0 = e0.z[k0], en0 = dir0 > 0 ? e0.enb : e0.ena;
    const start = { e: e0, dir: dir0, c: 0, f: 0, p: 0, rx: -en0.dx, rz: -en0.dz, prev: null, en: null }, open = [start], seen = new Map();
    let goal = null, best = null, bp = -Infinity;
    for (let pops = 0; open.length && pops < 700; pops++) {
      let bi = 0; for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
      const u = open[bi]; open[bi] = open[open.length - 1]; open.pop();
      const sc = seen.get(u.e); if (sc && sc[u.dir > 0 ? 0 : 1] < u.c) continue;
      if (u !== start) {
        if (u.p >= GOAL || (u.p > 0 && (u.dir > 0 ? u.e.nb : u.e.na).open)) { goal = u; break; }
        if (u.p > bp) { bp = u.p; best = u; }
      }
      for (const m of movements(u.e, u.dir, side, ms)) {
        const en = m.en, f = en.edge;
        if (f.dead || (f.cls === BUSWAY ? !bus : !ROUTE_W[f.cls]) || (en.cul && !inCul)) continue;
        if (m.ts !== 0 && !(u.e.ow && !f.ow)) {
          if (u.rx * en.dx + u.rz * en.dz < cm) continue;                                                              // retorno
          if (!TP.leftTurn && m.inner && !m.div && !u.e.ramp && !f.ramp && (u.e.nd >= 2 || f.nd >= 2)) continue;       // esquerda em avenida
        }
        const fd = en.end === 0 ? 1 : -1, k = fd > 0 ? f.n - 1 : 0, fe = fd > 0 ? f.enb : f.ena, long = f.len >= SHORT;
        const p = (f.x[k] - x0) * a.hx + (f.z[k] - z0) * a.hz;
        const c = u.c + f.len / (ms[f.cls] || 8) * (a.heavy && !bus && f.rank <= 1 ? 3 : 1) + (m.ts !== 0 ? (m.inner ? 8 : 4) : 0);
        let g = seen.get(f); if (!g) seen.set(f, (g = [Infinity, Infinity]));
        const gi = fd > 0 ? 0 : 1; if (c >= g[gi]) continue;
        g[gi] = c; open.push({ e: f, dir: fd, c, f: c + Math.max(0, GOAL - p) / 30, p, rx: long ? -fe.dx : u.rx, rz: long ? -fe.dz : u.rz, prev: u, en });
      }
    }
    if (!goal && bp < 50) { a.hx = -en0.dx; a.hz = -en0.dz; }
    const list = [];
    for (let u = goal || best; u && u.prev; u = u.prev) list.push({ from: u.prev.e, fdir: u.prev.dir, en: u.en });
    return list.reverse();
  }
  // sem caminho achado (a malha em volta ainda não chegou): quanto a saída (en) acompanha a linha — dois pontos dela
  // (a 25 e a 90 m do nó) medidos contra a linha daqui para a frente: perto e no mesmo sentido é bom.
  tripW(a, en) {
    const t = a.trip, f = en.edge, fd = en.end === 0 ? 1 : -1, ag = { k: 0 }; let w = 0;
    for (const d0 of [25, 90]) {
      const d = Math.min(f.len, d0), p = sample(f, fd > 0 ? d : f.len - d, ag), q = tripNear(t, p.x, p.z, Math.max(0, t.i - 1), 3000);
      w -= q.d + ((p.tx * q.tx + p.tz * q.tz) * fd > 0.2 ? 0 : 80);
    }
    return w;
  }
  // a cada passo: onde o veículo está na linha; chegando, para (e depois de um tempo volta a ser um veículo qualquer)
  tripStep(a, dt) {
    const t = a.trip, q = tripNear(t, a.x, a.z, Math.max(0, t.i - 1), 400);
    t.i = q.i; t.s = q.s; t.off = q.d;
    if (t.replan && !a.cv) { t.replan = false; a.tp = null; this.release(a); a.route.length = 0; a.rEnd = false; } // caminho novo (recalculado)
    const n = t.n - 1; // chegou: no fim da linha, ou encostado no destino por outra rua (a do destino pode não existir no jogo)
    if (!t.done && ((t.tot - t.s < 12 && t.off < 40) || (t.off > 12 && Math.hypot(a.x - t.pts[n * 2], a.z - t.pts[n * 2 + 1]) < 25))) t.done = true;
    if (t.done && (t.doneT += dt) > 12) { a.trip = null; a.tp = null; a.route.length = 0; a.rEnd = false; }
  }
  // rumo com que o veículo chega ao fim do trecho `i` do caminho (-1: o atual; antes dele, os já percorridos) —
  // ou, se esse trecho e os anteriores são curtos (com `sum` metros já contados adiante), o da via de onde veio
  ref(a, i, sum) {
    const P = a.prev; let g = i >= 0 ? a.route[i] : a;
    for (;;) {
      if (sum + g.edge.len >= SHORT) break;
      const j = i - 1, h = j >= 0 ? a.route[j] : j === -1 ? a : P[P.length + j + 1];
      if (!h || !h.edge.ena) break;
      sum += g.edge.len; i = j; g = h;
    }
    const en = g.dir > 0 ? g.edge.enb : g.edge.ena; RH.x = -en.dx; RH.z = -en.dz;
  }
  // HORIZONTE DO CAMINHO: 3 trechos em que o veículo cabe parado. Trecho curto (miolo de cruzamento composto: canteiro,
  // ilha, baias coladas) não conta — um cruzamento composto é UM cruzamento, e quem decide entrar nele precisa enxergar
  // até a pista do outro lado, quantos nós colados houver no meio.
  horizon(a) {
    const r = a.route, n = a === this.sel ? 8 : 3;
    if (r.length < n) return true;
    if (r.length >= 8) return false;
    let c = 0; for (const h of r) if (h.edge.len >= 30) c++;
    return c < n;
  }
  plan(a) {
    const r = a.route;
    while (this.horizon(a)) { // o veículo escolhido na depuração planeja mais longe, para o caminho aparecer
      const l = r[r.length - 1], e = l ? l.edge : a.edge;
      const h = this.pick(a, e, l ? l.dir : a.dir, l ? l.lane : a.lane, l ? e.len < 50 : e.len - a.s < 50, null, r.length - 1);
      if (!h) { a.rEnd = true; break; }
      r.push(h);
    }
  }

  // tem de parar na linha de retenção do nó da frente? 0 = segue, 1 = dá a vez, 2 = sinal fechado
  mustStop(a, n, en, nx, dist, now, far = -1, peek = false) {   // peek: só consulta (o nó seguinte de um trecho curto), sem reservar nem parar no PARE   // far >= 0: linha de espera `far` m antes do trecho que chega ao nó (alça que já anda na faixa da pista)
    const out = nx.en, ctl = n.ctl && en.ph >= 0 ? n.ctl : null, inner = nx.inner;
    if (ctl && !(a.drv && TP.driveRed)) {   // modo dirigir com "passar no vermelho": o sinal não segura (a vez de quem atravessa, sim)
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
      if ((b.from.end === 0 ? b.from.edge.na : b.from.edge.nb) !== n) {
        if (b.a.edge === a.edge && b.a.dir === a.dir) continue;
        // já atravessou o nó colado e está PARADO no braço dele esperando a vez NESTE nó: é só mais um chegando aqui —
        // a vez se decide pela reserva deste nó (senão dois lado a lado ficam um esperando o outro para sempre)
        if (b.a.v < 0.3 && b.a.edge === b.to.edge && (b.to.end === 0 ? b.to.edge.nb : b.to.edge.na) === n) continue;
        if (this.boxPath(b, n, en, out)) return 1;
        continue;
      }   // cruzamento composto: alguém atravessando o nó colado neste (se vai à minha frente, é só o veículo da frente)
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

  // CRUZAMENTO COMPOSTO: a reserva (b) é de quem atravessa um nó colado ao meu (n). Só me diz respeito se o CAMINHO
  // dele dentro do cruzamento composto conflita com o meu movimento (en → out) — a mesma conta de um nó só (movX:
  // os segmentos se cruzam, ou vão para o mesmo braço), feita em cada nó que ele ainda vai atravessar pelos trechos
  // curtos. As duas pistas de uma avenida ligadas por travessas do canteiro são um cruzamento composto: quem segue
  // reto numa pista não espera quem segue reto na outra — só quem toma a travessa e vem cruzar a pista dele.
  boxPath(b, n, en, out) {
    const c = b.a, r = c.route; let from = b.from, to = b.to, i = c.edge === b.to.edge ? 0 : 1;
    for (let k = 0; k < 6; k++) {
      if (movX(en, out, from, to)) return true;
      const f = to.edge, m = to.end === 0 ? f.nb : f.na;                       // o nó aonde esse trecho o leva
      if (m.box !== n.box || f.len - f.ena.sl - f.enb.sl >= 2) return false;   // saiu do cruzamento composto (ali ele cabe parado)
      const h = r[i++]; if (!h || h.en.edge === f) return m === n;             // não se sabe para onde vai: se chega ao meu nó, espero
      from = to.end === 0 ? f.enb : f.ena; to = h.en;
    }
    return false;
  }

  // curva dentro do cruzamento: da faixa em que está (no fim do trecho) até a faixa de destino (no começo do próximo)
  curve(a, e, dir, en, nx) {
    const f = nx.edge;
    a.cv = junctionCurve(e, dir, en, f, nx.dir, nx.en, a.off, a.ol, this.laneOff(f, nx.lane, a.cor && f.nd >= 2 ? this.corOf(a.cl, f, nx.lane) : -1, a), nx.ra, nx.rb);
    a.cv.vc = nx.vc; a.cvsd = nx.sd || 0;                 // a seta continua dentro da curva
    a.cv.cov = nodeCov(dir > 0 ? e.nb : e.na, a.cv.tot + 8);   // o piso do cruzamento (SUPERFÍCIE DO ASFALTO)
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
        const w = (d > 1000 ? (1000 / d) ** 2 : 1) * (e.len / 1000) * (e.ow ? e.eff : e.lanes) * V_DENS[e.cls] * (e.cls === BUSWAY ? fb : f);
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
    if (GR.size > 20000) GR.clear(); else for (const c of GR.values()) c.length = 0;
    for (const l of [this.list, L.trains ? L.trains.agents : null]) if (l) for (const a of l) { if (!a.has) continue; const key = Math.floor(a.x / 16) * 8192 + Math.floor(a.z / 16); let c = GR.get(key); if (!c) GR.set(key, (c = [])); c.push(a); }

    // ---- cada veículo
    for (let i = this.list.length - 1; i >= 0; i--) {
      const a = this.list[i]; let e = a.edge;
      if (a.lost) continue; // o escolhido, sem rua debaixo dele: parado até a rede voltar (reseat)
      // MODO LIVRE (opção "Direção totalmente livre"): o dirigido sai do trilho e anda pela física dele (freeStep).
      // Desligada a opção, ou largado o volante, volta para a rua assim que estiver sobre uma (freeOff); fora dela fica parado ali.
      if (a.drv && TP.driveGTA && !a.fr) this.freeOn(a);
      if (a.fr) {
        if (!(a.drv && TP.driveGTA) && (a.fr.rt -= dt) <= 0) { a.fr.rt = 0.4; if (this.freeOff(a)) continue; }
        // em passos de no máximo 1/60 s: um passo longo (página ocupada) viraria um trecho reto seguido de um giro seco —
        // um polígono em vez do arco —, e o carro "pularia de lado" ao esterçar muito
        for (let r = dt; r > 1e-6; r -= 1 / 60) this.freeStep(a, a.drv, Math.min(r, 1 / 60), GR);
        const fx = a.x - focus.x, fz = a.z - focus.z;
        if (a !== this.sel && fx * fx + fz * fz > (TP.radius + 140) ** 2 && !frustum.containsPoint(a.x, a.y + 1, a.z)) this.remove(a);
        continue;
      }
      if (a.trip && a.has) this.tripStep(a, dt);
      const dv = a.drv;                                                       // dirigido pelo usuário (MODO DIRIGIR)
      if (dv && dv.re && !a.cv) { dv.re = false; this.release(a); a.route.length = 0; a.rEnd = false; }   // a seta mudou: escolhe o caminho de novo
      // TRÂNSITO PARADO HÁ TEMPO: o motorista muda de ideia. Se o cruzamento à frente tem outra saída, escolhe de
      // novo, fugindo da que não anda (e das que também têm fila); a troca de faixa para a nova saída vem depois,
      // pela regra normal. Sem alternativa (via sem saídas), continua na fila.
      if (a.jam > TP.react && !a.trip && !dv && !a.cv && !a.dying && a.route.length && now >= (a.reT || 0)) {
        a.reT = now + TP.react * (0.6 + 0.6 * rnd());
        const old = a.route[0], h = this.pick(a, e, a.dir, a.lane, e.len - a.s < 50, old.edge);
        if (h && h.edge !== old.edge) { this.release(a); a.route.length = 0; a.route.push(h); a.rEnd = false; a.replan = false; a.jam = 0; }
      }
      if (!a.rEnd && this.horizon(a)) this.plan(a);
      const nx = a.route[0], n = a.dir > 0 ? e.nb : e.na, en = a.dir > 0 ? e.enb : e.ena, rem = e.len - a.s, zr = Math.min(nx ? nx.ra : en.sd, e.len * 0.45);
      if (nx && nx.st && nx.m.need < 0 && nx.tl == null) nx.lane = exitLane(e, a.lane, nx.m, R.side);   // em frente: segue na faixa que está à sua frente
      // OPÇÕES DO MODO DIRIGIR (painel "Modo dirigir", só para o veículo dirigido): fast = acima do limite da via (o teto
      // é a velocidade do veículo); red = passa no vermelho (o sinal não segura, quem atravessa ainda segura); free =
      // direção livre: nada freia sozinho — nem o veículo da frente, nem cruzamento, nem curva; só o choque para o carro
      const fast = !!(dv && TP.driveFast), red = !!(dv && TP.driveRed), free = !!(dv && TP.driveFree);
      let vmax = fast ? vTop(a) : R.ms[e.cls] * a.fac * TP.speed;
      if (e.ramp && !fast) vmax = Math.min(vmax, 12.5);
      if (a.trip && !dv) { const t = a.trip; if (t.done) vmax = 0; else if (t.off < 40) vmax = Math.min(vmax, Math.sqrt(3 * Math.max(0, t.tot - t.s - 8)) + 1.5); } // viagem: freia para parar no destino
      if (a.vl < vmax && !free) vmax = a.vl;                                // curva do próprio eixo
      if (a.cv && a.cv.vc < vmax && !free) vmax = a.cv.vc * TP.speed;                // dentro da curva do nó: a velocidade que o raio permite
      // ---- o que há à frente: veículo na mesma faixa (neste trecho ou nos próximos do caminho), retenção, sinal
      let gap = Infinity, vl = 0, why = 0; const q = e.q[a.di]; let lead = null; a.blk = 0;
      for (let j = a.qi - 1; j >= 0 && j >= a.qi - 16; j--) { const b = q[j]; if ((a.ov || b.ov) && Math.abs(a.off - b.off) > (a.T.W + b.T.W) / 2 + 0.3) continue;   // ultrapassando pela contramão: só segura quem está de fato na frente   // 16: numa via de 3 faixas cheia (e motos no corredor) há muita gente ao lado de um ônibus antes de chegar nele
        // mesma faixa — ou faixa vizinha que vai afunilar na mesma faixa do próximo trecho (um de cada vez)
        // no meio de uma troca de faixa, o da faixa antiga só segura enquanto os dois ainda se sobrepõem de lado
        const out = a.laneOld >= 0 && !a.cor && !b.cor && b.laneOld < 0 && b.lane === a.laneOld && b.lane !== a.lane && Math.abs(a.off - b.off) > (a.T.W + b.T.W) / 2 + 0.2;
        if ((this.conflict(a, b) && !out) || (nx && rem < 45 && !a.cor && !b.cor && b.route[0] && b.route[0].edge === nx.edge && b.route[0].lane === nx.lane) ||
            (a.cor && !b.cor && rem < 35 && b.v > 2 && (b.lane === a.cl || b.lane === a.cl + 1))) { gap = b.s - b.L / 2 - a.s - a.L / 2; vl = b.v; a.blk = 1; lead = b; break; }   // perto do cruzamento a moto do corredor não passa carro andando (fila parada, vai até a retenção); o carro nunca espera por ela
      }
      // ULTRAPASSAGEM PELA CONTRAMÃO (modo dirigir): quem ultrapassa e quem vem de frente pela mesma faixa se veem e freiam
      if (a.ov) { a.ovG = this.oncoming(a, e); a.ovV = this.onV; const g = a.ovG - a.ovV * 1.5; if (g < gap) { gap = g; vl = 0; a.blk = 4; lead = null; } }
      else { const D = this.drv; if (D && D.ov && D.edge === e && D.dir !== a.dir && a.lane === 0 && !a.cor && e.len - D.s > a.s) { const g = e.len - D.s - a.s - (a.L + D.L) / 2 - D.v * 1.5; if (g < gap) { gap = g; vl = 0; a.blk = 4; lead = null; } } }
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
      if (a.cor) { // corredor: passa pelo trânsito lento com pouca diferença de velocidade; a.corT = há quanto tempo o trânsito ao lado anda
        let vn = Infinity;
        for (let j = a.qi - 1; j >= 0 && j >= a.qi - 10; j--) { const b = q[j]; if (b.s - a.s > 30) break; if (!b.cor && (b.lane === a.cl || b.lane === a.cl + 1) && b.v < vn) vn = b.v; }
        for (let j = a.qi + 1; j < q.length && j <= a.qi + 4; j++) { const b = q[j]; if (a.s - b.s > 5) break; if (!b.cor && (b.lane === a.cl || b.lane === a.cl + 1) && b.v < vn) vn = b.v; }
        if (vn < 5) { vmax = Math.min(vmax, vn + 5.5); a.corT = 0; } else a.corT += dt;
      }
      let full = false; const lone = gap === Infinity;
      if (lone) {
        let d = rem;
        for (let r = 0; r < a.route.length && d < 110 && gap === Infinity; r++) {
          const hp = a.route[r], f = hp.edge, q2 = f.q[hp.dir > 0 ? 0 : 1], cor2 = a.cor && f.nd >= 2;
          for (let j = q2.length - 1; j >= 0 && j >= q2.length - 4; j--) {
            const b = q2[j];
            if (cor2 ? b.cor : !b.cor && (f.nd === 1 || b.lane === hp.lane || b.laneOld === hp.lane)) {
              gap = d + b.s - b.L / 2 - a.L / 2; vl = b.v; a.blk = 2; lead = b;
              if (r === 0 && b.s - b.L / 2 < a.L + 3 && b.v < 1.5) full = true;           // não cabe do outro lado
              break;
            }
          }
          if (gap === Infinity && r + 1 < a.route.length && !red && !free) {                                 // sinal fechado mais adiante
            const n2 = hp.dir > 0 ? f.nb : f.na, e2 = hp.dir > 0 ? f.enb : f.ena;
            if (n2.ctl && e2.ph >= 0 && sigState(n2.ctl, e2.ph, now) === 2) { gap = d + f.len - e2.sl - a.L / 2 + 1.2; vl = 0; a.blk = 3; lead = null; why = 2; }
          }
          d += f.len;
        }
      }
      // A RETENÇÃO VALE PARA QUEM É O PRIMEIRO ATÉ ELA: sem ninguém à frente, ou com o da frente já além da linha
      // (ele passou no verde e ainda está sobre o cruzamento — quem vem atrás não passa de carona no vermelho)
      const dist = e.len - en.sl - a.L / 2 - a.s;
      let kc = false;
      // NÃO FECHAR O CRUZAMENTO: só passa da retenção quem vai caber INTEIRO do outro lado. Uma conta só de espaço:
      //   lugar  = pista livre depois da área do cruzamento, seguindo o meu caminho, até o primeiro OBSTÁCULO: a traseira
      //            do primeiro veículo lento (< 3 m/s) da minha faixa de saída, ou a retenção seguinte onde vou ter de
      //            parar (sinal que não está verde, PARE). A área dos cruzamentos no caminho não conta como lugar.
      //   fila   = eu + quem chega lá antes de mim: os que andam entre mim e o obstáculo (vão encostar nele), e os que
      //            vão para a mesma faixa — à minha frente neste trecho, ou já dentro do cruzamento vindos dos outros braços.
      // Entra se lugar >= fila; sem obstáculo no caminho, entra. Quem está parado dentro do cruzamento na minha faixa
      // também segura: atrás dele eu só aumentaria o bloqueio. Vale com o sinal verde; quem já não consegue frear com
      // conforto segue. Moto no corredor passa. TODOS conferem ao chegar, não só o primeiro até a retenção: quem vem em
      // pelotão só vira o primeiro a poucos metros da linha, já sem distância para frear.
      // QUEM JÁ ESTÁ DENTRO DO CRUZAMENTO SAI DELE (CTB art. 45: a decisão é antes de entrar). O trecho em que estou não
      // me comporta entre a área do nó de trás e a retenção do da frente: estou sobre um cruzamento composto. Aqui só
      // paro por conflito de verdade (veículo à frente, quem está atravessando, preferência) — nunca por falta de
      // lugar lá adiante: parado no miolo eu fecharia o próprio cruzamento que a regra quer livre.
      const en0 = a.dir > 0 ? e.ena : e.enb, inside = (a.dir > 0 ? e.na : e.nb).ve >= 3 && n.ve >= 3 && e.len - en.sl - 0.5 * en0.sd < a.L + 1;
      if (TP.keepClear && !free && nx && n.ve >= 3 && !inside && !a.cor && dist > -1 && dist < 45 && dist > (a.v * a.v) / 7 - 1) {
        const f0 = nx.edge, toMe = (c) => { const h = c.route[0]; return h && h.edge === f0 && !c.cor && (f0.nd === 1 || h.lane === nx.lane); };
        const sp = 2.2 * TP.gap + 0.8;                                                      // vão de fila parada, com folga
        let need = a.L + sp, room = 0, obst = false;
        for (let i = a.qi - 1; i >= 0 && i >= a.qi - 12 && !obst; i--) {                      // à minha frente neste trecho: passam antes de mim
          const c = q[i]; if (c.cor) continue;
          if (c.v < 1.5 && c.s + c.L / 2 > e.len - en.sl + 1 && (e.nd === 1 || c.lane === a.lane || c.laneOld === a.lane)) obst = true;
          else if (toMe(c)) need += c.L + sp;
        }
        if (!obst) {
          for (const o of n.e) {                                                              // dos outros braços, já dentro do cruzamento
            if (o === en || !o.arr) continue;
            const qo = o.edge.q[o.end === 0 ? 1 : 0], lim = o.edge.len - (o.sl || 0) + 1;
            for (let i = 0; i < qo.length && i < 4; i++) { const c = qo[i]; if (c.s + c.L / 2 < lim) break; if (toMe(c)) need += c.L + sp; }
          }
          for (let r = 0, box = true; r < a.route.length && !obst && room - need < 60; r++) {
            const hp = a.route[r]; if (!hp) break;
            const f = hp.edge, fw = hp.dir > 0, qf = f.q[fw ? 0 : 1], n2 = fw ? f.nb : f.na, e2 = fw ? f.enb : f.ena;
            const s0 = box ? Math.max(hp.rb || 0, hp.en.sl || 0) : 0, s1 = n2.ve >= 3 ? f.len - (e2.sl || 0) : f.len;
            let end = s1;
            for (let j = qf.length - 1; j >= 0 && j >= qf.length - 12; j--) {
              const b = qf[j];
              if (b.cor || !(f.nd === 1 || b.lane === hp.lane || b.laneOld === hp.lane)) continue;
              if (b.v < 3) { end = Math.min(s1, b.s - b.L / 2); obst = true; break; }
              need += b.L + sp;
            }
            if (!obst && n2.ve >= 3 && a.route[r + 1]) {
              // PARE adiante: só é motivo para esperar se esperar resolve. Se nem com a pista VAZIA eu caibo antes dele
              // (veículo longo, trecho curto), vou parar lá de qualquer jeito, agora ou depois: sigo. "Caber" é a MESMA
              // conta do lugar exigido lá embaixo (eu + o vão de fila): com outra folga aqui, um trecho entre as duas
              // medidas segurava o veículo para sempre diante de uma pista vazia.
              if (e2.stop === 1) { if (room + (s1 - s0 >= a.L + 1 ? s1 - s0 : 0) >= a.L + sp) obst = true; else break; }
              else if (!red && n2.ctl && e2.ph >= 0 && sigState(n2.ctl, e2.ph, now) !== 0) obst = true;
            }
            if (end - s0 >= a.L + 1) room += end - s0;                                        // pedaço em que eu não caibo não é lugar
            box = n2.ve >= 3;
          }
          obst = obst && room < need;
        }
        if (obst) { kc = true; this.kept++; if (a.hold === n) this.release(a); }
      }
      if (free) { if (!nx && !n.open && n.e.length === 1) vmax = Math.min(vmax, Math.sqrt(9 + 3 * Math.max(0, rem - 4))); }   // livre: só o fim da rua sem saída (é parede)
      else if (lone || gap > dist + 1.2) {
        // NÃO PARAR SOBRE O CRUZAMENTO: se o próximo trecho é curto demais para o veículo caber antes da retenção do
        // nó seguinte (ilha, canteiro, cruzamentos colados), os dois nós são UM cruzamento só — só entra quem consegue
        // sair do outro lado: sem fila parada depois dele e sem ter de dar a vez (ou sinal fechado) no segundo nó.
        if (nx && n.ve >= 3 && !inside && dist < 40 && a.hold !== n) for (let r = 0; r < a.route.length - 1 && !full; r++) {
          const hp = a.route[r], h2 = a.route[r + 1]; if (!h2) break;
          const f = hp.edge, n2 = hp.dir > 0 ? f.nb : f.na, e2 = hp.dir > 0 ? f.enb : f.ena;
          if (n2.ve < 3 || f.len - e2.sl - 0.5 * hp.en.sd >= a.L + 1) break;
          const q3 = h2.edge.q[h2.dir > 0 ? 0 : 1], b = q3[q3.length - 1];
          if (b && b.v < 1.5 && b.s - b.L / 2 < a.L + 3 && (h2.edge.nd === 1 || b.lane === h2.lane)) full = true;
          else if (this.mustStop(a, n2, e2, h2, 0, now, -1, true)) full = true;
        }
        if (kc) full = true;
        // a reserva do cruzamento (feita de longe, no verde) não dispensa o sinal: fechou e ainda dá para parar, solta e para
        if (!red && a.hold === n && n.ctl && en.ph >= 0 && dist > (a.v * a.v) / 7 && sigState(n.ctl, en.ph, now) !== 0) this.release(a);
        if (nx && dist > -1 && dist < 110 && a.hold !== n) {
          // sem lugar do outro lado E sinal fechado: está parado no sinal (não conta como preso no trânsito)
          const st = full && n.ve >= 3 ? (!red && n.ctl && en.ph >= 0 && sigState(n.ctl, en.ph, now) === 2 ? 2 : 1) : this.mustStop(a, n, en, nx, dist, now);
          if (st) { why = st; if (dist + 1.2 < gap) { gap = dist + 1.2; vl = 0; a.blk = full ? 5 : 3 + st * 3; } }
        }
        if (en.fy && dist > -1 && dist < 110) {                                 // alça: dá a preferência antes de entrar na faixa da pista, trechos antes do nó
          const fy = en.fy, hp = a.route[fy.k], pv = a.route[fy.k - 1];
          if (hp && pv && pv.edge === fy.en.edge && this.mustStop(a, fy.n, fy.en, hp, dist, now, fy.d - fy.en.edge.len) && dist + 1.2 < gap) { why = 1; gap = dist + 1.2; vl = 0; a.blk = 6; }
        }
        if (nx && nx.vc * TP.speed < vmax) { const vt = nx.vc * TP.speed; vmax = Math.min(vmax, Math.sqrt(vt * vt + 3.2 * Math.max(0, rem - zr))); }   // chega à curva do nó na velocidade dela
        if (nx && !fast) { let vn = R.ms[nx.edge.cls] * a.fac * TP.speed; if (nx.edge.ramp) vn = Math.min(vn, 12.5); if (vn < vmax) vmax = Math.min(vmax, Math.sqrt(vn * vn + 3 * rem)); } // próximo trecho mais lento: freia antes
        if (!nx && !n.open && n.e.length === 1) vmax = Math.min(vmax, Math.sqrt(9 + 3 * Math.max(0, rem - 4)));
      }
      // qualquer outro veículo (de outro trecho ou sentido) dentro do corredor logo à frente: trata como o da frente
      if (a.has) {
        const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw), gx = Math.floor(a.x / 16), gz = Math.floor(a.z / 16), reach = 2.5 + a.v * 0.6;
        for (let ix = gx - 1; ix <= gx + 1; ix++) for (let iz = gz - 1; iz <= gz + 1; iz++) {
          const cell = GR.get(ix * 8192 + iz); if (!cell) continue;
          for (const b of cell) {
            if (b === a || !b.alive || (b.edge === e && b.dir === a.dir && !b.fr) || Math.abs(b.y - a.y) > 2.5) continue;
            if (en.mg && !b.cv && !b.fr && (b.dir > 0 ? b.edge.nb : b.edge.na) === n && b.edge.len - b.s > rem && en.mg.some((m) => m.o.edge === b.edge)) continue; // no zíper ele vem atrás de mim
            const dx = b.x - a.x, dz = b.z - a.z, fw = dx * fx + dz * fz; if (fw <= 0) continue;
            const bx = Math.sin(b.yaw), bz = Math.cos(b.yaw), co = fx * bx + fz * bz, ho = co < -0.7; if (ho && !a.ov && !b.ov && !b.fr) continue;       // vindo de frente: cada um na sua mão — a não ser quem ultrapassa pela contramão
            const ac = Math.abs(co), as = Math.sqrt(1 - ac * ac), hb = ac * b.L / 2 + as * b.T.W / 2, wb = as * b.L / 2 + ac * b.T.W / 2;
            const g2 = fw - hb - a.L / 2;
            if (g2 > (ho ? reach + b.v * 1.5 : reach) || g2 < -1.2 || Math.abs(dx * fz - dz * fx) > a.T.W / 2 + wb + 0.25) continue;
            // os dois se veem à frente (caminhos que se juntam): segue quem está mais adiantado
            const bf = -(dx * bx + dz * bz);
            if (!ho && !b.fr && bf > 0 && Math.abs(dx * bz - dz * bx) < b.T.W / 2 + as * a.L / 2 + ac * a.T.W / 2 + 0.25 && (fw < bf || (fw === bf && a.gi < b.gi))) continue;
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
        else if (TP.busStops && net.nStops) {
          // PONTOS DO MAPA: para no próximo ponto do seu sentido neste trecho (antes da retenção), se ainda dá para frear
          // com conforto ao avistá-lo; o último em que parou (a.lsx, a.lsz) não vale de novo
          let d = Infinity, st = null;
          if (e.stops) for (const p of e.stops) {
            if (p.dir !== a.dir || (p.x === a.lsx && p.z === a.lsz)) continue;
            const sp = a.dir > 0 ? p.u : e.len - p.u, x = sp - a.s;
            if (x > -1 && x < d && sp < e.len - en.sl - 2) { d = x; st = p; }
          }
          if (st && d < 70) {
            if (a.aim !== st && d < a.v * a.v / 5 + 2) { a.lsx = st.x; a.lsz = st.z; }   // em cima da hora: passa direto
            else { a.aim = st; vmax = Math.min(vmax, Math.sqrt(2.4 * Math.max(0, d))); if (d < 0.8 && a.v < 0.5) { a.dwell = 9 + rnd() * 9; a.lsx = st.x; a.lsz = st.z; a.aim = null; this.busStops++; } }
          }
        }
        else if (TP.busStops && a.bus < 40 && e.rank <= 4 && !e.kind && rem > en.sl + 25) { vmax = Math.min(vmax, Math.sqrt(2.4 * Math.max(0, a.bus))); if (a.bus < 0.6 && a.v < 0.5) a.dwell = 9 + rnd() * 9; }
      }
      // ---- velocidade: distância segura do que está à frente; nunca avança mais do que o espaço livre
      let vt = vmax;
      if (kc) { const g = dist + 1.2 - 2.2 * TP.gap; vt = Math.min(vt, stopV(g, KST / TP.gap, 0)); }   // não cabe do outro lado: freia para a retenção desde já, mesmo atrás de quem ainda vai passar
      if (gap < Infinity && !free) { const g = gap - (a.pullT > now && a.blk === 1 ? a.pullG : (a.T.moto && !(lead && lead.T && !lead.T.moto) ? 1.6 : 2.2) * TP.gap); vt = Math.min(vt, stopV(g, KST / TP.gap, lead && !dv ? leadSeen(a, lead, vl, dt) : vl)); }
      if (dv) vt = this.driveSpeed(a, dv, vt, vmax, dt, rem, zr, en, free);
      let ds;
      if (dv && (dv.rev || this.driveGear(a, dv, dt))) {
        // MARCHA RÉ (só o dirigido): anda para trás pelo trilho; a.v fica 0 e a velocidade de ré é dv.rv
        a.v = 0; ds = -this.driveBack(a, dv, dt, GR); a.s += ds;
        if (a.s < 0.01) { e = this.backEdge(a, e); if (a.s < 0.01) a.s = 0.01; }
        if (a.cv && a.cv.from === e && e.len - a.s > a.cv.ra) a.cv = null;           // voltou para antes do início da curva do nó
      } else {
        a.v = dv ? Math.max(0, a.v + Math.min(a.T.acc * TP.accel * dt, Math.max(-9 * dt, vt - a.v))) : footStep(a, vt, dt);
        ds = a.v * dt;
        if (gap < Infinity) { const lim = Math.max(0, gap - 0.6); if (ds > lim) { ds = lim; a.v = ds / dt; } }
        a.s += ds; a.od = (a.od || 0) + ds; if (a.bus > 0 && a.dwell <= 0) a.bus -= ds;
      }
      a.gl = lead;                                                            // quem me segura (ver IMPASSE em mustStop e a roda travada na grade de segurança)
      a.sig = why === 2 && a.blk !== 4 ? true : !!(lead && lead.sig && lead.v < 0.4);   // parado por sinal fechado (ou na fila de quem está)
      if (a.v < 0.4 && !a.sig && a.dwell <= 0 && !(dv && dv.thr <= 0)) a.wt += dt; else if (a.v > 2) a.wt = 0;   // parado porque o motorista quis não é espera
      if (a.wt > TP.patience && !a.dying) a.dying = true;
      if (a.v < 2 && !a.sig && a.dwell <= 0) a.jam = (a.jam || 0) + dt; else if (a.v > 5) a.jam = 0;   // parado ou se arrastando (fora do sinal)

      // ---- faixa: vai para a faixa da próxima conversão (caminhão e ônibus, para a de fora); travado, tenta a do lado
      let to = this.laneOff(e, a.lane, a.cor ? a.cl : -1, a);
      if (a.ov) { if (dv && dv.ovt) to = -laneOffset(e, 0, false, 0, R.side); else if (Math.abs(to - a.off) < 0.45) a.ov = false; }   // ultrapassando: a faixa de dentro da contramão; de volta à sua, acabou
      if (dv) { if (dv.lane === a.lane || dv.lane >= e.nd) dv.lane = -1; if (a.ov) this.driveOvt(a, dv, e, q, rem, en); }
      if (a.laneOld >= 0 && Math.abs(to - a.off) < 0.45) a.laneOld = -1;
      if (!a.cor && e.nd > 1 && a.laneOld < 0 && !a.cv) {
        // FILA COM FAIXA LIVRE AO LADO. Quem segue em frente não fica preso numa fila se a faixa vizinha anda: sai
        // dela — chegando à fila ou já parado nela. Quem vai virar tem de estar na faixa da conversão e fica na
        // fila dos que viram como ele; só contorna (`byp`) uma fila que NÃO é dessa conversão, com distância de
        // sobra para voltar à faixa. Caminhão e ônibus ficam na faixa de fora.
        if (a.byp && rem < en.sl + 70) a.byp = false;
        const need = nx ? nx.need : -1;
        let want = dv ? (need >= 0 ? need : dv.lane) : need >= 0 ? (a.byp ? -1 : need) : nx && nx.pre >= 0 ? nx.pre : a.heavy ? e.nd - 1 : -1;   // dirigido: a faixa da conversão, senão a que o motorista pediu
        // ANTECIPA: segue em frente para um trecho curto que acaba numa conversão de faixa certa — a troca é feita já
        // aqui, para a faixa daqui que dá de frente para aquela (no trecho curto não haveria espaço para ela sem pressa)
        const h2 = a.route[1];
        if (!dv && need < 0 && nx && nx.st && nx.tl == null && nx.pre < 0 && h2 && h2.need >= 0 && nx.edge.len < 60 + 5 * a.v)
          for (let l = 0; l < e.nd; l++) if (exitLane(e, l, nx.m, R.side) === h2.need) { want = l; break; }
        if (rem > en.sl + 10) {
          let nl = -1, disc = false;
          if (want >= 0 && want !== a.lane) nl = a.lane + Math.sign(want - a.lane);
          else if (!dv && TP.laneChange && a.dwell <= 0 && (a.lcT -= dt) <= 0 && (a.wt > Math.min(2.5, TP.react * 0.3) || (vt < vmax * 0.7 && gap < 45)) &&
              (want < 0 || (!a.heavy && a.blk === 1 && lead && rem > en.sl + 150 && !(lead.route[0] && lead.route[0].edge === nx.edge)))) {
            a.lcT = 0.5 + 0.5 * rnd(); disc = true;
            let best = Math.min(gap, 200) + (a.v < 3 ? 12 : 20);                            // só vale se a outra faixa tiver bem mais espaço (parado: dois carros de vantagem)
            for (let c = a.lane - 1; c <= a.lane + 1; c += 2) {
              if (c < 0 || c >= e.nd) continue;
              let fd = Math.min(200, rem - en.sl);
              for (const b of q) if (b !== a && !b.cor && (b.lane === c || b.laneOld === c) && b.s > a.s) fd = Math.min(fd, b.s - a.s - (a.L + b.L) / 2);
              if (fd > best) { best = fd; nl = c; }
            }
          }
          if (nl >= 0) {
            // espaço à frente para a manobra: devagar, o carro esterça forte e precisa só do bastante para a frente dele
            // passar ao lado do veículo da frente (larguras ÷ inclinação máxima do caminho); depressa, 12 m
            const dl = this.laneOff(e, nl, -1, a) - this.laneOff(e, a.lane, -1, a), clr = (a.T.W + (lead?.T?.W ?? 1.9)) / 2 + 0.2;
            const room = Math.max((1.6 + (a.T.moto ? 0 : 0.6)) * TP.gap + 1.2 + lcLen(a, dl, a.v, Infinity) * lcFrac(Math.min(1, clr / Math.max(0.1, Math.abs(dl)))), Math.min(12, 4 + a.v));
            if (gap > room) {
              // na faixa de destino: ninguém ao lado, e quem vem atrás tem de conseguir frear sem susto (mais folga quanto mais depressa ele vem em relação a mim)
              let free = true;
              for (const b of q) if (b !== a && (b.cor ? Math.min(nl, a.lane) === b.cl : b.lane === nl || b.laneOld === nl) && b.s - a.s > -(8 + b.v * 1.2 + Math.max(0, b.v - a.v) * 1.5) - b.L / 2 && b.s - a.s < 8 + a.v * 1.2 + b.L / 2) { free = false; break; }
              if (free) { a.laneOld = a.lane; a.lane = nl; a.wt = 0; a.pullT = 0; this.laneChanges++; if (disc) { a.lcT = 6 + 4 * rnd(); if (need >= 0) a.byp = true; } }   // trocou por vontade: fica um tempo na faixa nova, sem zigue-zague
            } else if (a.blk === 1 && lead) { a.pullT = now + 2.5; a.pullG = room + 0.3; if (disc) a.lcT = 0.3; }   // colado no da frente: não avança até ele abrir o espaço da manobra
          }
        } else if (need >= 0 && need !== a.lane && rem > zr && !a.replan) {
          // chegou ao cruzamento na faixa errada: não vira dali; refaz o caminho com o que essa faixa permite
          a.replan = true; a.route.length = 0; a.rEnd = false; this.release(a);
        }
      }
      if (a.T.moto && a.laneOld < 0 && !a.cv && a.dwell <= 0) {
        if (a.cor) {
          // O TRÂNSITO VOLTOU A ANDAR (ou a conversão está chegando): a moto volta para uma das duas faixas do corredor,
          // do lado em que já está — a da conversão, se for uma delas; senão a mais perto dela
          const need = nx ? nx.need : -1;
          if (a.corT > 1.2 || (need >= 0 && rem < en.sl + 80)) {
            const c0 = need >= 0 ? (need <= a.cl ? a.cl : a.cl + 1) : a.lane === a.cl || a.lane === a.cl + 1 ? a.lane : a.cl;
            for (let t = 0; t < 2; t++) {
              const nl = t ? 2 * a.cl + 1 - c0 : c0; let free = true;
              for (const b of q) if (b !== a && !b.cor && (b.lane === nl || b.laneOld === nl) && b.s - a.s > -(4 + Math.max(0, b.v - a.v) * 1.5) - b.L / 2 && b.s - a.s < 4 + a.v * 0.8 + b.L / 2) { free = false; break; }
              if (free) { a.cor = false; a.lane = nl; a.mo = (nl === a.cl ? 1 : -1) * Math.abs(a.mo); a.corT = 0; a.lcT = 3 + 2 * rnd(); break; }
            }
          }
        } else if (a.blk === 1 && lead && lead.T && !lead.cor && (a.moT -= dt) <= 0) {
          a.moT = 0.4;
          // DIVIDIR A FAIXA: atrás de outra moto, passa para o lado livre da faixa e emparelha
          let done = false;
          if (lead.T.moto && lead.lane === a.lane && lead.laneOld < 0 && lead.mo * a.mo > 0 && gap < 12) {
            let ok = true; const d1 = lead.s - a.s + 4;
            for (const b of q) if (b !== a && !b.cor && (b.lane === a.lane || b.laneOld === a.lane) && !(b.T.moto && b.mo * a.mo > 0 && b.laneOld < 0) && b.s - a.s > -4 && b.s - a.s < d1) { ok = false; break; }
            if (ok) { a.mo = -a.mo; a.moT = 3; done = true; }
          }
          // TRÂNSITO PARADO: fila na sua faixa e também na do lado (senão trocava de faixa) — entra no corredor entre as duas
          if (!done && e.nd > 1 && rem > en.sl + 40 && lead.v < 2.5 && a.v < 6 && gap < 14) {
            const c0 = a.mo > 0 ? a.lane : a.lane - 1;
            for (let t = 0; t < 2; t++) {
              const c = t ? 2 * a.lane - 1 - c0 : c0, o = c === a.lane ? a.lane + 1 : a.lane - 1;   // corredor c, entre a minha faixa e a faixa o
              if (c < 0 || c > e.nd - 2) continue;
              let jam = false, free = true;
              for (const b of q) {
                if (b === a) continue; const d = b.s - a.s;
                if (b.cor) { if (b.cl === c && d > -(6 + b.v * 1.2) && d < 5) { free = false; break; } }
                else if (b.lane === o || b.laneOld === o) { if (d > -3 && d < 25 && b.v < 2.5) jam = true; if (b.laneOld >= 0 && b.lane + b.laneOld === 2 * c + 1 && d > -6 && d < 12) { free = false; break; } }
              }
              if (free && jam) { a.cor = true; a.cl = c; a.laneOld = a.lane; a.corT = 0; a.pullT = 0; a.wt = 0; this.corIn++; break; }
            }
          }
        }
      }
      // ---- passagem para o próximo trecho
      if (a.s >= e.len) {
        if (!nx || nx.edge.dead) {
          const keep = a === this.sel; // o escolhido não some no fim da rede: espera ali o mapa que vem carregando (life.js: routeHot)
          if (!nx && e.ow === 0 && a.has && !n.open && (keep || n.e.length === 1)) { // rua sem saída: retorno
            this.unq(a); a.dir = -a.dir; a.di = 1 - a.di; a.s = 0.01; a.k = a.dir > 0 ? 0 : e.n - 2; e.q[a.di].push(a); a.qi = e.q[a.di].length - 1;
            a.route.length = 0; a.prev.length = 0; a.tp = null; a.rEnd = false; a.slowT = 3; a.laneOld = -1; a.off = this.laneOff(e, a.lane, a.cor ? a.cl : -1, a); a.ol = 0;
            const rb = Math.min(7, e.len * 0.4), p = sample(e, a.dir > 0 ? rb : e.len - rb, a), tx = p.tx * a.dir, tz = p.tz * a.dir, x3 = p.x - tz * a.off * p.sc, z3 = p.z + tx * a.off * p.sc;
            const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw), k = Math.max(4.5, bezK(sy, cy, tx, tz, Math.hypot(x3 - a.x, z3 - a.z)));
            a.cv = bezPrep({ x0: a.x, z0: a.z, x1: a.x + sy * k, z1: a.z + cy * k, x2: x3 - tx * k, z2: z3 - tz * k, x3, z3, y0: a.y, y3: surfY(e, p, a.dir * a.off * p.sc), ra: 0, tot: rb, from: null, to: e });
          } else if (keep) { a.s = e.len - 0.01; a.v = 0; }
          else { this.remove(a); continue; }
        } else {
          if (!a.cv || a.cv.to !== nx.edge || a.cv.from !== e) this.curve(a, e, a.dir, en, nx);
          this.unq(a); a.route.shift();
          a.prev.push({ edge: e, dir: a.dir, off: a.off }); if (a.prev.length > 12) a.prev.shift();
          if (a.cor) { a.cor = nx.edge.nd >= 2; if (a.cor) a.cl = this.corOf(a.cl, nx.edge, nx.lane); }
          a.s -= e.len; a.edge = e = nx.edge; a.dir = nx.dir; a.di = nx.dir > 0 ? 0 : 1; a.lane = nx.lane; a.laneOld = -1; a.k = nx.dir > 0 ? 0 : e.n - 2;
          a.stopped = false; a.replan = false; a.byp = false; a.off = this.laneOff(e, a.lane, a.cor ? a.cl : -1, a); a.ol = 0; if (nx.turn > 0.5) a.slowT = 1.2;
          if (a.ov) { a.ov = false; if (dv) { dv.ovt = false; dv.back = false; } }   // entrou no cruzamento na contramão: a curva do nó já o leva para a sua mão
          if (dv) { dv.lane = -1; if (nx.int) { dv.turn = 0; dv.opt = 0; dv.n = 0; dv.opts = null; } }   // conversão feita: a seta apaga
          if (a.s > e.len - 0.1) a.s = e.len - 0.1;
          e.q[a.di].push(a); a.qi = e.q[a.di].length - 1; this.busy.add(e);
        }
      } else if (nx && !a.cv && ds > 0 && rem - ds <= zr) this.curve(a, e, a.dir, en, nx);

      // ---- posição: na faixa, ou na curva do cruzamento
      const p = sample(e, a.dir > 0 ? a.s : e.len - a.s, a), cv = a.cv;
      a.vl = p.vl;
      let X, Z, Y = p.y, G = p.g * a.dir, u = -1, rest = null, crT = a.cr || 0;
      if (cv) {
        if (e === cv.from) u = Math.max(0, (cv.ra - (e.len - a.s)) / cv.tot); else if (e === cv.to) u = (cv.ra + a.s) / cv.tot;
        if (u < 0 || u >= 1) { a.cv = null; u = -1; }
      }
      if (u >= 0) {
        const B = bezAt(cv, u); X = B.x; Z = B.z;                       // pelo arco: sem salto de velocidade na entrada e na saída da curva
        Y = cv.y0 + (cv.y3 - cv.y0) * u; G = (cv.y3 - cv.y0) / cv.tot;
        if (cv.c3 !== undefined && !a.T.moto) crT = (cv.c0 ?? cv.c3) + (cv.c3 - (cv.c0 ?? cv.c3)) * u;
        // nas rodas, sobre o piso de verdade do cruzamento (SUPERFÍCIE DO ASFALTO), não na reta entre as duas cotas
        if (a.has) {
          const cov = cv.cov || (cv.cov = [cv.to, 0, cv.to.n - 1]), sh = Math.sin(a.yaw), ch = Math.cos(a.yaw), h2 = (a.T.wb || a.L * 0.6) / 2, w2 = a.T.W * 0.4;
          const yF = topY(cov, X + sh * h2, Z + ch * h2, Y, 1, 0.3), yB = topY(cov, X - sh * h2, Z - ch * h2, Y, 1, 0.3);
          if (yF !== null && yB !== null) { Y = (yF + yB) / 2; G = (yF - yB) / (2 * h2); }
          if (!a.T.moto) { const yl = topY(cov, X + ch * w2, Z - sh * w2, Y, 1, 0.3), yr = yl === null ? null : topY(cov, X - ch * w2, Z + sh * w2, Y, 1, 0.3); if (yr !== null) crT = (yl - yr) / (2 * w2); }
        }
      } else {
        const tx = p.tx * a.dir, tz = p.tz * a.dir;
        // troca de faixa em S (TROCA DE FAIXA, lcLen): a quíntica de jerk mínimo leva a.off ao alvo pela distância andada
        // (a.od). Só desloca de lado andando para a frente.
        const er = to - a.off;
        a.lc = Math.abs(er) > 0.6 && !a.cor ? Math.sign(er) : 0;            // trocando de faixa (+: para a direita): seta
        if (a.lpD && Math.abs(a.lpE - a.off) > 1e-4) { a.lpD = 0; a.oc = 0; }  // alguém pôs o carro em outro lugar (troca de trecho, volta à rede): começa do zero
        const xo = a.od || 0, cap = nx ? Math.max(0, rem - zr - 0.5) : Infinity;   // termina antes da curva do nó
        if (a.lpD) {
          const x = xo - a.lpX, dr = a.lpD - x, tg = Math.abs(a.lpT - to) > 1e-3, ve = Math.max(a.v, lcMin(a, 3.5) / lcTau(a, 3.5)), rt = ve / Math.max(0.1, a.lpV);
          if (tg || rt > 1.3 || rt < 0.65) {   // alvo novo, ou a velocidade mudou muito desde o plano (acelerou: alonga; freou: encurta)
            lcAt(a, x);
            const d2 = to - a.off, lim = a.ol * d2 > 1e-6 ? 2.4 * Math.abs(d2) / Math.abs(a.ol) : Infinity;   // alongar a curva com a inclinação que já leva passaria do meio da faixa
            const Dn = Math.max(0.5, Math.min(tg ? lcLen(a, d2, a.v, cap) : dr * rt, lim, tg ? Infinity : Math.max(dr, cap)));
            if (tg || Math.abs(Dn - dr) > 0.15 * dr) lcPlan(a, to, Dn, xo, ve); else a.lpV = ve;
          }
        } else if (Math.abs(er) > 0.01) lcPlan(a, to, lcLen(a, er, a.v, cap), xo, Math.max(a.v, lcMin(a, 3.5) / lcTau(a, 3.5)));
        else { a.off = to; a.ol = 0; a.oc = 0; }
        if (a.lpD) lcAt(a, xo - a.lpX);
        a.lpE = a.off;
        // e ninguém anda num trilho: um vaivém lento de poucos cm pela distância andada (some perto das pontas do trecho,
        // onde a curva do nó assume)
        const wf = a.T.moto || a.drv ? 0 : Math.min(1, a.s / 8, (e.len - a.s) / 8), od = a.od || 0;
        const wo = wf > 0 ? wf * (0.07 * Math.sin(od * 0.045 + a.sid) + 0.035 * Math.sin(od * 0.13 + a.sid * 2.3)) : 0;
        X = p.x - tz * (a.off + wo) * p.sc; Z = p.z + tx * (a.off + wo) * p.sc;      // a faixa tem a largura que a pista tem ali
        const o = a.dir * a.off * p.sc; Y = surfY(e, p, o); rest = o;   // na superfície inclinada da seção, não na cota do eixo
        crT = a.T.moto ? 0 : -a.dir * surfK(e, p, o);
      }
      // ---- direção: o meio do veículo segue a faixa e o eixo de trás vem a reboque, sem escorregar de lado (tratriz).
      // O veículo vira em torno do eixo traseiro, não do próprio centro: ônibus e caminhão fecham a curva por dentro
      // com a traseira e abrem a frente, e só giram andando.
      const ra = a.T.ra, kp = a.T.kp, fresh = !a.has;
      if (fresh) { a.has = true; a.yaw = Math.atan2(p.tx * a.dir, p.tz * a.dir); a.rx = X - Math.sin(a.yaw) * ra; a.rz = Z - Math.cos(a.yaw) * ra; }
      { const hx = X - a.rx, hz = Z - a.rz, hl = Math.hypot(hx, hz);
        if (hl > 1e-4) { a.yaw = Math.atan2(hx, hz); a.rx = X - hx / hl * ra; a.rz = Z - hz / hl * ra; } }
      // CARRETA: duas peças ligadas no pino de engate, que vai à frente do meio do conjunto, sobre o caminho (o rumo do
      // caminho ali, a.ux/uz, é o do próprio movimento). O cavalo aponta para onde o pino anda; a carreta vem a reboque
      // do pino pelos eixos dela (TRAIL m atrás), fechando a curva por dentro e realinhando depois dela.
      if (kp) {
        if (fresh) {
          a.ux = Math.sin(a.yaw); a.uz = Math.cos(a.yaw); a.tyaw = a.lyaw = a.yaw; a.kx = X + a.ux * kp; a.kz = Z + a.uz * kp;
          a.qx = a.kx - a.ux * TRAC; a.qz = a.kz - a.uz * TRAC; a.bx = a.kx - a.ux * TRAIL; a.bz = a.kz - a.uz * TRAIL;
        } else {
          const dx = X - a.x, dz = Z - a.z, dl = Math.hypot(dx, dz);
          if (dl > 1e-4) { const w = Math.min(1, dl * 2); a.ux += (dx / dl - a.ux) * w; a.uz += (dz / dl - a.uz) * w; const ul = Math.hypot(a.ux, a.uz) || 1; a.ux /= ul; a.uz /= ul; }
          a.kx = X + a.ux * kp; a.kz = Z + a.uz * kp;
          let hx = a.kx - a.qx, hz = a.kz - a.qz, hl = Math.hypot(hx, hz);
          if (hl > 1e-4) { a.tyaw = Math.atan2(hx, hz); a.qx = a.kx - hx / hl * TRAC; a.qz = a.kz - hz / hl * TRAC; }
          hx = a.kx - a.bx; hz = a.kz - a.bz; hl = Math.hypot(hx, hz);
          if (hl > 1e-4) { a.lyaw = Math.atan2(hx, hz); a.bx = a.kx - hx / hl * TRAIL; a.bz = a.kz - hz / hl * TRAIL; }
        }
      }
      if (rest !== null && laneRest(e, a.dir, a.s, rest, (a.T.wb || a.L * 0.6) / 2)) { Y = REST.y; G = REST.g; }   // nas rodas (APOIO NAS RODAS)
      // a menos de NODE_R m do nó o piso é o do cruzamento (outras vias se sobrepõem à faixa): o topo, nas rodas
      if (rest !== null && a.has && (a.s < NODE_R || e.len - a.s < NODE_R)) {
        const n = (a.s < NODE_R) === (a.dir > 0) ? e.na : e.nb, cov = n.cov || (n.cov = nodeCov(n, NODE_R + 10));
        const sh = Math.sin(a.yaw), ch = Math.cos(a.yaw), h2 = (a.T.wb || a.L * 0.6) / 2, w2 = a.T.W * 0.4;
        const yF = topY(cov, X + sh * h2, Z + ch * h2, Y + G * h2, 0.6, 0.05), yB = topY(cov, X - sh * h2, Z - ch * h2, Y - G * h2, 0.6, 0.05);
        if (yF !== null && yB !== null) { Y = (yF + yB) / 2; G = (yF - yB) / (2 * h2); }
        if (!a.T.moto) { const yl = topY(cov, X + ch * w2, Z - sh * w2, Y, 0.6, 0.05), yr = yl === null ? null : topY(cov, X - ch * w2, Z + sh * w2, Y, 0.6, 0.05); if (yr !== null) crT = (yl - yr) / (2 * w2); }
      }
      const ka = Math.min(1, dt * 10);   // a reta entre os eixos já é contínua: só alisa a troca para a curva do cruzamento
      a.x = X; a.z = Z; a.y = Y; a.g += (G - a.g) * ka; a.cr = (a.cr || 0) + (crT - (a.cr || 0)) * ka;

      // ---- saída de cena (longe da área viva, ou sobrando para a hora) e entrada/saída suaves
      const dfx = a.x - focus.x, dfz = a.z - focus.z;
      // saiu da área viva: some (fora da vista, na hora; à vista, encolhendo) e libera a vaga para outro nascer lá
      // dentro. Sem isso, com a área toda na tela os veículos se espalham para além do raio e o centro esvazia
      const far = dfx * dfx + dfz * dfz > (TP.radius + 140) ** 2;
      if (!a.dying && a !== this.sel && (far || (extra > 0 && (i & 7) === 0))) { // o escolhido fica, mesmo longe ou sobrando
        if (!frustum.containsPoint(a.x, a.y + 1, a.z)) { if (extra > 0) extra--; this.remove(a); continue; }
        if (far) a.dying = true;
      }
      if (a === this.sel) a.dying = false; // escolhido quando já estava saindo de cena: volta
      if (a.dying) { a.sc -= dt * 2; if (a.sc <= 0) { this.remove(a); continue; } } else if (a.sc < 1) a.sc = Math.min(1, a.sc + dt * 2);
    }

  }

  // matrizes do quadro, por tipo em sequência (os de perto primeiro em cada tipo: `detail` desenha só eles)
  render(out, frustum, cam, dt = 0, night = 0) {
    const lit = night > 0.02 ? TP.litBehind * TP.litBehind : 0;   // à noite: até 140 m, também os veículos fora da vista (a luz deles)
    const M = out.mat, C = out.col, SH = out.sh, V = out.vel, SV = out.shv, SU = out.sus, cnt = out.cnt, rn = this.rn = (this.rn || 0) + 1; let o = 0, si = 0; this.nDraw = this.nNear = 0;
    for (let ti = 0; ti < this.types.length; ti++) {
      const T = this.types[ti], l = T.list, D = this.draw; let nNear = 0, nAll = 0;
      for (let i = 0; i < l.length && o + nAll < MAXV; i++) {
        const a = l[i]; if (!a.has) continue;
        const dx = a.x - cam.x, dy = a.y - cam.y, dz = a.z - cam.z, d2 = dx * dx + dy * dy + dz * dz;
        // folga: a página desenha um quadro depois, com a câmera já um pouco adiante
        // à noite, o veículo fora da vista mas perto (atrás da câmera) também vai: o farol dele já ilumina a cena
        // antes de ele aparecer (VehView.lights), sem acender de repente quando entra no quadro
        if (d2 >= lit && !frustum.intersectsSphere(a.x, a.y + 1, a.z, T.L * 0.75 + 1.5 + 0.06 * Math.sqrt(d2))) continue;
        if (d2 < LOD_NEAR * LOD_NEAR) { D[nAll++] = D[nNear]; D[nNear++] = a; } else D[nAll++] = a;
      }
      for (let i = 0; i < nAll; i++) {
        const a = D[i], k = o + i, m = k * 16;
        // cada peça da carreta sai com origem no pino de engate e a direção dela (a carreta, sem a cor da cabine)
        let yw = a.yaw, px = a.x, py = a.y, pz = a.z;
        if (T.kp) { yw = T.part ? a.lyaw : a.tyaw; px = a.kx; pz = a.kz; py += a.g * T.kp; }
        const sy = Math.sin(yw), cy = Math.cos(yw);
        if (T.part) C[k * 3] = C[k * 3 + 1] = C[k * 3 + 2] = 1; else { C[k * 3] = a.col[0]; C[k * 3 + 1] = a.col[1]; C[k * 3 + 2] = a.col[2]; }
        let fx = sy, fy = a.g, fz = cy; const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
        // eixo +x (esquerda) com a rolagem do caimento da pista (a.cr, m por m), ortogonal à frente
        const hl = Math.hypot(fx, fz) || 1; let xx = fz / hl, xy = a.cr || 0, xz = -fx / hl;
        { const xd = xx * fx + xy * fy + xz * fz; xx -= xd * fx; xy -= xd * fy; xz -= xd * fz; const xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl; }
        const yx = fy * xz - fz * xy, yy = fz * xx - fx * xz, yz = fx * xy - fy * xx, s = a.sc * (2 - a.sc);
        M[m] = xx * s; M[m + 1] = xy * s; M[m + 2] = xz * s; M[m + 3] = 0;
        M[m + 4] = yx * s; M[m + 5] = yy * s; M[m + 6] = yz * s; M[m + 7] = 0;
        M[m + 8] = fx * s; M[m + 9] = fy * s; M[m + 10] = fz * s; M[m + 11] = 0;
        M[m + 12] = px; M[m + 13] = py; M[m + 14] = pz; M[m + 15] = 1;
        // giro do rumo (rad/s) desde o quadro anterior, se o veículo foi desenhado nele: a página adianta em ARCO, não em reta
        let w = 0;
        { const ly = T.part ? a.wy2 : a.wy1, ln = T.part ? a.wn2 : a.wn1;
          if (ly != null && ln === rn - 1 && dt > 0) { let dy = yw - ly; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); if (Math.abs(dy) < 0.8) w = Math.max(-3, Math.min(3, dy / dt)); }
          if (T.part) { a.wy2 = yw; a.wn2 = rn; } else { a.wy1 = yw; a.wn1 = rn; a.wr = w; } }
        V[k * 4] = fx * a.v; V[k * 4 + 1] = fy * a.v; V[k * 4 + 2] = fz * a.v; V[k * 4 + 3] = w;   // velocidade e giro: a página adianta a posição entre um quadro e outro
        if (SU) lightsOf(a, rn, dt, SU, k);                                                // setas e freio (perto e longe)
        if (i >= nNear) { if (SU) SU.fill(0, k * 8, k * 8 + 6); continue; }                 // de longe: carroceria parada
        if (SU) suspend(T.part ? (a.su2 ||= susNew()) : (a.su ||= susNew()), T, rn, dt, yw, px, py, pz, a.g, SU, k);   // rodas e carroceria (só de perto)
        // direção livre: as rodas da frente seguem o volante de verdade, mesmo parado (o ângulo do movimento só vale andando)
        if (SU && a.fr && !T.part) { a.su.st = -a.fr.st; SU[k * 8 + 2] = a.su.st; }
        SV[si * 4] = fx * a.v; SV[si * 4 + 1] = fy * a.v; SV[si * 4 + 2] = fz * a.v; SV[si * 4 + 3] = w;
        if (si >= MAXV) continue;
        const q = si++ * 16, sw = T.W * SH_W * s, sl = (T.sl || T.L) * SH_L * s, so = T.so || 0;
        SH[q] = xx * sw; SH[q + 1] = xy * sw; SH[q + 2] = xz * sw; SH[q + 3] = 0;
        SH[q + 4] = yx; SH[q + 5] = yy; SH[q + 6] = yz; SH[q + 7] = 0;
        SH[q + 8] = fx * sl; SH[q + 9] = fy * sl; SH[q + 10] = fz * sl; SH[q + 11] = 0;
        SH[q + 12] = px + fx * so; SH[q + 13] = py + fy * so + 0.05; SH[q + 14] = pz + fz * so; SH[q + 15] = 1;
      }
      D.length = 0; this.nDraw += nAll; this.nNear += nNear; o += nAll;
      cnt[ti * 2] = nAll; cnt[ti * 2 + 1] = nNear;
    }
    out.nSh = si;
  }
}

// ------------------------------------------------------------------------------------------------ trens e metrôs
// Trilho de superfície ou elevado. A composição nasce, vagão por vagão, onde o trilho começa (emboque de túnel ou
// borda da área viva) e some do mesmo jeito onde ele acaba.
const RAG = { k: 0 }, RP = { x: 0, y: 0, z: 0, tx: 0, tz: 0 };

class Trains {
  constructor(L) { this.L = L; this.list = []; this.agents = []; this.ver = -1; this.nCars = 0; this.n = [0, 0, 0]; }
  dispose() { this.list.length = 0; this.agents.length = 0; }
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
    this.list.push({ sid: ++SID, has: true, hx: x, hy: y, hz: z, tx: x, ty: y, tz: z, fx: p.tx, fz: p.tz, segs, total, T, cls: RAILT[s.e.cls] ? s.e.cls : 10, src: s.e, base: 0, pos, v: T.v * TP.trainSpeed, n, pitch, len: n * pitch,
      col: hexLin(T.pal[(rnd() * T.pal.length) | 0]), ag: [] });
  }
  // ponto do caminho na distância c (desde o começo do primeiro trecho que o trem pisou)
  at(t, c) {
    let o = t.base, sg = t.segs[0];
    for (let i = 0; i < t.segs.length; i++) { sg = t.segs[i]; if (c <= o + sg.e.len || i === t.segs.length - 1) break; o += sg.e.len; }
    const s = Math.min(sg.e.len, Math.max(0, c - o)), p = sample(sg.e, sg.dir > 0 ? s : sg.e.len - s, RAG);
    RP.x = p.x; RP.y = p.y; RP.z = p.z; RP.tx = p.tx * sg.dir; RP.tz = p.tz * sg.dir;
    return RP;
  }

  update(dt, frustum, out) {   // out: só no último passo do quadro (as matrizes)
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
    const N = this.n; N[0] = N[1] = N[2] = 0;
    for (const t of list) {
      const ci = RAIL_KEYS.indexOf(t.cls), T = t.T, bo = T.L * 0.32, end = t.base + t.total;
      for (let c = 0; c < t.n; c++) {
        const mid = t.pos - (c + 0.5) * t.pitch;
        if (mid + bo > end || mid - bo < t.base) continue;                    // ainda não saiu do túnel / já entrou
        let p = this.at(t, mid + bo); const ax = p.x, ay = p.y, az = p.z;
        p = this.at(t, mid - bo);
        const x = (ax + p.x) / 2, y = (ay + p.y) / 2 + 0.14, z = (az + p.z) / 2;
        let fx = ax - p.x, fy = ay - p.y, fz = az - p.z; const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
        let a = t.ag[c]; if (!a) a = t.ag[c] = { alive: true, has: true, edge: null, dir: 0, cv: true, L: T.L, T: { W: T.W }, v: 0, x: 0, y: 0, z: 0, yaw: 0 };
        a.x = x; a.y = y - 0.14; a.z = z; a.yaw = Math.atan2(fx, fz); a.v = t.v; AG[na++] = a;   // os carros enxergam o vagão na passagem em nível
        if (!out || N[ci] >= MAXC || !frustum.intersectsSphere(x, y + 2, z, T.L * 0.6 + 10)) continue;
        const M = out.tmat, C = out.tcol, k = ci * MAXC + N[ci]++, o = k * 16, hl = Math.hypot(fx, fz) || 1, xx = fz / hl, xz = -fx / hl, yx = fy * xz, yy = fz * xx - fx * xz, yz = -fy * xx;
        C[k * 3] = t.col[0]; C[k * 3 + 1] = t.col[1]; C[k * 3 + 2] = t.col[2];
        out.tvel[k * 3] = fx * t.v; out.tvel[k * 3 + 1] = fy * t.v; out.tvel[k * 3 + 2] = fz * t.v;
        M[o] = xx; M[o + 1] = 0; M[o + 2] = xz; M[o + 3] = 0;
        M[o + 4] = yx; M[o + 5] = yy; M[o + 6] = yz; M[o + 7] = 0;
        M[o + 8] = fx; M[o + 9] = fy; M[o + 10] = fz; M[o + 11] = 0;
        M[o + 12] = x; M[o + 13] = y; M[o + 14] = z; M[o + 15] = 1;
      }
    }
    AG.length = na;
    if (out) { this.nCars = N[0] + N[1] + N[2]; for (let i = 0; i < 3; i++) out.tcnt[i] = N[i]; }
  }
}

// ------------------------------------------------------------------------------------------------ sinalização
// atlas das placas (desenhado na página, life.js): 4×4 células
const CELLS = 4;
const cellUV = (i) => { const u = (i % CELLS) / CELLS, v = 1 - Math.floor(i / CELLS) / CELLS, d = 1 / CELLS, m = 0.004; return [[u + m, v - d + m], [u + d - m, v - d + m], [u + d - m, v - m], [u + m, v - m]]; };

// PAVIMENTO (a mesma regra de engine/pave.js): poste de placa, de semáforo e de ponto de ônibus não fica em cima
// de pista — de nenhuma via de carro da rede no mesmo nível (até 3 m acima ou abaixo; viaduto não conta). Caiu
// no asfalto (ou a menos de `clear` da borda), vai para o ponto livre mais perto, de preferência para o lado `pref`.
// Só o braço do semáforo passa por cima da pista, como fio e passarela.
function paveIndex(edges, cx, cz, rad) {
  const CELL = 8, grid = new Map(), r2 = rad * rad;
  for (const e of edges) {
    if (e.dead || e.cls > 7) continue;   // trilha e calçadão não são asfalto de carro
    for (let k = 0; k < e.n - 1; k++) {
      const ax = e.x[k], az = e.z[k], bx = e.x[k + 1], bz = e.z[k + 1];
      if ((ax - cx) ** 2 + (az - cz) ** 2 > r2 && (bx - cx) ** 2 + (bz - cz) ** 2 > r2) continue;
      const ha = (e.w / 2) * (e.pv[k] || 1), hb = (e.w / 2) * (e.pv[k + 1] || 1), h = Math.max(ha, hb) + 1;
      const sg = [ax, az, bx, bz, ha, hb, e.y[k], e.y[k + 1]];
      for (let j = Math.floor((Math.min(az, bz) - h) / CELL); j <= Math.floor((Math.max(az, bz) + h) / CELL); j++) {
        for (let i = Math.floor((Math.min(ax, bx) - h) / CELL); i <= Math.floor((Math.max(ax, bx) + h) / CELL); i++) {
          const key = i * 65536 + j; let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(sg);
        }
      }
    }
  }
  const on = (x, y, z, clear) => {
    for (const [ax, az, bx, bz, ha, hb, ya, yb] of grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL)) || []) {
      const dx = bx - ax, dz = bz - az, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.abs(ya + (yb - ya) * t - y) > 3) continue;
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < ha + (hb - ha) * t + clear) return true;
    }
    return false;
  };
  return (x, y, z, pref, clear = 0.35, R = 6) => {
    if (!on(x, y, z, clear)) return null;   // já está fora: fica
    for (let r = 0.4; r <= R; r += 0.4) {
      let best = null, bd = -Infinity;
      for (let a = 0; a < 24; a++) {
        const cs = Math.cos((a / 24) * Math.PI * 2), sn = Math.sin((a / 24) * Math.PI * 2), px = x + cs * r, pz = z + sn * r;
        if (on(px, y, pz, clear)) continue;
        const d = pref ? cs * pref[0] + sn * pref[2] : 0;
        if (d > bd) { bd = d; best = [px, pz]; }
      }
      if (best) return best;
    }
    return false;   // sem lugar livre perto: não põe
  };
}

// postes, faixas, placas e luzes dos semáforos da rede a até `rad` m de (cx, cz) — de perto da câmera, não da
// rede toda: com a rede vista de longe eram milhões de vértices refeitos a cada bloco que chegava; `heads` = [semáforo, tempo, 1º vértice] por grupo focal
function buildFurniture(net, R, kinds, cx, cz, rad) {
  const r2 = rad * rad, far = (x, z) => (x - cx) * (x - cx) + (z - cz) * (z - cz) > r2;
  const CI = new Map(net.ctls.map((c, i) => [c, i])), heads = [];
  const fpoles = []; // postes de semáforo e de placa [x, y, z, raio, altura]: obstáculos do modo dirigir livre
  const picks = []; // depuração: onde está cada placa / grupo focal e a que braço (via e sentido) ele vale — fica no worker
    const side = R.side, K = kinds, kSig = K.has('sig'), kSign = K.has('signs'), kMark = K.has('marks');
    const poles = new GB(), marks = new GB(), signs = new GB(true), lamps = new GB(true), halo = new GB(true);
    const POLE = [0.16, 0.17, 0.18], HEAD = [0.03, 0.03, 0.03], STEEL = [0.42, 0.44, 0.46], ag = { k: 0 };
    const fullUV = [[0, 0], [1, 0], [1, 1], [0, 1]];
    // ponto e eixos de uma aproximação: a `d` metros do nó, do lado da mão, virado para quem chega
    const approach = (en, d, lat) => {
      const e = en.edge, sA = en.end === 0 ? Math.min(d, e.len * 0.48) : e.len - Math.min(d, e.len * 0.48), p = sample(e, sA, ag);
      const T = en.end === 0 ? [-p.tx, 0, -p.tz] : [p.tx, 0, p.tz], Rv = [-T[2] * side, 0, T[0] * side]; // Rv aponta para o lado da calçada da mão
      return { en, x: p.x + Rv[0] * lat, y: p.y - 0.15, z: p.z + Rv[2] * lat, T, Rv, F: [-T[0], 0, -T[2]], Rr: [-T[2], 0, T[0]] };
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
      heads.push(CI.get(ctl), h.ph, h.base);
      picks.push({ x: c[0], y: c[1], z: c[2], r: 0.9, t: 'sig', en: A.en });
    };
    let nSig = 0, nStop = 0, nSpd = 0, nZeb = 0;
    const offPave = paveIndex(net.edges, cx, cz, rad + 40);
    // leva o ponto de apoio A para fora da pista; false = não há onde pôr
    const seat = (A) => { const q = offPave(A.x, A.y, A.z, A.Rv); if (q === false) return false; if (q) { A.x = q[0]; A.z = q[1]; } return true; };
    for (const n of net.nodes) {
      if (far(n.x, n.z)) continue;
      for (const en of n.e) {
        const e = en.edge;
        if (e.dead) continue;
        // braço que chega a um semáforo: tem linha de retenção mesmo sem faixa de pedestres
        const sigArr = n.ctl && en.ph >= 0 && en.arr && e.cls <= BUSWAY;
        if ((en.zebra || sigArr) && kMark) {
          // faixa de pedestres (listras ao longo da via) e, para quem chega, a linha de retenção antes dela
          // largura do ASFALTO ali (pv: fração da seção nominal, onde a via estreita), não a nominal
          // A pintura é assentada NO asfalto: cada listra é uma malha que segue o eixo (curva e greide, amostrado a cada
          // ≤0,75 m ao longo do braço) e a seção (cota da borda = eixo + caimento DP/DM, reta do eixo a cada borda, a
          // mesma regra de roads.js → yAt), com uma quebra no eixo, onde a seção muda de caimento. Um quadrilátero plano
          // na cota do eixo afundava no lado alto da seção e flutuava no baixo, e cortava a curva pela corda.
          const s = en.end === 0 ? 1 : -1;
          const dRef = en.zebra ? en.xd : en.sl;
          const half = (e.w / 2) * (sample(e, en.end === 0 ? dRef : e.len - dRef, ag).pv || 1) - 0.25, band = (d, hw, c0, c1) => {
            const nt = Math.max(1, Math.ceil((2 * hw) / 0.75)), R = [];
            for (let j = 0; j <= nt; j++) {
              const t = -hw + (2 * hw * j) / nt, p = sample(e, en.end === 0 ? d + t : e.len - d - t, ag);
              // c é medido na normal do braço (tangente virada na ponta b): na do trecho é c·s, e é ela que diz o lado (DP/DM)
              R.push({ x: p.x, y: p.y, z: p.z, tx: p.tx * s, tz: p.tz * s, dp: p.dp || 0, dm: p.dm || 0, hb: (e.w / 2) * (p.pv || 1) });
            }
            const cs = [c0];
            const cut = (a, b) => { const k = Math.max(1, Math.ceil((b - a) / 1)); for (let i = 1; i <= k; i++) cs.push(a + ((b - a) * i) / k); };
            if (c0 < 0 && c1 > 0) { cut(c0, 0); cut(0, c1); } else cut(c0, c1);
            const P = (r, c) => { const ce = c * s, y = r.y + (ce >= 0 ? r.dp : r.dm) * Math.min(1.3, Math.abs(c) / r.hb) + 0.045; return [r.x - r.tz * c, y, r.z + r.tx * c]; };
            for (let j = 0; j < nt; j++) {
              const a = R[j], b = R[j + 1];
              for (let i = 0; i + 1 < cs.length; i++) marks.quad(P(a, cs[i]), P(a, cs[i + 1]), P(b, cs[i + 1]), P(b, cs[i]), [0, 1, 0], WHITE);
            }
          };
          if (en.zebra) {
            const ns = Math.max(2, Math.floor((2 * half) / 0.95)), step = (2 * half) / ns;
            for (let i = 0; i < ns; i++) band(en.xd, 1.5, -half + (i + 0.5) * step - 0.25, -half + (i + 0.5) * step + 0.25);
            nZeb++;
          }
          if (en.arr) { if (e.ow) band(en.sl - 0.45, 0.2, -half, half); else if (side > 0) band(en.sl - 0.45, 0.2, -half, -0.1); else band(en.sl - 0.45, 0.2, 0.1, half); }
        }
        if (e.cls > BUSWAY || !en.arr) continue;
        const lat = e.w / 2 + 0.9;
        if (n.ctl && en.ph >= 0) {
          if (!kSig) continue;
          // semáforo: coluna na calçada, braço sobre a pista, grupo focal no braço e repetidor na coluna
          // a coluna fica na esquina, logo depois do arco do meio-fio, À FRENTE da faixa de pedestres e da linha de
          // retenção (que ficam recuadas atrás dela: life/net.js) — quem para na linha vê o grupo focal adiante
          const dp = Math.min(Math.max(en.sd, en.cd || 0) + 0.6, en.zebra ? en.xd - 2.6 : en.sl - 1.9);
          const A = approach(en, dp, lat), reach = Math.min(lat + (e.ow ? 0 : -e.w / 4), 7.5), H = 6.1;
          // o grupo focal fica sobre a faixa; se a coluna precisa sair da pista, o braço vai da nova coluna até ele
          const hx = A.x - A.Rv[0] * reach, hz = A.z - A.Rv[2] * reach;
          if (!seat(A)) continue;
          const ux = A.x - hx, uz = A.z - hz, ul = Math.hypot(ux, uz) || 1, U = [ux / ul, 0, uz / ul];
          poles.box(A.x, A.y + H / 2, A.z, 0.09, H / 2, 0.09, POLE); fpoles.push(A.x, A.y, A.z, 0.13, H);
          poles.box((A.x + hx) / 2, A.y + H - 0.1, (A.z + hz) / 2, ul / 2 + 0.05, 0.06, 0.06, POLE, U, [0, 1, 0], [U[2], 0, -U[0]]);
          head(n.ctl, en.ph, [hx, A.y + H - 0.75, hz], A);
          head(n.ctl, en.ph, [A.x - A.Rv[0] * 0.28, A.y + 3.1, A.z - A.Rv[2] * 0.28], A);
          nSig++;
        } else if (en.stop && n.ve >= 3 && kSign) {
          const A = approach(en, Math.max(en.sl + 0.8, (en.cd || 0) + 0.6), lat);   // o poste fica na calçada reta, depois do arco da esquina
          if (!seat(A)) continue;
          poles.box(A.x, A.y + 1.3, A.z, 0.035, 1.3, 0.035, STEEL); fpoles.push(A.x, A.y, A.z, 0.08, 2.9);
          plate([A.x, A.y + 2.45, A.z], A, en.stop === 1 ? 0 : 1, en.stop === 1 ? 2 : 3, en.stop === 1 ? 0.38 : 0.45);
          picks.push({ x: A.x, y: A.y + 2.45, z: A.z, r: 0.75, t: en.stop === 1 ? 'stop' : 'yield', en });
          nStop++;
        }
      }
    }
    // velocidade máxima: nas vias coletoras para cima, uma placa por trecho longo e por sentido
    for (const e of net.edges) {
      if (!kSign) break;
      if (e.cls > 4 || e.len < 110 || e.kind === 2 || e.dead || far(e.mx, e.mz) || hash2(Math.round(e.mx / 4), Math.round(e.mz / 4)) > 0.55) continue;
      const ci = R.speeds.indexOf(R.limits[e.cls]); if (ci < 0) continue;
      for (const en of [e.ena, e.enb]) {
        if (!en.arr) continue;
        const A = approach(en, e.len * 0.62, e.w / 2 + 0.9);
        if (!seat(A)) continue;
        poles.box(A.x, A.y + 1.45, A.z, 0.035, 1.45, 0.035, STEEL); fpoles.push(A.x, A.y, A.z, 0.08, 3.1);
        plate([A.x, A.y + 2.7, A.z], A, 5 + ci, 4, 0.36);
        picks.push({ x: A.x, y: A.y + 2.7, z: A.z, r: 0.7, t: 'speed', en });
        nSpd++;
      }
    }
    // ponto de ônibus (do mapa): poste com placa azul na calçada do sentido a que ele serve
    if (kSign) for (const e of net.edges) {
      if (!e.stops || e.dead) continue;
      for (const s of e.stops) {
        if (far(s.x, s.z)) continue;
        const p = sample(e, s.u, ag), T = [p.tx * s.dir, 0, p.tz * s.dir], Rv = [-T[2] * side, 0, T[0] * side], lat = (e.ow ? ((s.x - s.px) * Rv[0] + (s.z - s.pz) * Rv[2] < 0 ? -1 : 1) : 1) * (e.w / 2 + 0.9);
        let x = p.x + Rv[0] * lat, z = p.z + Rv[2] * lat;
        const y = p.y - 0.15, q = offPave(x, y, z, lat >= 0 ? Rv : [-Rv[0], 0, -Rv[2]]);
        if (q === false) continue;
        if (q) { x = q[0]; z = q[1]; }
        poles.box(x, y + 1.35, z, 0.035, 1.35, 0.035, STEEL);
        poles.box(x, y + 2.45, z, 0.26, 0.3, 0.025, [0.04, 0.22, 0.62], Rv, [0, 1, 0], T);
        poles.box(x, y + 2.5, z, 0.16, 0.1, 0.03, [0.9, 0.9, 0.88], Rv, [0, 1, 0], T);
      }
    }
    // ---- depuração do trânsito (camada "Mapa das vias"): tudo chapado no chão, desenhado por cima do 3D
    //  semáforo: barra na linha de retenção + disco, na cor do tempo AGORA (dheads = [semáforo, tempo, 1º vértice, nº de vértices])
    //  braço interno de cruzamento composto (sempre livre): barra azul · PARE: octógono vermelho · preferência: triângulo
    //  linha de retenção: barra branca · faixa de pedestres: contorno magenta · nó: ponto (ciano semáforo, laranja
    //  com preferência, branco sem controle) · nós do MESMO semáforo ligados ao centro do conjunto
    const dbg = new GB(), dlive = new GB(), dheads = [];
    if (K.has('dbg')) {
      const UP = [0, 1, 0], DY = 0.7, GREY = [0.35, 0.35, 0.35], BLACK = [0.02, 0.02, 0.02], RED = [0.9, 0.03, 0.03], CYAN = [0, 0.75, 1], BLUE = [0.1, 0.3, 1], ORANGE = [1, 0.45, 0], MAG = [1, 0.1, 0.8];
      const poly = (g, cx, cy, cz, r, nSides, a0, col, ux = 1, uz = 0) => { // polígono regular; (ux, uz) = para onde aponta o ângulo 0
        const P = (i) => { const a = a0 + (i / nSides) * Math.PI * 2, c = Math.cos(a) * r, s = Math.sin(a) * r; return [cx + ux * c - uz * s, cy, cz + uz * c + ux * s]; };
        const base = g.p.length / 3, C = [cx, cy, cz];
        for (let i = 0; i < nSides; i++) g.quad(C, P(i), P(i + 1), P(i + 1), UP, col);
        return base;
      };
      const line = (g, x0, y0, z0, x1, y1, z1, hw, col) => {
        let dx = x1 - x0, dz = z1 - z0; const l = Math.hypot(dx, dz) || 1; dx = (dx / l) * hw; dz = (dz / l) * hw;
        g.quad([x0 - dz, y0, z0 + dx], [x1 - dz, y1, z1 + dx], [x1 + dz, y1, z1 - dx], [x0 + dz, y0, z0 - dx], UP, col);
      };
      // aproximação: ponto a `d` m do nó, eixo (ux, uz) para LONGE do nó, e a faixa lateral [c0, c1] de quem chega
      const fr = (en, d) => {
        const e = en.edge, dd = Math.min(d, e.len * 0.48), p = sample(e, en.end === 0 ? dd : e.len - dd, ag), s = en.end === 0 ? 1 : -1, half = e.th;
        const f = { x: p.x, y: p.y + DY, z: p.z, ux: p.tx * s, uz: p.tz * s, c0: -half, c1: half };
        if (!e.ow) { if (side > 0) f.c1 = 0; else f.c0 = 0; }
        f.P = (c, t) => [f.x - f.uz * c + f.ux * t, f.y, f.z + f.ux * c + f.uz * t];
        return f;
      };
      const bar = (g, f, c0, c1, t0, t1, col) => g.quad(f.P(c0, t0), f.P(c1, t0), f.P(c1, t1), f.P(c0, t1), UP, col);
      // ponto de ônibus: quadrado amarelo onde o mapa o põe, ligado à barra amarela onde o ônibus para (na pista do sentido dele)
      const YEL = [1, 0.85, 0];
      for (const e of net.edges) {
        if (!e.stops || e.dead) continue;
        for (const s of e.stops) {
          if (far(s.x, s.z)) continue;
          const p = sample(e, s.u, ag), y = p.y + DY, h = e.th, sg = s.dir * side, c0 = e.ow ? -h : sg > 0 ? 0 : -h, c1 = e.ow ? h : sg > 0 ? h : 0;
          const P = (c, t) => [p.x - p.tz * c + p.tx * t, y, p.z + p.tx * c + p.tz * t];
          dbg.quad(P(c0 + 0.15, -0.35), P(c1 - 0.15, -0.35), P(c1 - 0.15, 0.35), P(c0 + 0.15, 0.35), UP, YEL);
          line(dbg, s.x, y, s.z, p.x, y, p.z, 0.12, YEL);
          poly(dbg, s.x, y, s.z, 1.5, 4, Math.PI / 4, BLACK); poly(dbg, s.x, y, s.z, 1.15, 4, Math.PI / 4, YEL);
        }
      }
      const grp = new Map(); // semáforo → nós
      for (const n of net.nodes) if (n.ctl) { let a = grp.get(n.ctl); if (!a) grp.set(n.ctl, (a = [])); a.push(n); }
      for (const [, ns] of grp) {
        if (ns.length < 2) continue;
        let x = 0, y = 0, z = 0; for (const n of ns) { x += n.x; y += n.y; z += n.z; } x /= ns.length; y /= ns.length; z /= ns.length;
        if (far(x, z)) continue;
        for (const n of ns) line(dbg, n.x, n.y + DY, n.z, x, y + DY, z, 0.2, CYAN);
        poly(dbg, x, y + DY, z, 1.3, 4, 0, CYAN);
      }
      for (const n of net.nodes) {
        if (far(n.x, n.z) || n.ve < 3) continue;
        let anyStop = false;
        for (const en of n.e) {
          const e = en.edge;
          if (e.dead || e.cls > BUSWAY) continue;
          if (en.zebra) { const f = fr(en, en.xd), h = (e.w / 2) * (sample(e, en.end === 0 ? en.xd : e.len - en.xd, { k: 0 }).pv || 1) - 0.25; for (const t of [-1.5, 1.5]) bar(dbg, f, -h, h, t - 0.08, t + 0.08, MAG); for (const c of [-h, h]) bar(dbg, f, c - 0.08, c + 0.08, -1.5, 1.5, MAG); }
          if (!en.arr) continue;
          const f = fr(en, en.sl), cm = (f.c0 + f.c1) / 2;
          if (n.ctl && en.ph >= 0) {
            const base = dlive.p.length / 3;
            bar(dlive, f, f.c0 + 0.15, f.c1 - 0.15, 0, 1.2, GREY);
            const g = fr(en, en.sl + 4.2), q = g.P(cm, 0);
            poly(dbg, q[0], q[1], q[2], 1.75, 12, 0, BLACK);
            poly(dlive, q[0], q[1], q[2], 1.35, 12, 0, GREY);
            // tempo do semáforo: 1 traço (tempo 0, via principal) ou 2 (tempo 1), no rumo de quem chega
            for (let i = 0; i <= en.ph; i++) { const o = en.ph ? (i - 0.5) * 0.7 : 0; dbg.quad(g.P(cm + o - 0.14, -0.8), g.P(cm + o + 0.14, -0.8), g.P(cm + o + 0.14, 0.8), g.P(cm + o - 0.14, 0.8), UP, BLACK); }
            dheads.push(CI.get(n.ctl), en.ph, base, dlive.p.length / 3 - base);
          } else if (n.ctl) bar(dbg, f, f.c0 + 0.15, f.c1 - 0.15, 0, 0.8, BLUE); // dentro do cruzamento composto: passa sempre
          else if (en.stop) {
            anyStop = true;
            bar(dbg, f, f.c0 + 0.15, f.c1 - 0.15, 0, 0.45, WHITE);
            const g = fr(en, en.sl + 3.4), q = g.P(cm, 0);
            if (en.stop === 1) { poly(dbg, q[0], q[1], q[2], 1.6, 8, Math.PI / 8, WHITE, g.ux, g.uz); poly(dbg, q[0], q[1], q[2], 1.3, 8, Math.PI / 8, RED, g.ux, g.uz); bar(dbg, g, cm - 0.75, cm + 0.75, -0.16, 0.16, WHITE); }
            else { poly(dbg, q[0], q[1], q[2], 1.9, 3, Math.PI, RED, g.ux, g.uz); poly(dbg, q[0], q[1], q[2], 1.0, 3, Math.PI, WHITE, g.ux, g.uz); } // ponta virada para o nó
          }
        }
        poly(dbg, n.x, n.y + DY, n.z, 1.15, 10, 0, BLACK);
        poly(dbg, n.x, n.y + DY, n.z, 0.85, 10, 0, n.ctl ? CYAN : anyStop ? ORANGE : WHITE);
      }
    }
  const geo = { poles: poles.arrays(), marks: marks.arrays(), signs: signs.arrays(), lamps: lamps.arrays(), halo: halo.arrays(), dbg: dbg.arrays(), dlive: dlive.arrays() };
  return { geo, picks, fpoles: fpoles.length ? new Float32Array(fpoles) : null, heads: new Int32Array(heads), dheads: new Int32Array(dheads), nCtl: net.ctls.length, count: { nSig, nStop, nSpd, nZeb } };
}

// ------------------------------------------------------------------------------------------------ conjunto
const PART = { cars: 'veh', motos: 'veh', bus: 'veh', trucks: 'veh', sig: 'furn', signs: 'furn', marks: 'furn', dbg: 'furn', rail: 'trains' };
const FURN_KINDS = ['sig', 'signs', 'marks', 'dbg'];
const FURN_R = 1000, FURN_STEP = 300; // sinalização: raio em volta da câmera, e quanto ela anda até refazer

export class Sim {
  constructor() { this.kinds = new Set(); this.region = null; this.net = null; this.t = 0; this.veh = null; this.trains = null; this.cam = null; this.furnC = null; this.frustum = new Frust(); this.furnKey = ''; this.furnVer = 0; this.sel = null; this.selSign = null; this.picks = []; this.obs = new Map(); }
  has(part) { for (const k of this.kinds) if (PART[k] === part) return true; return false; }

  /** cenário novo: outra cidade, outras regras */
  origin(lat, lng) {
    this.region = regionOf(lat, lng); this.net = new Net((c) => tuneCtl(c, TP)); this.net.P = TP; this.obs.clear(); this.furnC = null; this.sel = this.selSign = null; this.picks = []; this.tripReq = null;
    this.veh?.dispose(); this.trains?.dispose(); this.veh = this.trains = null; this.furnKey = '';
    this.parts();
  }
  // cria / desfaz cada parte conforme os itens ligados
  parts() {
    if (!this.net) return;
    if (this.has('veh')) { if (!this.veh) this.veh = new Vehicles(this); } else if (this.veh) { this.veh.dispose(); this.veh = null; }
    if (this.has('trains')) { if (!this.trains) this.trains = new Trains(this); } else if (this.trains) { this.trains.dispose(); this.trains = null; }
  }
  setKinds(list) { this.kinds = new Set(list); this.parts(); this.veh?.purge(); }

  /** blocos com rede que entraram (ou foram refeitos) e que saíram; true se o grafo mudou */
  /** obstáculos dos blocos (só o modo dirigir livre usa): list [{ key, box, walls, lights, trees, trunks, shrubs, garden, parked }]; remove: chaves */
  setObs(list, remove) {
    for (const k of remove || []) this.obs.delete(k);
    for (const c of list || []) {
      const poles = obsPoles(c.lights, c.trees, c.trunks, c.shrubs, c.garden), walls = obsWalls(c.walls, c.parked);
      if (!walls && !poles) { this.obs.delete(c.key); continue; }
      this.obs.set(c.key, { x0: c.box.x0, z0: c.box.z0, walls, poles, cells: obsIndex(walls, poles) });
    }
  }
  setChunks(add, remove) {
    const N = this.net; if (!N) return false;
    // a página já filtrou pelo zoom e pela distância; o vetor cru de cada bloco é lido uma vez e largado (não fica cópia aqui)
    let changed = false;
    const drop = (k) => { const r = N.chunks.get(k); if (!r) return; for (const e of r.edges) e.dead = true; for (const e of r.rails) e.dead = true; N.chunks.delete(k); changed = true; };
    for (const k of remove) drop(k);
    for (const c of add) { drop(c.key); if (c.net && c.net.length) { const rails = [], stops = [], tans = []; N.chunks.set(c.key, { net: null, edges: N.parse(c, rails, stops, tans), rails, stops, tans }); changed = true; } }   // tans: fim dos arcos de meio-fio das esquinas (en.cd: postes e faixas depois do arco)
    if (changed) { N.relink(this.region.side); this.veh?.onRelink(); this.furnKey = ''; }
    return changed;
  }

  setParam(id, v) {
    TP[id] = v;
    if (['green', 'yellow', 'allRed'].includes(id) && this.net) for (const c of this.net.ctls) tuneCtl(c, TP);
    if (['zebraBack', 'sigBack'].includes(id) && this.net) { this.net.relink(this.region.side); this.veh?.onRelink(); this.furnKey = ''; } // retenções e faixas mudam de lugar: rede e sinalização refeitas
    if (['density', 'useHour', 'maxVeh', 'radius'].includes(id) && this.veh) this.veh.spawnT = 0; // refaz já a conta de quantos cabem
    if (id === 'maxTurn' && this.veh) for (const a of this.veh.list) if (!a.cv) { this.veh.release(a); a.route.length = 0; a.rEnd = false; } // vale já: todos escolhem o caminho de novo
  }
  /** viagem: veículo novo (tipo m.vt) no começo da linha m.pts [x, z, ...], já escolhido; com m.keep, só troca a
   *  linha do veículo que já está viajando (caminho recalculado) */
  setTrip(m) {
    if (m.keep) { const a = this.sel; if (a && a.alive && a.trip) { a.trip = mkTrip(m.pts); a.trip.replan = true; } return; }
    this.tripReq = m.pts && m.pts.length >= 4 ? { pts: m.pts, vt: m.vt, t: 0 } : null;
  }
  // tenta pôr o veículo da viagem na rua: só quando a rede em volta da origem já chegou
  tryTrip(dt) {
    const m = this.tripReq, v = this.veh, t = mkTrip(m.pts), p = m.pts, T = v.T[m.vt] || v.T.sedan;
    if (!(t.tot > 20)) { this.tripReq = null; return; }
    m.t += dt;
    let j = 1; while (j < t.n - 1 && t.cum[j] < 15) j++;
    const hl = Math.hypot(p[j * 2] - p[0], p[j * 2 + 1] - p[1]) || 1, hx = (p[j * 2] - p[0]) / hl, hz = (p[j * 2 + 1] - p[1]) / hl;
    const hit = v.nearest(p[0], p[1], null, hx, hz, T.id === 'bus', m.t > 8 ? 250 : 30); // a rua da origem pode não existir no jogo: depois de um tempo vale a mais próxima
    if (!hit) return;
    const e = hit.e, dir = hit.dir, di = dir > 0 ? 0 : 1, en = dir > 0 ? e.enb : e.ena, lo = T.L / 2 + 1, hi = Math.max(lo, e.len - en.sl - T.L / 2 - 1.5);
    const s = Math.min(e.len - 0.1, Math.min(hi, Math.max(lo, dir > 0 ? hit.u : e.len - hit.u)));
    const a = v.make(T, e, dir, s);
    for (let i = e.q[di].length - 1; i >= 0; i--) { const b = e.q[di][i]; if (Math.abs(b.s - s) < (a.L + b.L) / 2 + 7) v.remove(b); } // abre a vaga
    a.hx = hx; a.hz = hz; a.fac = T.vf; a.trip = t;
    const w = v.tripExit(a, e, dir);                                              // já sai na faixa da primeira conversão
    if (w) for (const mv of movements(e, dir, v.L.region.side, v.L.region.ms)) if (mv.en === w && mv.need >= 0) { a.lane = Math.min(e.nd - 1, mv.need); a.off = v.laneOff(e, a.lane, -1, a); }
    v.enter(a);
    this.sel = v.sel = a; this.selSign = null; this.tripReq = null;
  }
  respawn() {
    const v = this.veh;
    if (v) { for (let i = v.list.length - 1; i >= 0; i--) v.remove(v.list[i]); v.fill = 2; v.spawnT = 0; }
    this.trains?.clear();
  }

  /** sinalização refeita se a rede ou os itens mudaram; null se nada mudou */
  furniture() {
    const fk = FURN_KINDS.filter((k) => this.kinds.has(k)).join(','), on = this.net && fk, p = this.cam;
    if (on && !p) return null; // ainda sem câmera: espera o 1º passo
    if (on && (!this.furnC || Math.hypot(p.x - this.furnC.x, p.z - this.furnC.z) > FURN_STEP)) this.furnC = { x: p.x, z: p.z };
    const key = on ? this.net.ver + '|' + fk + '|' + this.furnC.x + '|' + this.furnC.z : '';
    if (key === this.furnKey) return null;
    this.furnKey = key; this.furnVer++;
    const f = on ? buildFurniture(this.net, this.region, this.kinds, this.furnC.x, this.furnC.z, FURN_R) : { geo: null, heads: new Int32Array(0), dheads: new Int32Array(0), nCtl: 0, count: null };
    this.picks = f.picks || []; delete f.picks;
    const fp = f.fpoles; delete f.fpoles;   // postes da sinalização: obstáculos do modo dirigir livre (coordenadas do mundo)
    if (fp) this.obs.set('#furn', { x0: 0, z0: 0, walls: null, poles: fp, cells: obsIndex(null, fp) }); else this.obs.delete('#furn'); // as placas clicáveis ficam aqui (têm a rede dentro: não vão para a página)
    f.ver = this.furnVer; return f;
  }

  /** um quadro: anda a simulação `dt` s (× ritmo) e escreve as matrizes em `out` */
  step(dt, h, cam, focus, planes, night, out) {
    const fr = this.frustum.set(planes); this.cam = cam;
    out.cnt.fill(0); out.tcnt.fill(0); out.nSh = 0;
    if (!this.net) return;
    // ritmo da simulação: parada, os veículos ficam onde estão (mas continuam desenhados); acelerada, anda em
    // passos de no máximo 0,1 s para as regras de distância continuarem valendo
    const sdt = dt * TP.timeScale, steps = Math.max(1, Math.ceil(sdt / 0.1)), st = Math.max(1e-5, sdt / steps);
    if (this.tripReq && this.veh) this.tryTrip(dt);
    for (let i = 0; i < steps; i++) {
      this.t += st;
      this.veh?.update(st, h, fr, cam, focus, night);
      this.trains?.update(st, fr, i === steps - 1 ? out : null);
    }
    this.veh?.render(out, fr, cam, sdt, night);
  }
  /** SOM (life/sound.js): os veículos e trens mais perto da câmera e quantos há em volta.
   *  v: [sid, tipo (índice de VTYPES), x, y, z, yaw, v, g, marcas (1 parado no ponto de ônibus, 2 dirigido, 4 no sinal), espera] por veículo
   *  t: [sid, classe (índice de RAIL_KEYS), x, y, z (ponto da composição mais perto da câmera), v, fx, fz, comprimento, distância da frente ao ponto]
   *  d: veículos a menos de 400 m (ruído de fundo da cidade) */
  sound(cam) {
    const V = new Float32Array(SND_V * 10), T = new Float32Array(SND_T * 10), bd = new Float32Array(SND_V).fill(Infinity), bv = new Array(SND_V).fill(null);
    let nv = 0, nt = 0, dens = 0;
    if (this.veh) for (const a of this.veh.list) {
      if (!a.has || !a.alive) continue;
      const dx = a.x - cam.x, dy = a.y - cam.y, dz = a.z - cam.z, h2 = dx * dx + dz * dz;
      if (h2 < 160000) dens++;
      const d2 = h2 + dy * dy; if (d2 > SND_R * SND_R || d2 >= bd[SND_V - 1]) continue;
      let j = SND_V - 1; while (j > 0 && bd[j - 1] > d2) { bd[j] = bd[j - 1]; bv[j] = bv[j - 1]; j--; }
      bd[j] = d2; bv[j] = a;
    }
    for (; nv < SND_V && bv[nv]; nv++) {
      const a = bv[nv], o = nv * 10;
      V[o] = a.sid; V[o + 1] = VIDX[a.T.id]; V[o + 2] = a.x; V[o + 3] = a.y; V[o + 4] = a.z; V[o + 5] = a.yaw; V[o + 6] = a.v; V[o + 7] = a.g || 0;
      V[o + 8] = (a.dwell > 0 ? 1 : 0) | (a.drv ? 2 : 0) | (a.sig ? 4 : 0); V[o + 9] = a.wt || 0;
    }
    if (this.trains) {
      const c = [];
      for (const t of this.trains.list) {
        if (!t.has) continue;
        const ax = t.hx - t.tx, ay = t.hy - t.ty, az = t.hz - t.tz, l2 = ax * ax + ay * ay + az * az;
        const u = l2 > 1e-6 ? Math.min(1, Math.max(0, ((cam.x - t.tx) * ax + (cam.y - t.ty) * ay + (cam.z - t.tz) * az) / l2)) : 1;
        const x = t.tx + ax * u, y = t.ty + ay * u + 1.5, z = t.tz + az * u, d2 = (x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2;
        if (d2 < 900 * 900) c.push({ t, x, y, z, d2, back: (1 - u) * Math.sqrt(l2) });
      }
      c.sort((p, q) => p.d2 - q.d2);
      for (; nt < SND_T && nt < c.length; nt++) {
        const { t, x, y, z, back } = c[nt], o = nt * 10;
        T[o] = t.sid; T[o + 1] = RAIL_KEYS.indexOf(t.cls); T[o + 2] = x; T[o + 3] = y; T[o + 4] = z; T[o + 5] = t.v; T[o + 6] = t.fx; T[o + 7] = t.fz; T[o + 8] = t.len; T[o + 9] = back;
      }
    }
    return { v: V, nv, t: T, nt, dens };
  }
  /** depuração: escolhe o veículo que o raio do clique (origem o, direção d) acerta primeiro; sem raio ou sem acerto, nenhum */
  pick(o, d, m) {
    let best = null, bt = Infinity;
    if (this.veh && o) for (const a of this.veh.list) {
      if (!a.has) continue;
      const px = a.x - o[0], py = a.y + 0.8 - o[1], pz = a.z - o[2], t = px * d[0] + py * d[1] + pz * d[2];
      if (t <= 0 || t >= bt) continue;
      if (Math.hypot(px - d[0] * t, py - d[1] * t, pz - d[2] * t) < a.L * 0.55 + 0.6 + t * 0.004) { bt = t; best = a; }
    }
    // placa ou grupo focal de semáforo: vale o que o raio acerta primeiro (veículo ou placa)
    let sign = null;
    if (o) for (const s of this.picks || []) {
      const px = s.x - o[0], py = s.y - o[1], pz = s.z - o[2], t = px * d[0] + py * d[1] + pz * d[2];
      if (t <= 0 || t >= bt) continue;
      if (Math.hypot(px - d[0] * t, py - d[1] * t, pz - d[2] * t) < s.r + t * 0.004) { bt = t; sign = s; best = null; }
    }
    if (m && m.soft && m.park && m.park.t < bt && this.veh) {                       // o mais perto no raio é um carro estacionado: sai da vaga
      const v = this.veh, a = v.unpark(m.park);
      if (a) { if (v.drv) v.driveEnd(); this.sel = v.sel = a; this.selSign = null; this.pk = { id: m.id, hit: true, park: true }; return; }
    }
    if (m && m.soft && !best) { this.pk = { id: m.id, hit: false }; return; }   // clique de «dirigir»: sem veículo ali, nada muda
    if (this.veh && this.veh.drv && this.veh.drv !== best) this.veh.driveEnd();
    this.sel = best; this.selSign = sign; if (this.veh) this.veh.sel = best;
    if (m && m.soft) { this.selSign = null; this.pk = { id: m.id, hit: true }; }
  }
  /** MODO DIRIGIR (ver Vehicles.driveStart): { on } entra/sai com o veículo escolhido; { thr } acelerador (1), solto (0),
   *  freio (-1); { turn: -1 | 1 } tecla da seta; { lane: -1 | 1 } tecla de faixa */
  drive(m) {
    const v = this.veh, a = this.sel; if (!v) return;
    if (m.on === false || !a || !a.alive) { v.driveEnd(); return; }
    if (m.on) v.driveStart(a);
    const d = a.drv; if (!d) return;
    if (m.thr != null) d.thr = m.thr;
    if (m.turn) v.driveTurn(a, m.turn);
    if (m.lane) v.driveLane(a, m.lane);
    if (m.blink) { d.gb = d.gb === m.blink ? 0 : m.blink; d.gba = 0; }   // seta do modo livre: a mesma tecla desliga, a outra troca
    if (m.steer != null) d.steer = m.steer;
    if (m.hb != null) d.hb = m.hb;
    if (m.gy !== undefined) d.gy = m.gy;
  }
  // o que o painel e o minimapa mostram do veículo dirigido
  driveInfo(a, d) {
    const e = a.edge, R = this.region, r = a.route, ag = { k: 0 };
    const stub = (en, len, out) => { const f = en.edge, n = Math.max(2, Math.ceil(Math.min(len, f.len) / 6)); ag.k = en.end === 0 ? 0 : f.n - 2;
      for (let i = 0; i <= n; i++) { const s = (Math.min(len, f.len) * i) / n, p = sample(f, en.end === 0 ? s : f.len - s, ag); out.push(p.x, p.z); } return out; };
    let int = null, alts = null, dist = -1, i = d.turn ? r.findIndex((h) => h.int) : -1, nx = r[0];
    if (i >= 0) {
      const h = r[i], g = i ? r[i - 1] : a, f = g.edge, s0 = i ? Math.max(0, f.len - 30) : Math.min(f.len, Math.max(a.s, f.len - 30)), n = Math.max(1, Math.ceil((f.len - s0) / 6));
      int = []; ag.k = g.dir > 0 ? 0 : f.n - 2;
      for (let j = 0; j <= n; j++) { const s = s0 + ((f.len - s0) * j) / n, p = sample(f, g.dir > 0 ? s : f.len - s, ag); int.push(p.x, p.z); }
      stub(h.en, 45, int);
      alts = []; if (d.opts) for (const en of d.opts) if (en !== h.en) alts.push(stub(en, 30, []));
      dist = e.len - a.s; for (let j = 0; j < i; j++) dist += r[j].edge.len;
    }
    // pisca: a seta pedida — ou, sem ela, a conversão que o caminho já vai fazer logo adiante (esquina sem saída em frente)
    const blink = a.fr ? d.gb || 0 : d.turn || (nx && nx.sd && e.len - a.s < 70 ? nx.sd : 0);
    return { thr: d.thr, free: !!a.fr, rev: !!d.rev || !!(a.fr && a.fr.v < -0.3), rkmh: (a.fr ? Math.abs(a.fr.v) : d.rv || 0) * 3.6, turn: d.turn, opt: d.n ? d.opt % d.n : 0, n: d.n, dist, blink, lane: a.lane, want: d.lane, nd: e.nd, ow: !!e.ow, left: R.side < 0,
      ovt: a.ov ? (d.ovt ? (d.back ? 2 : 1) : 3) : 0, deny: this.t - d.deny < 1.2, limit: R.limits[e.cls], mph: !!R.mph, auto: d.auto, sig: !!a.sig, int, alts };
  }
  /** placa escolhida: o trecho (via e sentido) a que ela vale, como faixa da largura das pistas daquele sentido */
  signPath() {
    const s = this.selSign, en = s.en, e = en.edge;
    if (e.dead) { this.selSign = null; return null; }
    const side = this.region.side, dir = en.end === 0 ? -1 : 1, off = e.ow ? 0 : (side * e.th) / 2, pts = [], ag = { k: dir > 0 ? 0 : e.n - 2 };
    const s1 = e.len - Math.min(s.t === 'speed' ? 0 : en.sl || en.sd, e.len * 0.45), n = Math.max(1, Math.ceil(s1 / 4));
    for (let i = 0; i <= n; i++) { const q = (s1 * i) / n, p = sample(e, dir > 0 ? q : e.len - q, ag); pts.push(p.x - p.tz * dir * off * p.sc, p.y, p.z + p.tx * dir * off * p.sc); }
    return { pts: new Float32Array(pts), nPast: 0, hw: e.ow ? e.th : e.th / 2, ring: [s.x, s.y, s.z],
      info: { sign: s.t, limit: this.region.limits[e.cls], mph: !!this.region.mph, lanes: e.nd, len: e.len, ow: !!e.ow, ph: en.ph } };
  }
  /** caminho do veículo escolhido: pontos [x,y,z] dos trechos já percorridos (os `nPast` primeiros, até o veículo)
   *  e dos planejados (do veículo em diante), cada um na faixa dele; os cruzamentos ficam como reta entre os trechos */
  selPath() {
    if (this.selSign) return this.signPath();
    const a = this.sel; if (!a) return null;
    if (!a.alive || !this.veh) { this.sel = null; if (this.veh) this.veh.sel = null; return null; }
    const side = this.region.side, pts = [], ag = { k: 0 };
    const seg = (e, dir, off, s0, s1) => { // do metro s0 ao s1 do trecho, contados no sentido em que ele anda
      if (!e.ena || e.dead) return;
      const lo = Math.min((dir > 0 ? e.ena : e.enb).sd, e.len * 0.45), hi = e.len - Math.min((dir > 0 ? e.enb : e.ena).sd, e.len * 0.45);
      s0 = Math.max(s0, lo); s1 = Math.min(s1, hi); if (s1 <= s0) return;
      const n = Math.max(1, Math.ceil((s1 - s0) / 4)); ag.k = dir > 0 ? 0 : e.n - 2;
      for (let i = 0; i <= n; i++) { const s = s0 + ((s1 - s0) * i) / n, p = sample(e, dir > 0 ? s : e.len - s, ag); pts.push(p.x - p.tz * dir * off * p.sc, p.y, p.z + p.tx * dir * off * p.sc); }
    };
    if (!a.fr) { for (const h of a.prev) seg(h.edge, h.dir, h.off ?? 0, 0, Infinity); seg(a.edge, a.dir, a.off, 0, a.s); }   // modo livre: fora da rede, sem caminho
    pts.push(a.x, a.y, a.z); const nPast = pts.length / 3; pts.push(a.x, a.y, a.z);
    if (!a.fr) seg(a.edge, a.dir, a.off, a.s, Infinity);
    for (const h of a.route) seg(h.edge, h.dir, laneOffset(h.edge, h.lane, false, a.mo, side), 0, Infinity);
    // ty/sid/cab: para o interior (câmera C, life/cockpit.js) e o som de dentro dele — tipo, voz, ângulo das rodas
    // da frente (st, rad), seta (bl: −1 esquerda, +1 direita; ph: fase do pisca) e freio (br); e a carroceria como é
    // desenhada (h, p, r: sobe/desce, arfagem, rolagem; cr: caimento da pista; dy: rumo do cavalo − rumo do conjunto)
    // e as acelerações que a cabeça do motorista sente (ax ao longo, ay para a esquerda, m/s²)
    const su = a.su, lt = a.lt, kp = a.T.kp;
    return { pts: new Float32Array(pts), nPast, info: { kind: KIND[a.T.id], ty: a.T.id, sid: a.sid, cab: { st: su ? su.st : 0, bl: lt ? lt.b || 0 : 0, ph: lt ? lt.ph : 0, br: lt && lt.h > 0 ? 1 : 0, h: su ? su.h : 0, p: su && !kp ? su.p : 0, r: su ? su.r : 0, cr: a.cr || 0, dy: kp ? wrapPi(a.tyaw - a.yaw) : 0, ax: su ? su.ax : 0, ay: su ? su.ay : 0 }, kmh: a.v * 3.6, blk: a.blk | 0, wt: a.wt || 0, ahead: a.route.length, end: !!a.rEnd, pose: [a.x, a.y, a.z, a.yaw, a.g || 0, a.v, a.L, a.wr || 0],
      trip: a.trip ? { rem: a.trip.tot - a.trip.s, tot: a.trip.tot, s: a.trip.s, off: a.trip.off, done: a.trip.done } : null, drive: a.drv ? this.driveInfo(a, a.drv) : null } };
  }
  // estado de cada semáforo (vermelho/amarelo/verde dos dois tempos) para acender as luzes
  sigCodes() {
    const C = this.net ? this.net.ctls : [], s = new Uint8Array(C.length);
    for (let i = 0; i < C.length; i++) s[i] = sigState(C[i], 0, this.t) * 3 + sigState(C[i], 1, this.t);
    return s;
  }
  stats() {
    const v = this.veh, n = this.net, by = { cars: 0, motos: 0, bus: 0, trucks: 0 };
    let sum = 0, stopped = 0, atSig = 0;
    if (v) for (const a of v.list) { sum += a.v; by[KIND[a.T.id]]++; if (a.v < 0.4) { stopped++; if (a.sig) atSig++; } }
    const count = v ? v.list.length : 0;
    return { on: !!v, count, target: v ? v.target : 0, drawn: v ? v.nDraw : 0, kmh: count ? (sum / count) * 3.6 : 0, stopped, atSig, by,
      trains: this.trains ? this.trains.list.length : 0, rails: n ? n.rails.length : 0, edges: n ? n.edges.length : 0, nodes: n ? n.nodes.length : 0, signals: n ? n.ctls.length : 0, uturns: v ? v.uturnBlocked : 0, laneChanges: v ? v.laneChanges : 0, stops: n ? n.nStops || 0 : 0, busStops: v ? v.busStops : 0, region: this.region?.id || '', mph: !!this.region?.mph };
  }
}
