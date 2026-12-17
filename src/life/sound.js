// SOM DO TRÂNSITO (camada "Som", grupo Trânsito). Tudo sintetizado com Web Audio, sem arquivo de áudio.
//
// A câmera é o ouvinte. A cada passo, o worker da simulação manda as fontes mais perto dela (Sim.sound em
// sim.js): os ~12 veículos e as 3 composições mais próximas, com id estável, tipo, posição e velocidade, e
// quantos veículos há em volta. Aqui cada fonte ganha uma VOZ de um conjunto fixo. A voz é um motor com marchas
// e rotação do tipo do veículo, mais o ruído dos pneus, e ainda os eventos dele: buzina, ar do freio e porta do
// ônibus. A voz é posicionada em 3D (HRTF) e adiantada entre um quadro do worker e outro como o desenho. O Doppler
// vem da velocidade relativa à câmera; a distância tira os agudos (absorção do ar).
// Sem fontes perto, fica o ruído de fundo da cidade, pela densidade de veículos e pela altura da câmera.
//
// O motor é sintetizado com base física num AudioWorklet (engine-worklet.js): pulsos de escapamento por cilindro,
// tubo como guia de onda, silencioso, batida do diesel, turbo, pneus. Por tipo (ids de VTYPES), ver PROF:
//   hatch: 1.0 3 cilindros · sedã: 4 cilindros macio · SUV: 2.0 turbo, mais grave · picape e van: turbodiesel
//   moto: bicilíndrica 270° · motoboy: 160 cm³ monocilíndrica ("pó-pó-pó")
//   ônibus, caminhão, carreta: diesel 6 cilindros, turbo, ar do freio; a carreta tem freio-motor
//   cada veículo varia (tubo, silencioso, giro), e alguns têm escapamento esportivo ou furado
//   trem, metrô, bonde: rumor, juntas do trilho, inversor da tração (o tom sobe em degraus ao arrancar), engrenagem,
//                       freio, buzina do trem ao se aproximar · bonde: trilho soldado (sem juntas), sino
// A navegação pede um gesto do usuário antes de tocar: o contexto de áudio nasce no primeiro clique ou tecla.
//
// DE DENTRO DO VEÍCULO (câmera C, soundCabin): a lataria e o vidro cortam os agudos de tudo o que vem de fora (dois
// passa-baixas em série, ~24 dB/oitava acima de ~700 Hz) e baixam o volume; o motor do próprio veículo vem do
// cofre por outro caminho (grave, sem o chiado do escapamento); por cima, o ronco dos pneus e do vento pela
// velocidade e o relé do pisca (tique ao acender, taque ao apagar).

import { VTYPES, RAIL_KEYS, RAILT } from './common.js';

const SND_C = 343, ENG_N = 1, TIRE_N = 1.8;   // ENG_N/TIRE_N: calibram o nível de saída do worklet                       // m/s
const NV = 12, NT = 3;                   // vozes de veículo e de trem (as mesmas quantidades que o worker manda)

// ------------------------------------------------------------------------------------------------ perfis
// Motor (síntese em engine-worklet.js): cyl e offs (ângulos de explosão no ciclo, 0..1) · idle: marcha lenta ·
// hiL: giro máximo · pipe/pipe2: tubo do escapamento e coletor (m) · muf: corte do silencioso (Hz) · f1/f2 e g1/g2:
// ressonâncias da carroceria · noise: ruído da combustão · jit: variação entre explosões · imb: desequilíbrio entre
// cilindros · tau: largura do pulso (fração do intervalo) · ld0: carga mínima do pulso · iv: volume relativo em marcha
// lenta · knock/kf: batida do diesel · turbo · intake/fi: admissão · lvl/tire: volumes · loudP: chance de escapamento
// esportivo (ou furado) · sqP/sqf: chance de o freio chiar e o tom do chiado (Hz) · dmax: freada mais forte (m/s²) ·
// ref: distância de volume cheio (m) · air: freio a ar · jake: freio-motor
// Transmissão (o giro sai da velocidade, como no carro de verdade): rpm = v / (2π·r) · 60 · gr[marcha] · fd.
// r: raio do pneu (m) · gr: relações das marchas · fd: diferencial · tr: 'man' (embreagem: tira o pé, o giro cai solto,
// engata; na redução dá o "punta-taco") ou 'auto' (conversor de torque: o giro sobe antes do carro ao sair, troca
// rápida sem tirar o pé) · up0/up1: giro de troca dirigindo calmo / com o pé no fundo · dn: giro em que reduz ·
// launch: giro da arrancada (embreagem patinando ou conversor) · sh0/sh1: duração da troca do motorista rápido / lento
// (s) · dec: quanto o giro cai por segundo sem carga (rpm/s) · g0: marcha de saída. Cada motorista tem traços próprios
// (sorteados pelo id): drv = quanto estica as marchas, shv = mão rápida ou lenta, ped = pé leve ou pesado, cl = embreagem seca ou macia.
const CAR = { cyl: 4, idle: 760, hiL: 6000, tr: 'man', r: 0.3, gr: [3.6, 2.13, 1.36, 0.97, 0.76], fd: 4.1, up0: 2300, up1: 5200, dn: 1250, launch: 1500, sh0: 0.5, sh1: 1.7, dec: 2600, g0: 1,
  pipe: 3.8, pipe2: 0.55, muf: 520, f1: 140, g1: 1.4, f2: 420, g2: 0.7, noise: 0.35, jit: 0.07, imb: 0.06, tau: 0.22, ld0: 0.26, iv: 0.33, knock: 0, turbo: 0, intake: 0.15, fi: 1600, lvl: 1, tire: 0.5, loudP: 0.06, sqP: 0.03, sqf: 3200, dmax: 7, ref: 5, horn: 'car' };
const DSL = { ...CAR, idle: 750, hiL: 4000, r: 0.36, gr: [4.31, 2.33, 1.44, 1.0, 0.79, 0.64], fd: 3.9, up0: 1800, up1: 3300, dn: 1100, launch: 1300, sh0: 0.6, sh1: 1.9, dec: 1800,
  pipe: 4.5, pipe2: 0.6, muf: 480, f1: 120, g1: 1.6, f2: 360, g2: 0.8, noise: 0.55, jit: 0.1, imb: 0.12, tau: 0.18, ld0: 0.4, iv: 0.57, knock: 0.6, kf: 2600, turbo: 0.03, intake: 0.08, lvl: 0.85, loudP: 0.04 };
const HVY = { ...DSL, cyl: 6, idle: 600, hiL: 2300, tr: 'auto', r: 0.5, gr: [3.36, 1.91, 1.42, 1.0, 0.72], fd: 5.4, up0: 1400, up1: 2000, dn: 950, launch: 1500, sh0: 0.3, sh1: 0.45, dec: 900,
  pipe: 5.5, pipe2: 0.9, muf: 420, f1: 90, g1: 1.8, f2: 260, g2: 0.9, noise: 0.6, jit: 0.08, imb: 0.1, ld0: 0.5, iv: 2.2, knock: 0.8, kf: 2100, turbo: 0.05, intake: 0.05, fi: 900, lvl: 0.5, ref: 8, horn: 'heavy', air: 1, loudP: 0.08, sqP: 0.05, sqf: 1900, dmax: 5 };
