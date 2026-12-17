// MOTOR DE COMBUSTÃO + PNEUS (AudioWorklet do som do trânsito; uma instância por voz de veículo, ver sound.js)
//
// Síntese com base física, amostra a amostra:
//  · cada cilindro, no seu ângulo do ciclo de 4 tempos, solta um PULSO de pressão no escapamento (forma alfa,
//    t·e^(-t/τ), feita com dois passa-baixas iguais em cascata). A amplitude vem da carga, de um desequilíbrio fixo
//    por cilindro e de um sorteio a cada explosão: é essa irregularidade que tira o "zumbido de sintetizador".
//    A combustão é ruidosa: o pulso modula ruído branco.
//  · coletor (reflexão curta) e tubo do escapamento como GUIA DE ONDA: atraso de ida e volta 2L/c, extremidade
//    aberta (reflexão negativa) com perda nos agudos. O comprimento do tubo dá as ressonâncias de cada veículo.
//  · silencioso (dois passa-baixas, abre com a carga) e duas ressonâncias da carroceria/caixa.
//  · diesel: a "batida" da combustão é um estalo curto que sai pelo bloco (ressoa em 2–3 kHz), forte em marcha lenta.
//  · turbo: assobio (ruído em banda estreita) que sobe com a pressão, e o "tsss" da válvula de alívio ao tirar o pé.
//  · freio-motor (carreta): pulsos curtos e fortes, silencioso aberto ("brrrap").
//  · pneus: ruído rosa em duas faixas (rolagem ~0,5–1,5 kHz e o ronco grave), com a textura do asfalto variando.
//  · freio (stop 0..1 = intensidade da freada): atrito das pastilhas (cresce com a força e a velocidade); chiado
//    tonal perto de parar, só nos veículos que chiam (c.sq, tom c.sqf); freada forte: pneu cantando, pulsado pelo ABS.
// Parâmetros (k-rate, alisados no lado principal): on, rpm, load 0..1, dop (Doppler), eng/tire (volumes), spd (m/s),
// brake (freio-motor). A forma do motor chega pela porta (cfg) quando a voz é atribuída a um veículo.

const TAU = Math.PI * 2, C = 343, DL = 4096, LP = 0, HP = 1, BP = 2;

class BQ {   // biquad RBJ, forma direta II transposta
  constructor() { this.b0 = 1; this.b1 = this.b2 = this.a1 = this.a2 = 0; this.z1 = this.z2 = 0; }
  set(type, f, Q) {
    const w = (TAU * Math.min(Math.max(f, 10), sampleRate * 0.45)) / sampleRate, cs = Math.cos(w), al = Math.sin(w) / (2 * Q);
    let b0, b1, b2;
    if (type === LP) { b0 = b2 = (1 - cs) / 2; b1 = 1 - cs; }
    else if (type === HP) { b0 = b2 = (1 + cs) / 2; b1 = -(1 + cs); }
    else { b0 = al; b1 = 0; b2 = -al; }   // passa-faixa, 0 dB no pico
    const a0 = 1 + al;
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = (-2 * cs) / a0; this.a2 = (1 - al) / a0;
  }
  run(x) { const y = this.b0 * x + this.z1; this.z1 = this.b1 * x - this.a1 * y + this.z2; this.z2 = this.b2 * x - this.a2 * y; return y; }
  reset() { this.z1 = this.z2 = 0; }
}