const PROF = {
  hatch: { ...CAR, cyl: 3, idle: 850, hiL: 6200, gr: [3.45, 1.95, 1.28, 0.97, 0.76], fd: 4.5, up0: 2400, up1: 5600, pipe: 3.1, muf: 640, f1: 170, f2: 520, imb: 0.12, jit: 0.08, lvl: 0.62, iv: 0.95, tire: 0.42 },   // 1.0 3 cilindros, manual 5
  sedan: { ...CAR, tr: 'auto', r: 0.31, gr: [4.15, 2.37, 1.56, 1.16, 0.86, 0.69], fd: 3.6, up0: 1900, up1: 5000, launch: 2000, sh0: 0.25, sh1: 0.4 },              // 2.0, automático 6
  suv: { ...CAR, tr: 'auto', idle: 700, hiL: 5500, r: 0.35, gr: [4.45, 2.51, 1.56, 1.14, 0.85, 0.67], fd: 3.7, up0: 1700, up1: 4300, launch: 1900, sh0: 0.25, sh1: 0.4,
    pipe: 4.3, muf: 470, f1: 115, f2: 360, turbo: 0.02, iv: 0.55, lvl: 0.75, tire: 0.62, g1: 1.6 },                                                                // 2.0 turbo, automático 6
  pickup: { ...DSL, tire: 0.6 },                                                                                                                                     // 2.8 turbodiesel, manual 6
  van: { ...DSL, r: 0.33, fd: 4.1, kf: 2300, pipe: 4.2, lvl: 0.72, tire: 0.58 },
  bus: { ...HVY, tire: 0.85, sqP: 0.08 },                                                                                                                                          // 6 em linha, automático 5 com conversor
  truck: { ...HVY, tr: 'man', hiL: 2500, r: 0.48, gr: [6.7, 4.1, 2.5, 1.6, 1.0, 0.78], fd: 4.1, up0: 1500, up1: 2200, dn: 1000, launch: 1100, sh0: 1.0, sh1: 2.4, dec: 700, knock: 0.9, kf: 2300, tire: 0.9, sqP: 0.04 },   // manual 6
  semi: { ...HVY, tr: 'man', idle: 560, hiL: 2100, r: 0.52, gr: [14.94, 11.73, 9.04, 7.09, 5.54, 4.35, 3.44, 2.7, 2.08, 1.63, 1.27, 1.0], fd: 3.1, up0: 1300, up1: 1750, dn: 1000, launch: 1000, sh0: 1.0, sh1: 2.0, dec: 600, g0: 3,
    pipe: 6.2, muf: 560, f1: 75, f2: 220, knock: 0.7, kf: 1800, turbo: 0.07, tire: 1.1, ref: 10, jake: 1 },                                                         // 12 marchas automatizado, sai em 3ª, freio-motor
  moto: { ...CAR, cyl: 2, offs: [0, 0.375], idle: 1300, hiL: 11000, gr: [2.6, 1.8, 1.4, 1.15, 1.0, 0.9], fd: 8.7, up0: 4500, up1: 8500, dn: 2600, launch: 3000, sh0: 0.15, sh1: 0.45, dec: 6000,
    pipe: 1.4, pipe2: 0.35, muf: 1100, f1: 260, f2: 900, g2: 0.9, noise: 0.45, jit: 0.12, imb: 0.15, tau: 0.16, intake: 0.25, fi: 2200, lvl: 0.62, iv: 1.2, tire: 0.14, ref: 4, horn: 'moto', loudP: 0.15, sqP: 0.02, sqf: 4200, dmax: 8 },   // bicilíndrica 270°, sequencial 6
  motobox: { ...CAR, cyl: 1, offs: [0], idle: 1400, hiL: 8500, r: 0.29, gr: [3.0, 1.9, 1.4, 1.12, 0.93], fd: 7.9, up0: 3800, up1: 7200, dn: 2300, launch: 2800, sh0: 0.2, sh1: 0.6, dec: 5000, drv0: 0.5,
    pipe: 1.2, pipe2: 0.3, muf: 950, f1: 230, f2: 750, noise: 0.4, jit: 0.15, imb: 0, tau: 0.1, intake: 0.2, fi: 2000, lvl: 0.75, iv: 1.5, tire: 0.12, ref: 4, horn: 'moto', loudP: 0.2, sqP: 0.02, sqf: 4200, dmax: 8 },   // CG 160, 5 marchas; motoboy é apressado
};
const VP = VTYPES.map((t) => ({ P: PROF[t.id] || PROF.sedan, acc: t.acc || 2 }));
// trens: whine = tom do motor de tração por m/s, joint = distância entre juntas do trilho (0 = soldado), horn
// whine: frequência do motor por m/s · car: portadora do inversor (Hz) · wv: volume do inversor · gear: engrenamento por m/s
const TRAIN = { train: { rum: 0.55, whine: 5.5, car: 900, wv: 0.03, gear: 30, joint: 1, clk: 0.5, horn: 'train', ref: 14 }, metro: { rum: 0.45, whine: 7, car: 1100, wv: 0.045, gear: 36, joint: 1, clk: 0.4, horn: 'metro', ref: 12 }, tram: { rum: 0.25, whine: 11, car: 1300, wv: 0.035, gear: 48, joint: 0, clk: 0.15, horn: 'bell', ref: 9 } };
const TP_OF = RAIL_KEYS.map((k) => ({ T: TRAIN[RAILT[k].id], L: RAILT[k].L }));

// ------------------------------------------------------------------------------------------------ estado
const S = { on: false, ac: null, master: null, out: null, cab: null, cabIn: null, cabK: 0, cabSid: 0, cabBl: false, amb: null, ambG: null, noise: null, wk: false, back: 0, cam: null, V: [], T: [], byV: new Map(), byT: new Map(),
  vol: 1, lastF: null, lastUp: 0, lpos: [0, 0, 0], lvel: [0, 0, 0], hornT: 0, heard: new Set(), unlock: null, watch: 0, mute: false };

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
let seed = 7; const prand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// cada veículo tem o seu motor: comprimento do tubo, silencioso, ressonâncias, desequilíbrio dos cilindros e giro de
// marcha lenta variam pelo id (sempre o mesmo para o mesmo veículo); alguns têm escapamento esportivo (ou furado)
function engCfg(P, sid) {
  let x = Math.imul(sid | 0, 2654435761) >>> 0 || 1;
  const r = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  const loud = r() < P.loudP;
  return {
    cfg: {
      cyl: P.cyl, offs: P.offs || Array.from({ length: P.cyl }, (_, i) => i / P.cyl), cg: Array.from({ length: P.cyl }, () => 1 + P.imb * (r() * 2 - 1)),
      pipe: P.pipe * (0.85 + 0.3 * r()), pipe2: P.pipe2 * (0.8 + 0.4 * r()), refl: -(0.5 + 0.2 * r()), refl2: 0.3 + 0.15 * r(),
      muf: P.muf * (0.8 + 0.4 * r()) * (loud ? 1.9 : 1), f1: P.f1 * (0.85 + 0.3 * r()), q1: 2.5, g1: P.g1, f2: P.f2 * (0.85 + 0.3 * r()), q2: 3, g2: P.g2,
      noise: P.noise * (loud ? 1.4 : 1), jit: P.jit, tau: P.tau, ld0: P.ld0, knock: P.knock, kf: (P.kf || 2400) * (0.9 + 0.2 * r()), turbo: P.turbo, rmax: P.hiL, intake: P.intake, fi: P.fi, sq: r() < P.sqP ? 0.4 + 0.6 * r() : 0, sqf: P.sqf * (0.75 + 0.5 * r()),
    },
    idleK: 0.93 + 0.14 * r(), lv: (0.8 + 0.4 * r()) * (loud ? 1.8 : 1), drv: (P.drv0 || 0) + (1 - (P.drv0 || 0)) * r(),
    shv: r(), ped: 0.55 + 0.6 * r() ** 0.8, cl: r(),   // mão rápida ou lenta no câmbio, pé leve ou pesado, embreagem macia ou seca
  };
}

function noiseBuf(ac, ch = 1) {
  const len = ac.sampleRate * 3, b = ac.createBuffer(ch, len, ac.sampleRate);
  for (let c = 0; c < ch; c++) { const d = b.getChannelData(c); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1; }
  return b;
}
const loopNoise = (ac, buf = S.noise) => { const s = ac.createBufferSource(); s.buffer = buf; s.loop = true; s.start(0, Math.random() * buf.duration); return s; };
const osc = (ac, type, f) => { const o = ac.createOscillator(); if (type) o.type = type; o.frequency.value = f; o.start(); return o; };
const gain = (ac, v = 0) => { const g = ac.createGain(); g.gain.value = v; return g; };
const filt = (ac, type, f, Q = 0.7) => { const b = ac.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = Q; return b; };
const tgt = (p, v, t, k = 0.06) => { if (Number.isFinite(v)) p.setTargetAtTime(v, t, k); };

// ------------------------------------------------------------------------------------------------ vozes
// cadeia comum: tudo → mix → fade → ar (passa-baixas pela distância) → panner 3D → saída
function chain(ac) {
  const mix = gain(ac, 1.5), fade = gain(ac, 0), air = filt(ac, 'lowpass', 18000, 0.5), pan = ac.createPanner();
  pan.panningModel = 'HRTF'; pan.distanceModel = 'inverse'; pan.refDistance = 6; pan.rolloffFactor = 1.1; pan.maxDistance = 20000;
  mix.connect(fade).connect(air).connect(pan).connect(S.out);
  return { mix, fade, air, pan, bus: S.out };   // bus: para onde a voz sai (cabFrame troca a do próprio veículo)
}