class Engine extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const k = (name, defaultValue, maxValue) => ({ name, defaultValue, minValue: 0, maxValue, automationRate: 'k-rate' });
    return [k('on', 0, 1), k('rpm', 800, 20000), k('load', 0, 1), k('dop', 1, 2), k('eng', 0, 8), k('tire', 0, 8), k('spd', 0, 120), k('brake', 0, 1), k('stop', 0, 1)];
  }
  constructor() {
    super();
    this.c = null; this.s = ((Math.random() * 4294967295) >>> 0) || 1;
    this.d1 = new Float32Array(DL); this.d2 = new Float32Array(DL);
    this.f = Array.from({ length: 13 }, () => new BQ());
    this.clear();
    this.port.onmessage = (ev) => { if ('scr' in ev.data) { this.scrOK = ev.data.scr; return; } this.scrOK = 0; this.c = ev.data; this.clear(); this.egP = this.tAP = undefined; this.ph = Math.random(); };
  }
  clear() {
    this.w = 0; this.ph = 0; this.j = 0; this.e1 = this.e2 = this.ke = this.lpL = 0; this.boost = 0; this.bov = 0; this.lastLoad = 0;
    this.p0 = this.p1 = this.p2 = 0; this.slow = 0; this.lw = 0; this.sqPh = 0; this.vib = 0; this.abs = 0;
    this.d1.fill(0); this.d2.fill(0); for (const f of this.f) f.reset();
  }
  rnd() { let x = this.s; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.s = x >>> 0; return this.s / 2147483648 - 1; }   // −1..1

  process(_in, outputs, P) {
    const out = outputs[0] && outputs[0][0]; if (!out) return true;
    const c = this.c;
    if (!c || P.on[0] < 0.5) { out.fill(0); return true; }
    const n = out.length, sr = sampleRate, f = this.f;
    const rpm = Math.max(P.rpm[0], 1), load = P.load[0], dop = Math.min(Math.max(P.dop[0], 0.5), 2), eg = P.eng[0], tg = P.tire[0], spd = P.spd[0], brk = P.brake[0] > 0.5, stop = P.stop[0];

    // pulso: largura proporcional ao intervalo entre explosões (limitada), mais estreito no freio-motor
    const fire = (rpm / 60) * (c.cyl / 2);
    let tau = Math.min(Math.max(c.tau / fire, 0.0006), 0.006) / dop; if (brk) tau *= 0.45;
    const a = Math.exp(-1 / (tau * sr)), ia = 1 - a, norm = tau * sr * Math.E;   // pico do pulso = amplitude pedida
    const dph = ((rpm / 120) * dop) / sr;                                         // ciclo de 4 tempos = 2 voltas
    const D1 = Math.min(DL - 1, Math.max(8, Math.round(((2 * c.pipe) / C) * sr)));
    const D2 = Math.min(DL - 1, Math.max(4, Math.round(((2 * c.pipe2) / C) * sr)));

    const muf = c.muf * (1 + 1.4 * load) * (brk ? 2.6 : 1) * dop;
    f[0].set(LP, muf, 0.7); f[1].set(LP, muf * 1.7, 0.6);
    f[2].set(BP, c.f1 * dop, c.q1); f[3].set(BP, c.f2 * dop, c.q2);
    if (c.knock) f[4].set(BP, c.kf * dop, 2.2);
    if (c.intake) f[5].set(BP, c.fi * dop, 1.1);
    // turbo: enche devagar com carga e giro, esvazia rápido; tirar o pé com pressão alta abre a válvula de alívio
    const want = c.turbo ? load * Math.min(1, (rpm / c.rmax) * 1.4) : 0;
    this.boost += (want - this.boost) * (want > this.boost ? 0.004 : 0.03);
    if (c.turbo) {
      f[6].set(BP, (1400 + 5200 * this.boost) * dop, 16);
      if (this.lastLoad > 0.45 && load < 0.12 && this.boost > 0.3) this.bov = Math.max(this.bov, this.boost);
    }
    this.lastLoad = load;
    f[7].set(BP, (380 + 17 * spd) * dop, 0.65);   // rolagem do pneu
    f[8].set(LP, 150 * dop, 0.7);                  // ronco grave do pneu
    f[9].set(HP, 26, 0.7);                         // tira o nível contínuo dos pulsos
    this.slow += (this.rnd() * 0.6 - this.slow) * 0.03;   // textura do asfalto (varia a cada bloco)
    // freio: atrito ∝ força × velocidade; chiado só bem perto de parar; pneu cantando acima de ~65% da força máxima
    const fric = stop > 0.02 ? 0.16 * stop * Math.min(1, spd / 10) : 0;
    const sqA = c.sq && spd > 0.2 && spd < 7 ? 0.12 * c.sq * stop ** 1.5 * (1 - spd / 7) * Math.min(1, spd / 0.8) : 0;
    const scr = this.scrOK && spd > 1.5 ? 0.55 * Math.max(0, (stop - 0.65) / 0.35) * Math.min(1, spd / 6) : 0;
    if (fric) f[10].set(BP, (500 + 20 * spd) * dop, 0.8);
    if (scr) { f[11].set(BP, (1250 + 25 * spd) * dop, 7); f[12].set(BP, 2600 * dop, 9); }
    this.vib += (5.5 * TAU) / sr * n;   // vibrato do chiado
    const sqF = c.sqf * dop * (1 + 0.012 * Math.sin(this.vib)) / sr, absF = (14 * TAU) / sr;

    const kA = Math.exp(-1 / (0.00035 * sr)), bovD = Math.exp(-1 / (0.14 * sr));
    const ld = brk ? 1.3 : c.ld0 + (1 - c.ld0) * load;   // carga mínima: o diesel bate forte mesmo em marcha lenta
    const knock = c.knock * (brk ? 0.15 : 1.15 - 0.6 * load), nz = c.noise * (brk ? 1.7 : 1);
    const refl = c.refl, r2 = c.refl2, g1 = c.g1, g2 = c.g2, jit = c.jit, intake = c.intake * (0.2 + load), tb = c.turbo * this.boost;
    const eg0 = this.egP ?? eg, deg = (eg - eg0) / n, tA0 = this.tAP ?? tg * (1 + this.slow), tA1 = tg * (1 + this.slow), dtA = (tA1 - tA0) / n; this.egP = eg; this.tAP = tA1;
    let egI = eg0, tAmp = tA0; const cyl = c.cyl, offs = c.offs, cg = c.cg, d1 = this.d1, d2 = this.d2;
    let ph = this.ph, j = this.j, e1 = this.e1, e2 = this.e2, ke = this.ke, lpL = this.lpL, w = this.w, bov = this.bov;
    let p0 = this.p0, p1 = this.p1, p2 = this.p2, lw = this.lw, sqPh = this.sqPh, abs = this.abs;

    for (let i = 0; i < n; i++) {
      ph += dph;
      if (ph >= 1) { ph -= 1; j = 0; }
      let imp = 0, kimp = 0;
      while (j < cyl && ph >= offs[j]) {   // explosão do cilindro j
        const r = this.rnd() + this.rnd();
        imp += cg[j] * ld * (1 + jit * r) * norm;
        kimp += knock * (0.65 + 0.35 * r);
        j++;
      }
      e1 = a * e1 + ia * imp; e2 = a * e2 + ia * e1;
      const wn = this.rnd();
      const src = e2 * (1 + nz * wn);
      // coletor e tubo (guia de onda com perda)
      let r = w - D2; if (r < 0) r += DL;
      const m = src + r2 * d2[r]; d2[w] = m;
      r = w - D1; if (r < 0) r += DL;
      lpL += 0.45 * (d1[r] - lpL);
      const p = m + refl * lpL; d1[w] = p;
      w = (w + 1) & (DL - 1);
      const mf = f[1].run(f[0].run(p));
      let y = mf + g1 * f[2].run(mf) + g2 * f[3].run(mf);
      if (knock > 0) { ke = kA * ke + kimp; y += f[4].run(ke * wn) * 1.6; }
      if (intake > 0) y += f[5].run(e2 * wn) * intake;
      if (tb > 0.002) y += f[6].run(wn) * tb * 6;
      if (bov > 0.002) { y += (wn - lw) * bov * 0.12; bov *= bovD; }
      lw = wn;
      egI += deg; tAmp += dtA;
      y = f[9].run(y) * egI;
      if (tAmp > 0.0005) {   // ruído rosa (filtro de Paul Kellet)
        const w2 = this.rnd();
        p0 = 0.99765 * p0 + w2 * 0.099046; p1 = 0.963 * p1 + w2 * 0.2965164; p2 = 0.57 * p2 + w2 * 1.0526913;
        const pk = (p0 + p1 + p2 + w2 * 0.1848) * 0.2;
        y += (f[7].run(pk) * 1.5 + f[8].run(pk) * 0.8) * tAmp;
      }
      if (fric) y += f[10].run(wn) * fric;
      if (sqA) { sqPh += sqF; if (sqPh > 1) sqPh -= 1; y += (Math.sin(TAU * sqPh) + 0.3 * Math.sin(2 * TAU * sqPh)) * sqA; }
      if (scr) { abs += absF; const pulse = 0.55 + 0.45 * Math.sin(abs); y += (f[11].run(wn) * 1.6 + f[12].run(wn)) * scr * pulse * 3; }
      out[i] = y / (1 + Math.abs(y) * 0.12);   // saturação bem suave (o limitador no fim da cadeia cuida dos picos)
    }
    this.ph = ph; this.j = j; this.e1 = e1; this.e2 = e2; this.ke = ke; this.lpL = lpL; this.w = w; this.bov = bov;
    this.p0 = p0; this.p1 = p1; this.p2 = p2; this.lw = lw; this.sqPh = sqPh; this.abs = abs % TAU;
    return true;
  }
}
registerProcessor('mg-engine', Engine);