function vehVoice(ac) {
  const c = chain(ac);
  const e = { ...c, sid: 0, on: false, rel: 0, P: null, acc: 2, x: 0, y: 0, z: 0, yaw: 0, v: 0, g: 0, fl: 0, wt: 0, ts: 0, a: 0, gear: 1, rpm: 800, dwell: false, moving: false, hornCD: 0, sh: 0, shD: 0, up: true, upJ: 1, rpmE: 800, drv: 0.5, shv: 0.5, ped: 1, cl: 0.5, lift: 0.08, eng: 0.15, idleK: 1, lv: 1 };
  e.wk = new AudioWorkletNode(ac, 'mg-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
  e.prm = Object.fromEntries(['on', 'rpm', 'load', 'dop', 'eng', 'tire', 'spd', 'brake', 'stop'].map((k) => [k, e.wk.parameters.get(k)]));
  e.wk.connect(c.mix);
  return e;
}

function trainVoice(ac) {
  const c = chain(ac);
  const e = { ...c, d: 1e4, sid: 0, on: false, rel: 0, T: null, L: 21, x: 0, y: 0, z: 0, v: 0, fx: 0, fz: 1, len: 0, back: 0, ts: 0, a: 0, dist: 0, bellT: 0 };
  e.nz = loopNoise(ac);
  e.ruLP = filt(ac, 'lowpass', 160, 0.9); e.ruG = gain(ac); e.nz.connect(e.ruLP).connect(e.ruG).connect(c.mix);       // rumor
  e.raBP = filt(ac, 'bandpass', 1100, 0.9); e.raG = gain(ac); e.nz.connect(e.raBP).connect(e.raG).connect(c.mix);     // roda no trilho
  // tração: o tom do inversor (portadora que muda de modo com a velocidade) e o engrenamento redutor
  e.inv = osc(ac, 'sine', 900); e.inv2 = osc(ac, 'triangle', 1800); e.inv2G = gain(ac, 0.25); e.whG = gain(ac);
  e.inv.connect(e.whG); e.inv2.connect(e.inv2G).connect(e.whG); e.whG.connect(c.mix);
  e.gm = osc(ac, 'sine', 300); e.gmG = gain(ac); e.gm.connect(e.gmG).connect(c.mix);
  e.sq = osc(ac, 'sine', 2900); e.sqG = gain(ac); e.sq.connect(e.sqG).connect(c.mix);                                  // freio chiando
  return e;
}

// ------------------------------------------------------------------------------------------------ eventos curtos
function burst(e, t0, { dur = 0.05, f = 1200, Q = 1.2, type = 'bandpass', lvl = 0.5, att = 0.002, rel = null }) {
  const ac = S.ac, s = ac.createBufferSource(); s.buffer = S.noise;
  const b = filt(ac, type, f, Q), g = gain(ac, 0);
  s.connect(b).connect(g).connect(e.mix);
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(lvl, t0 + att); g.gain.setTargetAtTime(0, t0 + att, rel ?? dur / 3);
  s.start(t0, Math.random() * 2); s.stop(t0 + att + (rel ?? dur / 3) * 6 + 0.05);
}
const airHiss = (e, t0, lvl = 0.35, len = 0.5) => burst(e, t0, { f: 3200, Q: 0.5, type: 'highpass', lvl, att: 0.015, rel: len / 3 });

function tones(e, t0, fs, { wave = 'square', dur = 0.35, lvl = 0.18, lp = 2500, att = 0.012, relT = 0.04, det = 0 }) {
  const ac = S.ac, lpf = filt(ac, 'lowpass', lp, 0.9), g = gain(ac, 0); lpf.connect(g).connect(e.mix);
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(lvl, t0 + att); g.gain.setValueAtTime(lvl, t0 + dur); g.gain.setTargetAtTime(0, t0 + dur, relT);
  for (const f of fs) {
    const o = ac.createOscillator(); o.type = wave; o.frequency.value = f * (1 + (Math.random() - 0.5) * det); o.connect(lpf);
    o.start(t0); o.stop(t0 + dur + relT * 8);
  }
}
function horn(e, kind, t0 = S.ac.currentTime) {
  const d = 0.18 + Math.random() * 0.45;
  if (kind === 'heavy') { tones(e, t0, [174, 220, 262], { wave: 'sawtooth', dur: d + 0.35, lvl: 0.16, lp: 1800, att: 0.05, relT: 0.08, det: 0.02 }); return; }
  if (kind === 'moto') { tones(e, t0, [560], { wave: 'square', dur: d, lvl: 0.1, lp: 2600 }); return; }
  const two = Math.random() < 0.35;   // às vezes dois toques
  tones(e, t0, [405, 510], { dur: d, lvl: 0.13, lp: 3000, det: 0.04 });
  if (two) tones(e, t0 + d + 0.12, [405, 510], { dur: 0.15, lvl: 0.13, lp: 3000, det: 0.04 });
}
function trainHorn(e, kind, t0 = S.ac.currentTime) {
  if (kind === 'bell') {   // sino do bonde: parciais inarmônicas, dois toques
    for (let k = 0; k < 2; k++) for (const [r, l] of [[1, 0.16], [2.76, 0.07], [5.4, 0.035]]) {
      const o = S.ac.createOscillator(), g = gain(S.ac, 0), t = t0 + k * 0.32; o.frequency.value = 880 * r; o.connect(g).connect(e.mix);
      g.gain.setValueAtTime(l, t); g.gain.setTargetAtTime(0, t + 0.005, 0.35 / r); o.start(t); o.stop(t + 2);
    }
    return;
  }
  if (kind === 'metro') { tones(e, t0, [660, 880], { wave: 'sawtooth', dur: 0.4, lvl: 0.07, lp: 2200, att: 0.03 }); return; }
  const ch = [311, 370, 466];   // trem: acorde de três cornetas, dois toques (um longo, um curto)
  tones(e, t0, ch, { wave: 'sawtooth', dur: 1.3, lvl: 0.18, lp: 1600, att: 0.08, relT: 0.12, det: 0.01 });
  tones(e, t0 + 1.75, ch, { wave: 'sawtooth', dur: 0.5, lvl: 0.18, lp: 1600, att: 0.08, relT: 0.12, det: 0.01 });
}

// ------------------------------------------------------------------------------------------------ início
function init() {
  if (S.ac) return true;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext; if (!AC) return false;
  const ac = (S.ac = new AC({ latencyHint: 'interactive' }));
  const comp = ac.createDynamicsCompressor(); comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 3; comp.attack.value = 0.003; comp.release.value = 0.3;
  // limitador: o compressor dá ganho de compensação e deixava picos passarem de 0 dB (estouro)
  const lim = ac.createDynamicsCompressor(); lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
  const trim = gain(ac, 0.7);
  S.master = gain(ac, 0); S.out = gain(ac, 1);
  S.master.connect(comp).connect(trim).connect(lim).connect(ac.destination);
  S.noise = noiseBuf(ac);
  // cabine: o de fora passa pela lataria (cabLP; aberta = 20 kHz, sem efeito); o motor do próprio veículo vai por own
  const C = (S.cab = { lp1: filt(ac, 'lowpass', 20000, 0.6), lp2: filt(ac, 'lowpass', 20000, 0.5), g: gain(ac, 1),
    own: gain(ac, 0.55), oLP: filt(ac, 'lowpass', 1300, 0.7), oSh: filt(ac, 'lowshelf', 160, 0.7),
    road: gain(ac, 0), rLP: filt(ac, 'lowpass', 170, 0.8), wind: gain(ac, 0), wBP: filt(ac, 'bandpass', 650, 0.5) });
  S.out.connect(C.lp1).connect(C.lp2).connect(C.g).connect(S.master);
  C.oSh.gain.value = 5; C.oLP.connect(C.oSh).connect(C.own).connect(S.master);
  const rn = loopNoise(ac); rn.connect(C.rLP).connect(C.road).connect(S.master); rn.connect(C.wBP).connect(C.wind).connect(S.master);
  // fundo da cidade: ruído estéreo grave, sem posição
  const amb = loopNoise(ac, noiseBuf(ac, 2)), lp = filt(ac, 'lowpass', 320, 0.5), lp2 = filt(ac, 'lowpass', 900, 0.5);
  S.ambG = gain(ac, 0); amb.connect(lp).connect(lp2).connect(S.ambG).connect(S.master);
  for (let i = 0; i < NT; i++) S.T.push(trainVoice(ac));
  // os motores rodam num AudioWorklet (precisa de https ou localhost); as vozes de veículo nascem quando ele carrega
  if (ac.audioWorklet) ac.audioWorklet.addModule(new URL('./engine-worklet.js', import.meta.url)).then(() => { for (let i = 0; i < NV; i++) S.V.push(vehVoice(ac)); S.wk = true; })
    .catch((err) => console.warn('som: motor (worklet) não carregou', err));
  else console.warn('som: sem AudioWorklet (a página precisa de https ou localhost): sem som de veículos');
  document.addEventListener('visibilitychange', () => { if (!S.ac) return; if (document.hidden) S.ac.suspend(); else if (S.on) S.ac.resume(); });
  return true;
}
// o navegador só deixa tocar depois de um gesto: o primeiro clique ou tecla cria (ou retoma) o contexto
function armUnlock() {
  if (S.unlock) return;
  S.unlock = () => {
    if (!S.on) return;
    if (init() && S.ac.state !== 'running') S.ac.resume();
    if (S.ac?.state === 'running') { for (const k of ['pointerdown', 'keydown']) window.removeEventListener(k, S.unlock, true); S.unlock = null; }
  };
  for (const k of ['pointerdown', 'keydown']) window.addEventListener(k, S.unlock, true);
}

export function soundEnable() {
  S.on = true; armUnlock(); S.unlock?.();
  if (S.ac && S.ac.state !== 'running' && navigator.userActivation?.hasBeenActive) S.ac.resume();
  if (!S.watch) S.watch = setInterval(() => {   // sem quadros (menu, trânsito desligado): silêncio
    if (S.ac && S.master && performance.now() - S.lastUp > 300) tgt(S.master.gain, 0, S.ac.currentTime, 0.1);
  }, 200);
}
export function soundDisable() {
  S.on = false;
  if (S.ac) { tgt(S.master.gain, 0, S.ac.currentTime, 0.05); setTimeout(() => { if (!S.on) S.ac.suspend(); }, 400); }
  clearInterval(S.watch); S.watch = 0;
}
export function soundVolume(v) { S.vol = v; }
/** clique no botão de som (é um gesto: o navegador deixa tocar) */
export function soundUnlock() { if (S.on && init() && S.ac.state !== 'running') S.ac.resume(); }
/** 'off' (camada desligada) · 'locked' (esperando um clique) · 'on'; vozes = fontes tocando agora */
export function soundState() {
  const st = !S.on ? 'off' : !S.ac || S.ac.state !== 'running' ? 'locked' : 'on';
  return { st, voices: S.V.filter((v) => v.on).length + S.T.filter((v) => v.on).length };
}
/** buzina do veículo dirigido (tecla G) */
export function soundHorn() {
  if (!S.ac || !S.on) return;
  const e = S.V.find((x) => x.on && x.fl & 2); if (e) horn(e, e.P.horn);
}

/** de dentro do veículo (câmera C): null = fora; senão { sid (a voz do próprio veículo), v (m/s), blink (a lâmpada
 *  do pisca acesa agora), fwd (m do ouvido até o motor, + = à frente), moto (sem cabine: só vento) } */
/** o mesmo câmbio e giro de motor, sem som (o painel de dentro com o som desligado ou o motor fora do alcance).
 *  st: estado que quem chama guarda; ty: id de VTYPES; v m/s; a: aceleração para a frente (m/s²); g: rampa */
export function rpmSilent(st, ty, sid, v, a, g, dt) {
  if (st.sid !== sid || !st.P) {
    const P = PROF[ty] || PROF.sedan, ec = engCfg(P, sid);
    Object.assign(st, { sid, P, acc: VTYPES.find((t) => t.id === ty)?.acc || 2, idleK: ec.idleK, drv: ec.drv, shv: ec.shv, ped: ec.ped, cl: ec.cl, gear: P.g0, sh: 0, shD: 0, rpmE: P.idle * ec.idleK, up: true, upJ: 1, lift: 0.08, eng: 0.15 });
  }
  const want = a < -0.4 ? 0 : clamp((a / (st.acc * 0.6) + g * 4) * st.ped + (v > 1 ? 0.22 : 0.05), 0, 1);
  gearbox(st, Math.abs(v), want, dt);
  return { rpm: st.rpmE, max: st.P.hiL, gear: st.gear, auto: st.P.tr === 'auto' };
}
export function soundCabin(c) { S.cabIn = c || null; }
/** giro do motor do veículo `sid` como o som o calcula (o conta-giros do painel), ou null se ele não tem voz */
export function soundRpm(sid) {
  const e = sid ? S.byV.get(sid) : null;
  return e && e.on && e.P ? { rpm: e.rpmE, max: e.P.hiL, gear: e.gear, auto: e.P.tr === 'auto' } : null;
}
function clickAt(t, f, lvl) {   // relé do pisca: um estalo curto e seco atrás do painel
  const ac = S.ac, s = ac.createBufferSource(); s.buffer = S.noise;
  const b = filt(ac, 'bandpass', f, 4), g = gain(ac, 0); s.connect(b).connect(g).connect(S.master);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(lvl, t + 0.001); g.gain.setTargetAtTime(0, t + 0.001, 0.006);
  s.start(t, Math.random() * 2); s.stop(t + 0.06);
}
function cabFrame(t) {
  const c = S.cabIn, C = S.cab, inCar = !!c && !c.moto, k = inCar ? 1 : 0;
  if (k !== S.cabK) { S.cabK = k; tgt(C.lp1.frequency, k ? 700 : 20000, t, 0.12); tgt(C.lp2.frequency, k ? 900 : 20000, t, 0.12); tgt(C.g.gain, k ? 0.5 : 1, t, 0.12); }
  S.cabSid = inCar ? c.sid : 0;
  // a voz do próprio veículo: dentro, pelo caminho do cofre; fora (ou outra voz), pelo de fora
  for (const e of S.V) {
    const own = e.on && e.sid === S.cabSid, want = own ? C.oLP : S.out;
    if (e.bus !== want) { if (e.bus) e.pan.disconnect(); e.pan.connect(want); e.bus = want; }
  }
  const v = c ? Math.abs(c.v) : 0;
  tgt(C.road.gain, inCar ? 0.09 * clamp(v / 25, 0, 1.4) ** 1.2 : 0, t, 0.3);
  tgt(C.rLP.frequency, 110 + v * 3, t, 0.3);
  tgt(C.wind.gain, c ? (inCar ? 0.025 : 0.06) * clamp(v / 30, 0, 1.5) ** 2 : 0, t, 0.3);
  tgt(C.wBP.frequency, inCar ? 450 + v * 8 : 900 + v * 20, t, 0.3);
  const bl = inCar && !!c.blink;
  if (bl !== S.cabBl) { S.cabBl = bl; clickAt(t + 0.005, bl ? 2600 : 1900, bl ? 0.5 : 0.35); }
}

// ------------------------------------------------------------------------------------------------ a cada quadro
const _f = { x: 0, y: 0, z: 0 }, _u = { x: 0, y: 0, z: 0 };
/** f: último quadro do worker (com f.snd) · ext: segundos desde ele (o mesmo adiantamento do desenho) · camera: dá a
 *  orientação do ouvinte · ear: {x,y,z,D,back}, o ouvido (na visada, perto da região enquadrada; earOf em life.js),
 *  D = distância da câmera ao chão enquadrado, back = quanto o ouvido está à frente da câmera */
export function soundFrame(f, ext, camera, dt, ear) {
  if (!S.on || !S.ac || S.ac.state !== 'running') return;
  const ac = S.ac, t = ac.currentTime, now = performance.now();
  S.lastUp = now;
  tgt(S.master.gain, S.mute ? 0 : 0.42 * S.vol, t, 0.15);   // folga: a soma de vários motores perto não satura o compressor
  // enquadramento: quanto mais longe a câmera do que ela mostra, mais baixo (e abafado, em place) o som da região
  const back = ear.back; S.back = back; S.cam = camera;
  tgt(S.out.gain, 1 / (1 + back / 350), t, 0.2);

  // ---- ouvinte: a câmera (posição, para onde olha, velocidade para o Doppler)
  const p = ear, L = ac.listener, lp = S.lpos, lv = S.lvel;
  if (dt > 0) {
    let vx = (p.x - lp[0]) / dt, vy = (p.y - lp[1]) / dt, vz = (p.z - lp[2]) / dt;
    const s2 = vx * vx + vy * vy + vz * vz;
    if (s2 > 200 * 200) vx = vy = vz = 0;   // salto (teletransporte, troca de cena)
    else if (s2 > 40 * 40) { const q = 40 / Math.sqrt(s2); vx *= q; vy *= q; vz *= q; }   // arrastar a vista não vira Doppler
    const k = Math.min(1, dt * 6); lv[0] += (vx - lv[0]) * k; lv[1] += (vy - lv[1]) * k; lv[2] += (vz - lv[2]) * k;
  }
  lp[0] = p.x; lp[1] = p.y; lp[2] = p.z;
  const e = camera.matrixWorld.elements; _f.x = -e[8]; _f.y = -e[9]; _f.z = -e[10]; _u.x = e[4]; _u.y = e[5]; _u.z = e[6];
  if (!Number.isFinite(p.x + p.y + p.z + _f.x + _f.y + _f.z)) return;
  if (L.positionX) {
    // em rampa curta: degraus a cada quadro na posição e na direção do ouvido estalam (distância e HRTF pulando)
    tgt(L.positionX, p.x, t, 0.03); tgt(L.positionY, p.y, t, 0.03); tgt(L.positionZ, p.z, t, 0.03);
    tgt(L.forwardX, _f.x, t, 0.03); tgt(L.forwardY, _f.y, t, 0.03); tgt(L.forwardZ, _f.z, t, 0.03);
    tgt(L.upX, _u.x, t, 0.03); tgt(L.upY, _u.y, t, 0.03); tgt(L.upZ, _u.z, t, 0.03);
  } else { L.setPosition(p.x, p.y, p.z); L.setOrientation(_f.x, _f.y, _f.z, _u.x, _u.y, _u.z); }

  const snd = f?.snd;
  if (snd && f !== S.lastF) { S.lastF = f; assign(snd, f.ts); }
  if (!snd) { for (const v of S.V) release(v); for (const v of S.T) release(v); }

  // ---- fundo da cidade: mais veículos, mais ruído; mais alto (câmera), mais longe e mais grave
  const dens = snd ? snd.dens : 0;
  tgt(S.ambG.gain, clamp(Math.sqrt(dens) * 0.022, 0, 0.18) / (1 + ear.D / 1200) * (S.cabK ? 0.45 : 1), t, 0.5);
  cabFrame(t);

  for (const v of S.V) if (v.on) vehUpdate(v, t, ext, dt);
  for (const v of S.T) if (v.on) trainUpdate(v, t, ext, dt);
}

// ---- fontes novas do worker → vozes (a mesma fonte fica na mesma voz enquanto estiver na lista)
function assign(snd, ts) {
  const seenV = new Set(), seenT = new Set();
  for (let i = 0; i < snd.nv; i++) {
    const o = i * 10, sid = snd.v[o]; seenV.add(sid);
    let e = S.byV.get(sid);
    if (!e) { if (!VP[snd.v[o + 1]]) continue; e = S.V.find((x) => !x.on); if (!e) continue; take(e, sid, S.byV); e.P = VP[snd.v[o + 1]].P; e.acc = VP[snd.v[o + 1]].acc; const ec = engCfg(e.P, sid); e.wk.port.postMessage(ec.cfg); e.idleK = ec.idleK; e.lv = ec.lv; e.scrR = 0; e.drv = ec.drv; e.shv = ec.shv; e.ped = ec.ped; e.cl = ec.cl; e.bmax = 0; e.gear = e.P.g0; e.sh = 0; e.rpmE = e.P.idle * ec.idleK; e.prm.on.setValueAtTime(1, S.ac.currentTime); e.pan.refDistance = e.P.ref * 1.2; e.a = 0; e.ts = -1; e.moving = snd.v[o + 6] > 1; e.dwell = !!(snd.v[o + 8] & 1); }
    if (e.rel) { e.rel = 0; tgt(e.fade.gain, 1, S.ac.currentTime, 0.1); }   // voltou à lista antes de sumir
    const v = snd.v[o + 6], dts = ts - e.ts;
    if (e.ts >= 0 && dts > 0.005) e.a += (clamp((v - e.v) / dts, -8, 6) - e.a) * Math.min(1, dts * 5);
    e.ts = ts; e.x = snd.v[o + 2]; e.y = snd.v[o + 3] + 0.6; e.z = snd.v[o + 4]; e.yaw = snd.v[o + 5]; e.v = v; e.g = snd.v[o + 7]; e.fl = snd.v[o + 8]; e.wt = snd.v[o + 9];
    vehEvents(e);
  }
  for (const e of S.V) if (e.on && !e.rel && !seenV.has(e.sid)) release(e);
  for (let i = 0; i < snd.nt; i++) {
    const o = i * 10, sid = snd.t[o]; seenT.add(sid);
    let e = S.byT.get(sid);
    if (!e) {
      e = S.T.find((x) => !x.on); if (!e) continue; take(e, sid, S.byT); const k = TP_OF[snd.t[o + 1]] || TP_OF[0];
      e.T = k.T; e.L = k.L; e.pan.refDistance = e.T.ref * 1.5; e.a = 0; e.ts = -1; e.dist = 0;
    }
    if (e.rel) { e.rel = 0; tgt(e.fade.gain, 1, S.ac.currentTime, 0.1); }
    const v = snd.t[o + 5], dts = ts - e.ts;
    if (e.ts >= 0 && dts > 0.005) e.a += (clamp((v - e.v) / dts, -3, 3) - e.a) * Math.min(1, dts * 3);
    e.ts = ts; e.x = snd.t[o + 2]; e.y = snd.t[o + 3]; e.z = snd.t[o + 4]; e.v = v; e.fx = snd.t[o + 6]; e.fz = snd.t[o + 7]; e.len = snd.t[o + 8]; e.back = snd.t[o + 9];
    trainEvents(e);
  }
  for (const e of S.T) if (e.on && !e.rel && !seenT.has(e.sid)) release(e);
}
function take(e, sid, map) {
  if (e.sid) map.delete(e.sid);
  e.sid = sid; e.on = true; e.rel = 0; map.set(sid, e);
  tgt(e.fade.gain, 1, S.ac.currentTime, 0.25);
}
function release(e) {
  if (!e.on || e.rel) return;
  e.rel = performance.now(); tgt(e.fade.gain, 0, S.ac.currentTime, 0.12);
}

// Doppler e absorção do ar para uma fonte em (x, y, z) com velocidade (vx, vy, vz): devolve o fator de frequência
// 0 no miolo da tela, sobe até 1 perto e além das bordas (e atrás da câmera)
function edgeOf(x, y, z) {
  const c = S.cam; if (!c || !c.isPerspectiveCamera) return 0;
  const m = c.matrixWorldInverse.elements;
  const vx = m[0] * x + m[4] * y + m[8] * z + m[12], vy = m[1] * x + m[5] * y + m[9] * z + m[13], vz = m[2] * x + m[6] * y + m[10] * z + m[14];
  if (vz > -0.5) return 1;   // atrás (ou rente) da câmera
  const ty = Math.tan((c.fov * Math.PI) / 360), r = Math.max(Math.abs(vx / (-vz * ty * c.aspect)), Math.abs(vy / (-vz * ty)));
  return clamp((r - 0.5) / 0.7, 0, 1);
}
function place(e, x, y, z, vx, vy, vz, t) {
  const lp = S.lpos, lv = S.lvel, dx = x - lp[0], dy = y - lp[1], dz = z - lp[2], d = Math.hypot(dx, dy, dz) || 1;
  const vs = (vx * dx + vy * dy + vz * dz) / d, vl = (lv[0] * dx + lv[1] * dy + lv[2] * dz) / d;   // + = afastando / indo na direção dela
  const k = clamp((SND_C + vl) / (SND_C + vs), 0.75, 1.35);
  const P = e.pan; tgt(P.positionX, x, t, 0.02); tgt(P.positionY, y, t, 0.02); tgt(P.positionZ, z, t, 0.02);
  if (e.sid && e.sid === S.cabSid) { tgt(e.air.frequency, 18000, t, 0.1); tgt(e.mix.gain, 1.5, t, 0.1); e.d = d; return k; }   // o próprio veículo, de dentro: o filtro é o do cofre (cabFrame)
  // bordas do quadro: o que está longe do centro da tela (ou fora dela) soa abafado e mais baixo; o centro fica nítido
  const ed = edgeOf(x, y, z);
  tgt(e.air.frequency, clamp(18000 * Math.exp(-(d + S.back) / 450) * (1 - 0.88 * ed), 450, 18000), t, 0.1);   // o ar até a câmera, não só até o ouvido
  tgt(e.mix.gain, 1.5 * (1 - 0.5 * ed), t, 0.1);
  e.d = d;
  return k;
}

// ---- veículo
function vehEvents(e) {
  const t = S.ac.currentTime, P = e.P;
  // ar do freio: o pesado acaba de parar
  if (P.air) {
    if (e.moving && e.v < 0.25) { const b = e.bmax || 0; e.moving = false; airHiss(e, t + 0.05, 0.1 + 0.32 * b, 0.3 + 0.4 * b); }   // quanto mais forte freou, mais ar
    else if (!e.moving && e.v > 1.5) { e.moving = true; e.bmax = 0; }
    const dw = !!(e.fl & 1);   // ônibus no ponto: porta abre (chiado) e, ao sair, fecha
    if (dw !== e.dwell) { e.dwell = dw; airHiss(e, t + (dw ? 0.6 : 0), 0.22, 0.7); burst(e, t + (dw ? 1.4 : 0.8), { f: 180, Q: 1, lvl: 0.35, dur: 0.12 }); }
  }
  // buzina: parado há tempo, fora do sinal (no Brasil, buzinar no congestionamento é de lei)
  const now = performance.now();
  if (!(e.fl & 6) && e.wt > 5 && now > S.hornT && now > e.hornCD && Math.random() < 0.06) {
    S.hornT = now + 2500 + Math.random() * 4000; e.hornCD = now + 9000; horn(e, P.horn, t + Math.random() * 0.3);
  }
}
// giro na marcha g (1 = primeira) a v m/s, com a embreagem acoplada
const wheelRpm = (P, g, v) => (v / (2 * Math.PI * P.r)) * 60 * P.gr[g - 1] * P.fd;

// câmbio e embreagem: decide a troca pelo giro e anda o giro do motor (e.rpmE) quadro a quadro; devolve a carga
function gearbox(e, v, load, dt) {
  const P = e.P, idle = P.idle * e.idleK, n = P.gr.length, man = P.tr !== 'auto';
  dt = Math.min(dt, 0.1);
  if (v < 0.3 && load < 0.3) { e.gear = P.g0; e.sh = 0; e.rpmE += (idle * (1 + 0.025 * Math.sin(performance.now() / 430)) - e.rpmE) * Math.min(1, dt * 4); return load; }
  if (e.sh > 0) {   // trocando
    e.sh -= dt;
    const el = e.shD - e.sh, tgt0 = Math.max(idle, wheelRpm(P, e.gear, v));
    if (!man) {   // automático: a relação muda em ~0,3 s com o pé no acelerador, o torque dá uma afundada
      e.rpmE += (tgt0 - e.rpmE) * Math.min(1, dt / 0.1);
      return load * 0.7;
    }
    const eng = e.sh < e.eng;   // fim da troca: soltando a embreagem (rápido e seco ou devagar e macio)
    if (eng) { e.rpmE += (tgt0 - e.rpmE) * Math.min(1, dt / (0.04 + 0.35 * e.eng)); return load * (1 - e.sh / e.eng); }
    if (e.up) { if (el > e.lift) e.rpmE = Math.max(idle, e.rpmE - P.dec * dt); return 0; }   // tirou o pé, pisou na embreagem: o giro cai solto
    e.rpmE = Math.min(tgt0 * 1.08, e.rpmE + P.dec * 1.6 * dt); return el < 0.2 ? 0.5 : 0;   // redução: acelerada para casar o giro
  }
  // fora da troca: o giro é o da roda (mais o deslize da embreagem ou do conversor na arrancada)
  let w = wheelRpm(P, e.gear, v);
  const upR = (P.up0 + (P.up1 - P.up0) * clamp(0.3 * load + 0.7 * e.drv ** 1.5 - 0.05, 0, 1)) * e.upJ;   // o temperamento pesa mais que o pé
  if (e.gear < n && w > upR && wheelRpm(P, e.gear + 1, v) > P.dn * 1.15) return startShift(e, e.gear + 1, true, load);
  const kick = load > 0.85 && e.gear > P.g0 && wheelRpm(P, e.gear - 1, v) < upR * 0.85 && w < (P.up0 + P.up1) * 0.4;
  if (e.gear > P.g0 && (w < P.dn * (load < 0.05 ? 0.8 : 1) || kick)) return startShift(e, e.gear - 1, false, load);
  const lr = idle + (P.launch - idle) * Math.sqrt(load);   // arrancada: o motor fica no giro de saída até a roda alcançar
  if (man) { if (e.gear === P.g0 && w < lr) w = w + (lr - w) * clamp(1 - w / lr, 0, 1) * 1.6; }
  else w = Math.max(w * (1 + 0.04 * load), lr * clamp(1.2 - w / (P.launch * 1.3), 0, 1));   // conversor patinando
  w = clamp(w, idle, P.hiL);
  e.rpmE += (w - e.rpmE) * Math.min(1, dt / 0.05);
  return load;
}
function startShift(e, g, up, load) {
  const P = e.P;
  e.gear = g; e.up = up; e.upJ = 0.88 + 0.24 * Math.random();   // o próximo ponto de troca nunca é igual
  // duração: a mão do motorista, mais a irregularidade de cada troca (às vezes erra o engate e demora)
  const rnd = Math.random(), hes = Math.random() < 0.1 ? 1.4 + 0.6 * Math.random() : 1;
  e.shD = e.sh = (P.sh1 + (P.sh0 - P.sh1) * e.shv) * (up ? 1 : 0.85) * (0.7 + 0.6 * rnd * rnd + 0.15 * Math.random()) * hes;
  e.lift = (0.05 + 0.15 * (1 - e.shv)) * (0.7 + 0.6 * Math.random());   // tempo para tirar o pé
  e.eng = Math.min(e.shD * 0.5, (0.1 + 0.35 * e.cl) * (0.7 + 0.6 * Math.random()));   // tempo para soltar a embreagem
  return P.tr === 'auto' ? load * 0.7 : 0;
}

function vehUpdate(e, t, ext, dt) {
  if (e.rel && performance.now() - e.rel > 600) { e.on = false; S.byV.delete(e.sid); e.sid = 0; e.prm.on.setValueAtTime(0, t + 0.05); return; }
  const P = e.P, v = Math.abs(e.v), sy = Math.sin(e.yaw), cy = Math.cos(e.yaw), adv = e.v * Math.min(ext + (e.rel ? (performance.now() - e.rel) / 1000 : 0), 0.6);
  // de dentro: o som sai do motor (fwd m à frente do ouvido; atrás, no ônibus), não do meio do veículo
  const c = S.cabIn, own = c && e.sid === S.cabSid, ox = own ? c.ex + sy * c.fwd - (e.x + sy * adv) : 0, oz = own ? c.ez + cy * c.fwd - (e.z + cy * adv) : 0, oy = own ? c.ey - 0.5 - (e.y + e.g * adv) : 0;
  const k = place(e, e.x + sy * adv + ox, e.y + e.g * adv + oy, e.z + cy * adv + oz, sy * e.v, e.g * e.v, cy * e.v, t);
  // carga: aceleração pedida (contra a do tipo), a rampa e o rolar em velocidade constante; freando, nada
  const want = e.a < -0.4 ? 0 : clamp((e.a / (e.acc * 0.6) + e.g * 4) * e.ped + (v > 1 ? 0.22 : 0.05), 0, 1);   // pé leve pede menos carga
  if (!e.upJ) e.upJ = 1;
  const load = gearbox(e, v, want, dt), rpm = e.rpmE, idle = P.idle * e.idleK;
  const rn = clamp((rpm - idle) / (P.hiL - idle), 0, 1);
  const brake = P.jake && e.a < -0.9 && v > 5 && !(e.sh > 0) ? 1 : 0;   // freio-motor da carreta
  const pr = e.prm;
  tgt(pr.rpm, rpm, t, 0.025); tgt(pr.load, brake ? 0.6 : load, t, 0.04); pr.brake.setValueAtTime(brake, t);
  tgt(pr.dop, k, t, 0.05); tgt(pr.spd, v, t, 0.1);
  const stop = v > 0.2 ? clamp((-e.a - 0.5) / (P.dmax - 0.5), 0, 1) : 0;   // intensidade da freada (0 = solto, 1 = a mais forte)
  tgt(pr.stop, stop, t, 0.05); if (stop > (e.bmax || 0)) e.bmax = stop;
  // pneu cantando é raro: sorteado uma vez por freada forte (8%)
  if (stop > 0.65 && !e.scrR) { e.scrR = 1; if (Math.random() < 0.08) e.wk.port.postMessage({ scr: 1 }); }
  else if (stop < 0.3 && e.scrR) { e.scrR = 0; e.wk.port.postMessage({ scr: 0 }); }
  const ivm = P.iv + (1 - P.iv) * clamp(rn * 3 + load * 1.5, 0, 1);   // parado: o ônibus ronca alto, o sedã quase some
  tgt(pr.eng, P.lvl * e.lv * ENG_N * ivm * (0.75 + 0.5 * rn), t, 0.08);
  tgt(pr.tire, P.tire * TIRE_N * clamp(v / 22, 0, 1.6) ** 1.1, t, 0.1);
}

// ---- trem
function trainEvents(e) {
  const now = performance.now(), t = S.ac.currentTime;
  if (!S.heard.has(e.sid)) {   // primeira vez que ouvimos esta composição: chegando, buzina (o trem) ou sino (o bonde)
    S.heard.add(e.sid); if (S.heard.size > 200) S.heard.delete(S.heard.values().next().value);
    const lp = S.lpos, ahead = (lp[0] - e.x) * e.fx + (lp[2] - e.z) * e.fz > 0;
    if (ahead && e.v > 3 && Math.random() < (e.T.horn === 'train' ? 0.7 : 0.45)) trainHorn(e, e.T.horn, t + 0.3 + Math.random());
    e.bellT = now + 15000;
  } else if (e.T.horn === 'bell' && now > e.bellT && e.d < 120) { e.bellT = now + 12000 + Math.random() * 20000; if (Math.random() < 0.5) trainHorn(e, 'bell', t); }
}
function trainUpdate(e, t, ext, dt) {
  if (e.rel && performance.now() - e.rel > 600) { e.on = false; S.byT.delete(e.sid); e.sid = 0; return; }
  const T = e.T, v = e.v, adv = v * Math.min(ext, 0.6);
  // o ponto mais perto anda com o trem só enquanto a frente ainda não passou da câmera; ao lado, fica parado
  const alongside = e.back > 1 && e.back < e.len - 1, ax = alongside ? 0 : adv;
  const k = place(e, e.x + e.fx * ax, e.y, e.z + e.fz * ax, alongside ? 0 : e.fx * v, 0, alongside ? 0 : e.fz * v, t);
  const s = clamp(v / 20, 0, 1.5), drive = e.a > 0.05 ? 1 : e.a < -0.1 ? 0.25 : 0.55;
  tgt(e.ruG.gain, T.rum * s ** 1.2, t, 0.2); tgt(e.ruLP.frequency, (110 + v * 4) * k, t, 0.2);
  tgt(e.raG.gain, 0.12 * s ** 1.5, t, 0.2); tgt(e.raBP.frequency, (700 + v * 30) * k, t, 0.2);
  // inversor: até certa velocidade a portadora é fixa (assíncrono); depois ela trava em múltiplos da frequência do
  // motor (27, 15, 9, 5, 3 pulsos), por isso o tom sobe e cai em degraus ao arrancar; no fim, só o zumbido do motor
  const fm = v * T.whine, car = T.car;
  let fi = car; for (const np of [27, 15, 9, 5, 3]) if (fm * np >= car * 0.55) { fi = fm * np; break; }
  if (fm * 3 > car * 1.6) fi = fm * 6;
  tgt(e.inv.frequency, fi * k, t, 0.03); tgt(e.inv2.frequency, fi * 2 * k, t, 0.03);
  tgt(e.whG.gain, v > 0.3 ? T.wv * drive * (v < 25 ? 1 : 0.6) : 0, t, 0.15);
  tgt(e.gm.frequency, Math.max(20, v * T.gear) * k, t, 0.1); tgt(e.gmG.gain, 0.025 * clamp(v / 15, 0, 1) * (0.5 + drive), t, 0.2);
  tgt(e.sqG.gain, e.a < -0.25 && v > 0.5 && v < 9 ? 0.035 : 0, t, 0.15);
  tgt(e.nz.playbackRate, k, t, 0.1);
  // juntas do trilho: a cada vagão que passa, os quatro eixos do engate ("tá-dum, tá-dum")
  if (T.joint && v > 1 && !e.rel) {
    e.dist += v * dt; const pitch = e.L + 0.5;
    if (e.dist >= pitch) {
      e.dist %= pitch;
      const lvl = T.clk * (alongside ? 1 : 0.45) * clamp(s, 0.3, 1.2), t0 = t + 0.02;
      for (const off of [0, 2.5, 7.5, 10]) burst(e, t0 + off / v, { f: 900 + Math.random() * 500, Q: 1.1, lvl: lvl * (0.8 + Math.random() * 0.4), dur: 0.06 });
    }
  }
}
