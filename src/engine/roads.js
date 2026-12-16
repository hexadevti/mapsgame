// Ruas realistas (camada "Ruas realistas"): asfalto low-poly com sinalização horizontal, pontes e viadutos
// com laje, guarda-corpo e pilares, rampas de acesso com muro de arrimo e túneis com trincheira, emboque e
// interior escuro. Roda dentro do worker.
//
// O perfil vertical é calculado UMA vez por tile vetorial (z14), em coordenadas do tile: os 16 blocos z16
// dentro dele usam o mesmo perfil, então pontes e rampas concordam nas emendas entre blocos.
//
// Regras (dados ambíguos → solução conservadora):
//  - seção transversal: largura = faixas × largura de faixa + acostamento, por classe e mão (SECTION);
//    a sinalização horizontal sai das faixas (amarelo entre sentidos, branco entre faixas e nas bordas).
//  - greide: um grafo só (chão + pontes). Nó em comum = mesma cota; cruzamento sem nó = desnível, com o
//    `layer` dizendo quem passa por cima. Ponte é reta entre os encontros; só sobe o que o gabarito exige
//    (5,5 m sobre via, 6,8 m sobre trilho, + laje). Ponte sem nada identificado embaixo não ganha lombada.
//  - a cota exigida desce pelo grafo com a rampa máxima da classe (GRADE) e concordância vertical em S.
//  - cruzamento em nível: a pista do braço acaba na borda da via cruzada (+ raio de esquina); retenção só
//    no braço de classe menor.
//  - aterro: via elevada que não é ponte (rampa de acesso de viaduto, alça) se apoia em ATERRO sempre que há
//    espaço, como na obra real (terra é mais barata que estrutura): talude de 1 na vertical para 1,5 na
//    horizontal, gramado, da borda da pista até o chão. Cada lado decide sozinho: se a faixa do talude cai em
//    prédio, água, outra via ou trilho, ou o aterro passaria de 10 m de altura, aquele lado ganha muro de
//    arrimo. Onde talude e muro se encontram, um muro de ala fecha a ponta do aterro. Aterro com mais de
//    ~3 m de altura ganha defensa metálica na borda (no muro continua o guarda-corpo de concreto).
//  - túnel: só vias de verdade (não serviço/trilha) com 30 m ou mais; o resto continua de fora, como antes.
//    Perfil calculado no grafo dos túneis (pedaços emendados = um túnel só), com quatro regras:
//     T1. continuidade: na boca o túnel tem exatamente a cota final da via de acesso. A via nem sempre consegue
//         descer tudo (cruzamento em nível perto, rampa da classe): o túnel parte de onde ela chegou.
//     T2. greide: reta entre as bocas; só desce mais onde a cobertura exige, e nunca acima do limite de rampa
//         da classe. Não acompanha as ondulações do morro.
//     T3. cobertura: o teto (5,6 m de gabarito) fica 1,9 m abaixo do chão e 1 m abaixo do piso de toda via que
//         cruza por cima. Exceção: o corte de emboque, os primeiros 30 m a partir de cada boca.
//     T5. só o trecho exclusivo do túnel desce: o primeiro entroncamento a partir da boca fica no chão (a pista
//         que se junta ali é a lateral de superfície). Trecho curto: a boca fica rasa e o túnel termina de descer
//         por dentro.
//     T4. boca: a via de acesso desce em trincheira só o que o terreno não sobe no corte de emboque. Chão plano
//         (passagem subterrânea): desce a profundidade inteira. Encosta de morro: entra no nível do chão.
//    Desenho: caixa fechada só onde há terra sobre o teto; o resto é trincheira a céu aberto (furo no chão +
//    muros de contenção), com parede de emboque onde a caixa começa. Túnel nunca aparece acima da terra.

const KVERT = 0.008;     // curva vertical mínima das estruturas: a rampa muda no máximo 0,8 % por metro
// curva vertical da PLATAFORMA no chão, por classe (DNIT/AASHTO: o parâmetro K = metros por 1 % de variação de
// rampa cresce com a velocidade de projeto; aqui a taxa 1/(100 K)). Rua local 30 km/h K~2,5; coletora 40-50 km/h
// K~3,5-4; arterial/expressa K~5. Mais brando que isso o greide copiava as ondulações do relevo.
const KPLAT = { motorway: 0.002, trunk: 0.002, primary: 0.002, secondary: 0.0025, tertiary: 0.003, minor: 0.004, busway: 0.003, ramp: 0.004 };
const CROSS = 0.08;      // caimento máximo da seção transversal (superelevação máxima de norma, DNIT/AASHTO)
const DENS = 8;          // m entre pontos ao longo das vias
// limite rígido de declividade: em trecho apertado a rampa pode chegar a GLIM x a rampa de projeto da classe
// (via larga 5% -> 8%; arterial 6% -> 9,6%; alça 8% -> 12,8%; rua local 9% -> 14,4%). Nada passa disso: o que
// faltar sai da altura da obra, nunca vira parede. Conferido no fim do modelo (regra de continuidade C4).
export const GLIM = 1.6;
// rampa máxima do greide por classe (via expressa suave, rua local pode ser íngreme; alça até 8%; trilho 3%)
export const GRADE = { motorway: 0.05, trunk: 0.05, primary: 0.06, secondary: 0.07, tertiary: 0.08, minor: 0.09, busway: 0.07, service: 0.1, track: 0.1, pedestrian: 0.1, rail: 0.03 };
// seção transversal: [faixas, largura] em mão única e em mão dupla. A largura é faixas + acostamento/sarjeta.
// Via de mão única de classe alta é uma das pistas de uma via dupla: cada sentido tem o seu desenho no mapa.
const SECTION = { motorway: [3, 12.5, 4, 16], trunk: [3, 11.5, 4, 15], primary: [3, 10, 4, 13], secondary: [2, 8, 2, 9], tertiary: [2, 7.5, 2, 8], minor: [1, 6, 2, 6.5], busway: [1, 4, 2, 7] };
// FAIXA DE ESTACIONAMENTO (estacionamento paralelo ao meio-fio, CTB e Manual Brasileiro de Sinalização, vol. IV):
//  E1. faixa junto ao meio-fio, de cada lado, FORA das faixas de rolamento: a pista fica mais larga e as faixas
//      de rolamento continuam com a mesma largura, no mesmo lugar (centradas no eixo). 2,2 m em rua local e
//      2,5 m em coletora/arterial.
//  E2. só em via urbana de superfície: rua local e terciária (mão dupla ou única) e secundária/primária de mão
//      dupla. Mão única de classe alta é uma das pistas de uma avenida dividida (do outro lado está o canteiro):
//      fica sem. Via expressa, alça, ponte, viaduto e túnel nunca têm (CTB art. 181, XVIII).
//  E3. vaga de 5,5 m (CET-SP); nenhuma a menos de 5 m do bordo da via transversal (CTB art. 181, I), nem onde a
//      faixa encosta em outra pista ou no canto de um cruzamento (ver VAGAS NA RUA, em buildRoads).
export const PARK_L = 5.5;
export function parkLane(key, p) {
  if (p.ramp || p.brunnel === 'bridge' || p.brunnel === 'tunnel') return 0;
  const ow = p.oneway === 1 || p.oneway === -1;
  if (key === 'minor') return 2.2;
  if (key === 'tertiary') return 2.5;
  if (key === 'secondary' || key === 'primary') return ow ? 0 : 2.5;
  return 0;
}
export function section(key, p) {
  const st = STYLE[key], S = SECTION[key];
  if (!S) return { lanes: 1, w: st.w, lw: st.w, pk: 0 };
  const ow = p.oneway === 1 || p.oneway === -1;
  let lanes = ow ? S[0] : S[2], w = ow ? S[1] : S[3];
  if (p.ramp) { lanes = ow ? 1 : 2; w = ow ? (st.rank >= 5 ? 6.5 : 5) : 7.5; } // alça: uma faixa larga + acostamentos
  const pk = parkLane(key, p);
  return { lanes, w: w + 2 * pk, lw: Math.min(3.6, (w - (st.rank >= 5 ? 1.8 : 0.6)) / lanes), pk };
}
// asfalto é um material só: toda pista de rua tem a MESMA cor (tom por via ou por classe virava mancha onde as
// pistas se sobrepõem: emendas, alças, cruzamentos). Só muda o que é outro material (terra, calçadão, trilho).
const ASPHALT = '#8f9297';
const paveCol = (ln) => (ln.st.rail || ln.key === 'track' || ln.key === 'pedestrian' ? ln.st.col : ASPHALT);
const DECK_T = 1.1;      // espessura da laje
const PAR_H = 0.95, PAR_W = 0.3; // guarda-corpo
const EDGE = 0.15;        // m para fora da borda: onde se decide se ali é borda da plataforma
const TUN_D = 7.5;       // profundidade do greide dentro do túnel: gabarito + 1,9 m de cobertura
const TUN_CL = 5.6;      // altura do teto do túnel
const PIER_STEP = 30;
const FILL_SLOPE = 1.5;   // talude do aterro: metros na horizontal por metro de altura
const FILL_MAX = 10;      // m: acima disso o aterro pediria banquetas; fica o muro
const RAIL_H = 0.75;      // defensa metálica

export const STYLE = {
  motorway: { w: 11, rank: 6, col: '#6c6d70' },
  trunk: { w: 10.5, rank: 5, col: '#6e6f72' },
  primary: { w: 10, rank: 4, col: '#717275' },
  secondary: { w: 9, rank: 3, col: '#747578' },
  tertiary: { w: 8, rank: 2, col: '#77787a' },
  minor: { w: 6.5, rank: 1, col: '#7c7c7d' },
  busway: { w: 6.5, rank: 1, col: '#88888a' },
  service: { w: 4, rank: 0, col: '#828283' },
  track: { w: 3, rank: 0, col: '#a99b7f' },
  pedestrian: { w: 5, rank: 0, col: '#bdb6a8' },
  rail: { w: 3.4, rank: -1, col: '#8e8881', rail: true },
};
export const TUNNEL_OK = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'busway', 'rail']);
const C = {
  white: '#eeebe2', yellow: '#e2b93b', steel: '#55524e',
  concrete: '#bdb9b0', concreteDark: '#8f8c86', pier: '#aaa69e', retain: '#b3aea4', fill: '#a9c48c',
  tunRoad: '#3d3f42', tunWall: '#3b3c3e', tunCeil: '#2c2d2f', portal: '#a29e96',
};

export function classify(p) {
  let key = p.class;
  if (key === 'path') key = p.subclass === 'pedestrian' ? 'pedestrian' : null;
  if (key === 'transit') key = 'rail';
  return key && STYLE[key] ? key : null;
}

// ---------------------------------------------------------------- modelo por tile (coordenadas do tile)
const models = new Map();
/**
 * getTiles: async () => [{dx, dy, layers}] (central + 8 vizinhos);
 * makeG: async () => (u, v) => altura do relevo (m) em unidades do tile vetorial central (vale fora dele também).
 */
export function roadModel(key, getTiles, mRaw, makeG) {
  let p = models.get(key);
  if (p) { models.delete(key); models.set(key, p); } // LRU: o usado agora é o último a sair
  else {
    p = Promise.all([getTiles(), makeG()]).then(([tiles, G]) => {
      const model = buildModel(tiles, G, mRaw);
      // regra de continuidade violada: avisa com a coordenada de cada ponto (tile z/x/y na chave)
      if (model.breaks?.length) {
        const [z, tx, ty] = key.split('/').map(Number), n = 2 ** z;
        console.warn(`[ruas] continuidade: ${model.breaks.length} violação(ões) corrigida(s) no tile ${z}/${tx}/${ty}`);
        for (const b of model.breaks.slice(0, 20)) {
          const lng = (tx + b.x / model.ext) / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + b.y / model.ext) / n))) * 180 / Math.PI;
          console.warn(`  ${b.t}: ${lat.toFixed(6)},${lng.toFixed(6)} (${b.d.toFixed(1)} m, cota ${b.z.toFixed(1)} m)`);
        }
      }
      // fases lentas (> 5 s no total) vão para o console, com as três mais pesadas
      const tot = model.prof?.reduce((t, [n, ms]) => (n.startsWith('2ª:') ? t : t + ms), 0) || 0;
      if (tot > 5000) console.info(`[ruas] modelo ${key}: ${(tot / 1000).toFixed(1)} s — ` + model.prof.filter(([n]) => !n.startsWith('2ª:')).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, ms]) => `${n} ${(ms / 1000).toFixed(1)} s`).join(', '));
      return model;
    });
    p.catch(() => models.delete(key));
    models.set(key, p);
    while (models.size > 2) models.delete(models.keys().next().value);
  }
  return p;
}

// tiles: [{ dx, dy, layers }] — o tile central (0,0) e os 8 vizinhos. Cada tile entra recortado na própria
// área (sem a margem do MVT, que duplicaria vias) e deslocado para as coordenadas do central: as vias que
// cruzam a divisa viram pedaços que se encontram no mesmo ponto, e o grafo/rampas/pontes atravessam a divisa.
// ---- laços da 2ª escala (fora de buildModel, que é grande demais para o compilador otimizante do V8)
// pista dupla: a seção continua sendo uma cota só; vértice preso ao plano de uma via maior manda no outro
function twinPass(TW, isCon, ZV) {
  let mx = 0;
  for (let k = 0; k < TW.length; k += 2) {
    const a = TW[k], b = TW[k + 1], d = ZV[a] - ZV[b];
    if ((isCon[a] && isCon[b]) || d === 0) continue;
    if (isCon[a]) ZV[b] = ZV[a]; else if (isCon[b]) ZV[a] = ZV[b]; else ZV[a] = ZV[b] = (ZV[a] + ZV[b]) / 2;
    if (d > mx) mx = d; else if (-d > mx) mx = -d;
  }
  return mx;
}
// vértice dentro de uma principal fica no plano dela, até o caimento máximo da seção (fixed: v, p, q, t, folga)
function clampFixed(fixed, ZV) {
  for (let k = 0; k < fixed.length; k += 5) {
    const v = fixed[k], p = ZV[fixed[k + 1]] + (ZV[fixed[k + 2]] - ZV[fixed[k + 1]]) * fixed[k + 3], w = fixed[k + 4];
    if (ZV[v] > p + w) ZV[v] = p + w; else if (ZV[v] < p - w) ZV[v] = p - w;
  }
}
// passo 3: a correção relaxa ao longo das vias (decai com LD), só pelos trechos da classe que manda no nó
function relaxCorrection(iters, NV, isCon, off, nbV, nbL, nbP, top, FZ, ZV, fixed, TW, LD) {
  for (let it = 0; it < iters; it++) {
    twinPass(TW, isCon, ZV);
    for (let k = 0; k < fixed.length; k += 5) ZV[fixed[k]] = ZV[fixed[k + 1]] + (ZV[fixed[k + 2]] - ZV[fixed[k + 1]]) * fixed[k + 3];
    for (let v = 0; v < NV; v++) {
      if (isCon[v]) continue;
      const tv = top[v] - 0.5; let sw = 0, sd = 0, sl = 0;
      for (let k = off[v], e = off[v + 1]; k < e; k++) { if (nbP[k] < tv) continue; const j = nbV[k], L = nbL[k]; sw += 1 / L; sd += (ZV[j] - FZ[j]) / L; sl += L; }
      if (sw > 0) ZV[v] = FZ[v] + sd / (sw + sl / (2 * LD * LD));
    }
  }
}
// passo 4: curva vertical — a rampa muda no máximo cK[via] por metro ao longo de cada via (cV/cL por via, em cOff)
function verticalCurve(iters, fixed, TW, isCon, ZV, top, cOff, cV, cL, cLo, cK) {
  for (let it = 0; it < iters; it++) {
    clampFixed(fixed, ZV);
    let worst = twinPass(TW, isCon, ZV);
    for (let ci = 0; ci + 1 < cOff.length; ci++) {
      const s = cOff[ci], n = cOff[ci + 1], lo = cLo[ci], kv = cK[ci];
      for (let i = s + 1; i < n - 1; i++) {
        const v0 = cV[i - 1], v1 = cV[i], v2 = cV[i + 1], a = cL[i], b = cL[i + 1];
        const d = ZV[v1] - (ZV[v0] * b + ZV[v2] * a) / (a + b), lim = kv * a * b / 2;
        if (d <= lim && d >= -lim) continue;
        const e = d > 0 ? d - lim : d + lim;
        const g0 = top[v0] <= lo ? b / (a + b) : 0, g1 = top[v1] <= lo ? 1 : 0, g2 = top[v2] <= lo ? a / (a + b) : 0, den = g1 + g0 * g0 + g2 * g2;
        if (!den) continue;
        const t = e / den;
        ZV[v1] -= t * g1; ZV[v0] += t * g0; ZV[v2] += t * g2;
        if (e > worst) worst = e; else if (-e > worst) worst = -e;
      }
    }
    if (worst < 0.004) break;
  }
  clampFixed(fixed, ZV);
  twinPass(TW, isCon, ZV);
}

function buildModel(tiles, G, mRaw) {
  // tempo de cada fase (ms), devolvido em model.prof: o worker registra no console (ver roadModel)
  const prof = []; let tp = performance.now();
  const mark = (name) => { const t = performance.now(); prof.push([name, Math.round(t - tp)]); tp = t; };
  const T0 = tiles.find((t) => t.dx === 0 && t.dy === 0)?.layers.transportation;
  if (!T0) return { ext: 4096, lines: [] };
  const ext = T0.extent;
  const lines = [];
  let seq = 0;
  for (const { dx, dy, layers } of tiles) {
    const T = layers.transportation;
    if (!T) continue;
    const sc = ext / T.extent, ox = dx * ext, oy = dy * ext;
    for (const ft of T.features) {
      if (ft.type !== 2) continue;
      const p = ft.props, key = classify(p);
      if (!key) continue;
      // Trilho subterrâneo (metrô/trem em túnel ou layer < 0) não é visível da superfície: não é desenhado,
      // nem como túnel, nem como trincheira/estação. Trilho em superfície ou elevado continua.
      if (STYLE[key].rail && (p.brunnel === 'tunnel' || Number(p.layer) < 0)) continue;
      const st = STYLE[key], sec = section(key, p);
      const bridge = p.brunnel === 'bridge';
      let tun = p.brunnel === 'tunnel';
      for (const r0 of ft.geom) {
        if (r0.length < 2) continue;
        const rs = r0.map((q) => [q[0] * sc + ox, q[1] * sc + oy]);
        let Lfull = 0;
        for (let k = 1; k < rs.length; k++) Lfull += Math.hypot(rs[k][0] - rs[k - 1][0], rs[k][1] - rs[k - 1][1]) * mRaw;
        // passagem curta (ou de serviço) marcada como túnel: segue no nível do chão, sem buraco na via
        const tunHere = tun && TUNNEL_OK.has(key) && Lfull >= 30;
        for (const r of clipBox(rs, ox, oy, ox + ext, oy + ext)) {
          let L = 0;
          for (let k = 1; k < r.length; k++) L += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
          if (L < 0.5) continue;
          lines.push({
            key, st, p, raw: r, L, kind: bridge ? 'bridge' : tunHere ? 'tunnel' : null, fam: st.rail ? 1 : 0,
            layer: Number(p.layer) || 0, w: sec.w, lanes: sec.lanes, lw: sec.lw, pk: sec.pk, seq: seq++, org: [ox, oy],
          });
        }
      }
    }
  }

  mark('extração');
  // solda nas divisas: a mesma via recortada em dois tiles vizinhos cruza a divisa em pontos levemente
  // diferentes (cada tile tem a sua geometria quantizada). Junta cada ponta de um lado com a mais próxima do
  // outro lado (mesma família, até ~1 m) no ponto médio — senão a ponte/rampa vira dois pedaços sem ligação.
  {
    const ends = new Map();
    for (const ln of lines) for (const q of [ln.raw[0], ln.raw[ln.raw.length - 1]]) for (const ax of [0, 1]) {
      const v = q[ax] / ext;
      if (v !== Math.round(v)) continue;
      const k = `${ax}:${v}:${ln.fam}`;
      let l = ends.get(k);
      if (!l) ends.set(k, (l = []));
      l.push({ q, ax, a: q[1 - ax], side: q[ax] === ln.org[ax] ? 1 : 0 });
    }
    // NÓ NA DIVISA: pontas do MESMO lado a menos de ~1 m uma da outra são o mesmo nó (o T ou cruzamento que cai
    // em cima da divisa: a via que segue e a que chega saem juntas de um lado). A solda é entre GRUPOS: todas as
    // pontas dos dois grupos vão para o mesmo ponto. Soldando ponta a ponta, uma ficava solta e o cruzamento
    // sumia (a via de um tile emendava na transversal do outro, e a curva suave arredondava a "esquina").
    const groups = (s) => {
      const out = [];
      for (const e of s.sort((p, q) => p.a - q.a)) { const g = out[out.length - 1]; if (g && e.a - g[g.length - 1].a < 2) g.push(e); else out.push([e]); }
      return out.map((g) => ({ g, a: g.reduce((s, e) => s + e.a, 0) / g.length }));
    };
    for (const l of ends.values()) {
      const s0 = groups(l.filter((e) => e.side === 0)), s1 = groups(l.filter((e) => e.side === 1)), used = new Set();
      for (const e of s0) {
        let best = null, bd = 2;
        for (const f of s1) if (!used.has(f) && Math.abs(f.a - e.a) < bd) { bd = Math.abs(f.a - e.a); best = f; }
        if (!best) continue;
        used.add(best);
        const m = (e.a + best.a) / 2;
        for (const x of [...e.g, ...best.g]) x.q[1 - x.ax] = m;
      }
    }
  }

  mark('solda das divisas');
  // ROTATÓRIA: o mapa não diz que é rotatória (como em life/net.js, acha-se pela forma): a face da malha que fecha
  // em até 14 trechos, com raio de 5 a 45 m, todos os pontos à mesma distância do centro (±15%) e perímetro de UMA
  // volta. Na rotatória não se estaciona (CTB art. 181, I e XVIII: nas interseções e onde a via é a própria
  // interseção): ela fica SEM a faixa de estacionamento (E2), o leito é o das pistas de rolamento.
  // O tile vetorial FUNDE as vias de mesmos atributos: o anel quase nunca vem como trecho próprio — cada braço
  // chega, dá um quarto de volta e termina onde começa o seguinte (Dublin, 53.4032,-6.2584: quatro "minor" de
  // 280–530 m). Por isso a face é procurada em PEDAÇOS: cada via cortada nos vértices que ela divide com outra
  // (ponta ou vértice comum). Achado o anel, as vias que o carregam são cortadas ali de verdade, e só o pedaço
  // do anel perde a faixa de estacionamento (o braço segue como era).
  {
    const TOL = 0.6 / mRaw, kq = (q) => Math.round(q[0] / TOL) * 1048573 + Math.round(q[1] / TOL);
    const node = new Map(), find = (q) => {
      // a mesma ponta (até ~0,6 m) é o mesmo nó, mesmo caindo em células vizinhas
      const i = Math.round(q[0] / TOL), j = Math.round(q[1] / TOL);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const k = (i + di) * 1048573 + j + dj; if (node.has(k)) return k; }
      return null;
    };
    const key = (q) => { let k = find(q); if (k === null) node.set((k = kq(q)), []); return k; };
    const ok = (ln) => !ln.st.rail && !ln.kind;
    const cand = lines.filter(ok);
    // nós: as pontas e os vértices internos que aparecem em duas vias ou mais
    for (const ln of cand) { key(ln.raw[0]); key(ln.raw[ln.raw.length - 1]); }
    const shared = new Map();
    for (const ln of cand) for (let i = 1; i < ln.raw.length - 1; i++) { const k = kq(ln.raw[i]), s = shared.get(k); if (!s) shared.set(k, ln); else if (s !== ln) key(ln.raw[i]); }
    const E0 = [];
    for (const ln of cand) {
      const r = ln.raw; let i0 = 0;
      for (let i = 1; i < r.length; i++) {
        if (i < r.length - 1 && find(r[i]) === null) continue;
        let L = 0; for (let k = i0 + 1; k <= i; k++) L += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
        if (L <= 150) {
          const pr = r.slice(i0, i + 1), a = key(pr[0]), b = key(pr[pr.length - 1]), e = { ln, a, b, r: pr, L, i0, i1: i };
          E0.push(e); node.get(a).push(e, 0); node.get(b).push(e, 1);
        }
        i0 = i;
      }
    }
    // direção de saída da ponta `end` (0 = começo, 1 = fim) para dentro do trecho
    const out = (e, end) => { const r = e.r, L = r.length - 1, [p, q] = end === 0 ? [r[0], r[1]] : [r[L], r[L - 1]], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; };
    const done = new Set();
    for (const e0 of E0) {
      if (done.has(e0) || !e0.ln.pk) continue;
      for (let sense = -1; sense <= 1 && !done.has(e0); sense += 2) {
        const path = []; let e = e0, d = 1, len = 0, closed = false;
        for (let step = 0; step < 14; step++) {
          path.push(e, d); len += e.L; if (len > 290) break;
          const n = d > 0 ? e.b : e.a, [ox, oy] = out(e, d > 0 ? 1 : 0), hx = -ox, hy = -oy, l = node.get(n);
          if (n === e0.a && step >= 0 && (e !== e0 || e0.a === e0.b)) { closed = true; break; }
          let be = null, bd = 0, ba = -Infinity;
          for (let i = 0; i < l.length; i += 2) {
            const f = l[i]; if (f === e) continue;
            const [fx, fy] = out(f, l[i + 1]), ang = Math.atan2(hx * fy - hy * fx, hx * fx + hy * fy) * sense;
            if (ang > ba) { ba = ang; be = f; bd = l[i + 1] === 0 ? 1 : -1; }
          }
          if (!be || path.includes(be)) break;
          e = be; d = bd;
        }
        if (!closed || len < 30) continue;
        // é um círculo?
        const px = [], py = [];
        for (let i = 0; i < path.length; i += 2) {
          const r = path[i + 1] > 0 ? path[i].r : [...path[i].r].reverse();
          for (let j = 0; j < r.length - 1; j++) {
            const m = Math.max(1, Math.ceil((Math.hypot(r[j + 1][0] - r[j][0], r[j + 1][1] - r[j][1]) * mRaw) / 4));
            for (let q = 0; q < m; q++) { px.push(r[j][0] + ((r[j + 1][0] - r[j][0]) * q) / m); py.push(r[j][1] + ((r[j + 1][1] - r[j][1]) * q) / m); }
          }
        }
        const N = px.length; let cx = 0, cy = 0, rr = 0, r0 = Infinity, r1 = 0;
        for (let i = 0; i < N; i++) { cx += px[i] / N; cy += py[i] / N; }
        for (let i = 0; i < N; i++) { const q = Math.hypot(px[i] - cx, py[i] - cy) * mRaw; rr += q / N; if (q < r0) r0 = q; if (q > r1) r1 = q; }
        const turns = len / (2 * Math.PI * rr);
        if (rr < 5 || rr > 45 || (r1 - r0) / rr > 0.3 || turns < 0.9 || turns > 1.2) continue;
        for (let i = 0; i < path.length; i += 2) { const e = path[i]; done.add(e); (e.ln.rr ??= []).push([e.i0, e.i1]); }
      }
    }
    // corta as vias que carregam pedaços de anel: o pedaço do anel vira via própria, sem faixa de estacionamento
    for (let li = lines.length - 1; li >= 0; li--) {
      const ln = lines[li], rr = ln.rr; if (!rr) continue;
      delete ln.rr;
      const R = ln.raw, n = R.length - 1, cuts = [...new Set([0, n, ...rr.flat()])].sort((a, b) => a - b), parts = [];
      for (let c = 0; c < cuts.length - 1; c++) {
        const i0 = cuts[c], i1 = cuts[c + 1], raw = R.slice(i0, i1 + 1), rnd = rr.some(([a, b]) => a <= i0 && i1 <= b);
        let L = 0; for (let k = 1; k < raw.length; k++) L += Math.hypot(raw[k][0] - raw[k - 1][0], raw[k][1] - raw[k - 1][1]) * mRaw;
        const p = parts.length ? { ...ln, seq: seq++ } : ln; // o primeiro pedaço é a própria via
        p.raw = parts.length ? raw.map((q) => q.slice()) : raw; p.L = L; // ponto próprio: as fases seguintes anotam nele
        if (rnd) { p.rnd = true; if (p.pk) { p.w -= 2 * p.pk; p.pk = 0; } }
        parts.push(p);
      }
      lines.splice(li, 1, ...parts);
    }
  }
  mark('rotatórias');
  // PISTAS COLADAS = UMA PISTA SÓ: vias de mão dupla da mesma classe, no mesmo nível, que correm lado a lado com
  // os eixos a menos da soma das meias larguras + 1 m (os pavimentos se tocam: entre eles não cabe nem um
  // canteiro) de uma ponta à outra, ligando as mesmas duas vias, são na obra UMA plataforma pavimentada — baias de terminal de ônibus, faixas de um pátio, o mesmo trecho
  // desenhado duas vezes. Viram uma via: eixo na média, largura = afastamento dos eixos de fora + a largura de
  // uma, faixas somadas. Sem isso cada baia abria o seu cruzamento nas vias das pontas (três nós a 7 m um do
  // outro onde há um só). Pista de mão única não entra: as duas pistas de uma avenida são obras separadas.
  {
    const cand = lines.filter((ln) => !ln.st.rail && ln.p.oneway !== 1 && ln.p.oneway !== -1 && ln.raw.every((q) => q[0] % ext !== 0 && q[1] % ext !== 0));
    const dSeg = (q, r) => {
      let bd = Infinity;
      for (let k = 1; k < r.length; k++) {
        const a = r[k - 1], b = r[k], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
        const t = Math.min(1, Math.max(0, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2));
        bd = Math.min(bd, Math.hypot(q[0] - a[0] - dx * t, q[1] - a[1] - dy * t));
      }
      return bd;
    };
    // ponto na fração f do comprimento
    const at = (r, f) => {
      let L = 0; for (let k = 1; k < r.length; k++) L += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
      let d = f * L;
      for (let k = 1; k < r.length; k++) {
        const l = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
        if (d <= l || k === r.length - 1) { const t = l ? Math.min(1, d / l) : 0; return [r[k - 1][0] + (r[k][0] - r[k - 1][0]) * t, r[k - 1][1] + (r[k][1] - r[k - 1][1]) * t]; }
        d -= l;
      }
    };
    const near = (a, b, D) => { for (let i = 1; i < 8; i++) if (dSeg(at(a.raw, i / 8), b.raw) > D) return false; return true; };
    const CELL = 16 / mRaw, grid = new Map(), par = new Map();
    const find = (x) => { while (par.has(x)) x = par.get(x); return x; };
    for (const ln of cand) {
      const q = ln.raw[0], i0 = Math.floor(q[0] / CELL), j0 = Math.floor(q[1] / CELL), e = ln.raw[ln.raw.length - 1];
      for (const end of [q, e]) { const c = Math.floor(end[0] / CELL) * 8209 + Math.floor(end[1] / CELL); let l = grid.get(c); if (!l) grid.set(c, (l = [])); if (!l.includes(ln)) l.push(ln); }
      for (let i = i0 - 1; i <= i0 + 1; i++) for (let j = j0 - 1; j <= j0 + 1; j++) for (const o of grid.get(i * 8209 + j) || []) {
        if (o === ln || o.key !== ln.key || o.kind !== ln.kind || o.layer !== ln.layer || !!o.p.ramp !== !!ln.p.ramp) continue;
        const D = ((o.w - 2 * o.pk + ln.w - 2 * ln.pk) / 2 + 1) / mRaw, A = o.raw[0], B = o.raw[o.raw.length - 1], h = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1]);
        if (!((h(q, A) <= 2 * D && h(e, B) <= 2 * D) || (h(q, B) <= 2 * D && h(e, A) <= 2 * D))) continue;   // pontas: a via da ponta pode cortar enviesada
        if (h(q, e) <= 3 * D || !near(ln, o, D) || !near(o, ln, D)) continue;     // curta demais para ter um "lado a lado"
        const ra = find(ln), rb = find(o); if (ra !== rb) par.set(ra, rb);
      }
    }
    const groups = new Map();
    for (const ln of cand) { if (!par.has(ln) && ![...par.values()].includes(ln)) continue; const r = find(ln); let g = groups.get(r); if (!g) groups.set(r, (g = [])); g.push(ln); }
    const dead = new Set();
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const ref = g[0], h = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1]);
      const rs = g.map((ln) => (ln === ref || h(ln.raw[0], ref.raw[0]) + h(ln.raw[ln.raw.length - 1], ref.raw[ref.raw.length - 1]) <= h(ln.raw[0], ref.raw[ref.raw.length - 1]) + h(ln.raw[ln.raw.length - 1], ref.raw[0]) ? ln.raw : [...ln.raw].reverse()));
      const N = Math.max(1, Math.round(ref.L / 8)), raw = [];
      const S = [];
      for (let i = 0; i <= N; i++) {
        const P = rs.map((r) => at(r, i / N));
        raw.push([P.reduce((t, q) => t + q[0], 0) / P.length, P.reduce((t, q) => t + q[1], 0) / P.length]); S.push(P);
      }
      let spread = 0;                                                            // afastamento medido NA TRANSVERSAL do eixo novo (pontas desencontradas não alargam)
      for (let i = 0; i <= N; i++) {
        const u = raw[Math.max(0, i - 1)], v = raw[Math.min(N, i + 1)], l = h(u, v) || 1, o = S[i].map((q) => ((q[0] - raw[i][0]) * (v[1] - u[1]) - (q[1] - raw[i][1]) * (v[0] - u[0])) / l);
        spread = Math.max(spread, Math.max(...o) - Math.min(...o));
      }
      ref.raw = raw; ref.w = spread * mRaw + Math.max(...g.map((ln) => ln.w - 2 * ln.pk)); ref.lanes = g.reduce((t, ln) => t + ln.lanes, 0); ref.pk = 0; // plataforma de baias: sem faixa de estacionamento
      ref.L = 0; for (let k = 1; k < raw.length; k++) ref.L += h(raw[k], raw[k - 1]) * mRaw;
      for (const ln of g) if (ln !== ref) dead.add(ln);
    }
    if (dead.size) { let n = 0; for (const ln of lines) if (!dead.has(ln)) lines[n++] = ln; lines.length = n; }
  }

  mark('pistas coladas');
  const ck = (q) => Math.round((q[0] + 8192) * 16) * 524288 + Math.round((q[1] + 8192) * 16);
  // entroncamentos em T: o tile vetorial simplifica cada via sozinha e apaga o vértice onde outra via chega
  // (vértice colinear). A ponta de uma via que cai em cima de outra do mesmo nível É um entroncamento: o
  // vértice volta para a via principal, senão a alça fica sem ligação (no chão, de cara no aterro do acesso).
  {
    const TOL = 1.4 / mRaw, CELL = ext / 64, grid = new Map();
    const cell = (x, y) => Math.floor(x / CELL) * 8209 + Math.floor(y / CELL);
    lines.forEach((ln, li) => {
      const r = ln.raw;
      for (let k = 1; k < r.length; k++) {
        const a = r[k - 1], b = r[k];
        const i0 = Math.floor((Math.min(a[0], b[0]) - TOL) / CELL), i1 = Math.floor((Math.max(a[0], b[0]) + TOL) / CELL);
        const j0 = Math.floor((Math.min(a[1], b[1]) - TOL) / CELL), j1 = Math.floor((Math.max(a[1], b[1]) + TOL) / CELL);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const c = i * 8209 + j; let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(li, k); }
      }
    });
    // só ponta SOLTA é candidata: a que já divide o ponto com outra via (de qualquer nível: ponte, túnel,
    // chão) está ligada e não se mexe — mover a ponta de um trecho curto desligaria a ponte que chega nele
    const used = new Map();
    for (const ln of lines) for (const q of ln.raw) { const c = ln.fam + ck(q) * 2; used.set(c, (used.get(c) || 0) + 1); }
    const ins = new Map(); // via principal -> [segmento, t, ponto]
    for (const ln of lines) for (const e of [ln.raw[0], ln.raw[ln.raw.length - 1]]) {
      if (used.get(ln.fam + ck(e) * 2) > 1) continue;
      if (e[0] === Math.round(e[0] / ext) * ext || e[1] === Math.round(e[1] / ext) * ext) continue; // ponta na divisa: continua no tile vizinho
      const l = grid.get(cell(e[0], e[1]));
      if (!l) continue;
      let best = null, bd = TOL, shared = false;
      for (let n = 0; n < l.length && !shared; n += 2) {
        const o = lines[l[n]], k = l[n + 1];
        if (o === ln || o.fam !== ln.fam || o.layer !== ln.layer || o.kind !== ln.kind) continue;
        const a = o.raw[k - 1], b = o.raw[k], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
        if (ck(a) === ck(e) || ck(b) === ck(e)) { shared = true; break; } // já ligadas por um vértice
        const t = Math.min(1, Math.max(0, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / L2));
        const d = Math.hypot(e[0] - a[0] - dx * t, e[1] - a[1] - dy * t);
        if (d < bd) { bd = d; best = { o, k, t, a, b, L: Math.sqrt(L2) }; }
      }
      if (shared || !best) continue;
      const { o, k, t, a, b, L } = best;
      if (t * L < TOL) { e[0] = a[0]; e[1] = a[1]; continue; } // quase no vértice da principal: a ponta vai até ele
      if ((1 - t) * L < TOL) { e[0] = b[0]; e[1] = b[1]; continue; }
      let li = ins.get(o);
      if (!li) ins.set(o, (li = []));
      li.push([k, t, e]);
    }
    for (const [o, li] of ins) {
      li.sort((p, q) => q[0] - p[0] || q[1] - p[1]);
      let last = null;
      for (const [k, , e] of li) { if (last !== null && last === ck(e)) continue; last = ck(e); o.raw.splice(k, 0, [e[0], e[1]]); }
    }
  }
  // retalho com as duas pontas no mesmo nó (pedaço de recorte que a solda da divisa ou o entroncamento em T
  // fecharam num ponto) vira via de comprimento ~0: sai (o mesmo limite de 0,5 m do recorte, acima)
  for (let i = lines.length - 1; i >= 0; i--) {
    const r = lines[i].raw;
    let L = 0;
    for (let k = 1; k < r.length; k++) L += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
    if (L < 0.5) lines.splice(i, 1);
  }
  // CRUZAMENTO EM NÍVEL (regra do grafo): duas vias da mesma família, do mesmo `layer` e do mesmo tipo de obra
  // (chão × chão, ponte × ponte, túnel × túnel) cujos eixos se cortam ESTÃO no mesmo plano: o ponto de corte é
  // um nó, com cota única. No OSM esse nó existe sempre (via que cruza outra sem nó, no mesmo layer, é erro de
  // dado); quem o apaga é o tile vetorial, que simplifica cada via sozinha e joga fora o vértice colinear —
  // justamente o do cruzamento de duas ruas retas. Sem o nó, cada rua ganhava o seu greide e uma passava
  // 0,5–4 m acima da outra, de parede no meio do cruzamento. Só é desnível o que o dado diz que é: `layer` ou
  // obra diferente.
  {
    const TOL = 1.4 / mRaw, CELL = ext / 64, grid = new Map();
    lines.forEach((ln, li) => {
      const r = ln.raw;
      for (let k = 1; k < r.length; k++) {
        const a = r[k - 1], b = r[k];
        const i0 = Math.floor(Math.min(a[0], b[0]) / CELL), i1 = Math.floor(Math.max(a[0], b[0]) / CELL);
        const j0 = Math.floor(Math.min(a[1], b[1]) / CELL), j1 = Math.floor(Math.max(a[1], b[1]) / CELL);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const c = i * 8209 + j; let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(li, k); }
      }
    });
    const ins = new Map(), seen = new Set();
    const put = (ln, k, t, P) => { let l = ins.get(ln); if (!l) ins.set(ln, (l = [])); l.push([k, t, P]); };
    for (const l of grid.values()) for (let n = 0; n < l.length; n += 2) for (let m = n + 2; m < l.length; m += 2) {
      if (l[n] === l[m]) continue;
      const A = lines[l[n]], B = lines[l[m]];
      if (A.fam !== B.fam || A.layer !== B.layer || A.kind !== B.kind) continue;
      const id = (l[n] * 4096 + l[n + 1]) * 16777216 + l[m] * 4096 + l[m + 1];
      if (seen.has(id)) continue;
      seen.add(id);
      const a = A.raw[l[n + 1] - 1], b = A.raw[l[n + 1]], c = B.raw[l[m + 1] - 1], d = B.raw[l[m + 1]];
      const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = rx * sy - ry * sx;
      const LA = Math.hypot(rx, ry), LB = Math.hypot(sx, sy);
      if (Math.abs(den) < 0.05 * LA * LB) continue; // quase paralelas (pistas lado a lado): não é cruzamento
      const u = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, v = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      // perto de um vértice que já existe, o nó é esse vértice (não se cria outro a um palmo dele)
      const va = u * LA < TOL ? a : (1 - u) * LA < TOL ? b : null, vb = v * LB < TOL ? c : (1 - v) * LB < TOL ? d : null;
      if (va && vb) continue; // as duas já têm vértice ali: ou é o mesmo nó, ou são pontas (entroncamento, acima)
      const P = va || vb || [a[0] + rx * u, a[1] + ry * u];
      if (!va) put(A, l[n + 1], u, P);
      if (!vb) put(B, l[m + 1], v, P);
    }
    for (const [o, li] of ins) {
      li.sort((p, q) => q[0] - p[0] || q[1] - p[1]);
      let last = null;
      for (const [k, , e] of li) { if (last !== null && last === ck(e)) continue; last = ck(e); o.raw.splice(k, 0, [e[0], e[1]]); }
    }
  }
  mark('entroncamentos e cruzamentos');
  // saídas/entradas de alça e viaduto: o ramo sai tangente à via principal (curva de saída), em vez de um bico
  {
    const arms = new Map(), deg1 = new Map();
    const dirAt = (r, k, s) => {
      const want = 10 / mRaw, A = r[k];
      let i = k, B = A;
      while (i + s >= 0 && i + s < r.length) { i += s; B = r[i]; if (Math.hypot(B[0] - A[0], B[1] - A[1]) >= want) break; }
      const dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    };
    const add = (k, o) => { let l = arms.get(k); if (!l) arms.set(k, (l = [])); l.push(o); };
    for (const ln of lines) {
      const r = ln.raw;
      add(ck(r[0]), { ln, end: 0, d: dirAt(r, 0, 1) }); add(ck(r[r.length - 1]), { ln, end: 1, d: dirAt(r, r.length - 1, -1) });
      for (let k = 1; k < r.length - 1; k++) deg1.set(ck(r[k]), (deg1.get(ck(r[k])) || 0) + 1);
    }
    for (const ln of lines) {
      const r = ln.raw;
      for (let k = 1; k < r.length - 1; k++) {
        const key = ck(r[k]);
        if (arms.has(key)) { add(key, { ln, end: null, d: dirAt(r, k, 1) }); add(key, { ln, end: null, d: dirAt(r, k, -1) }); }
      }
    }
    const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    const reshape = [];
    for (const [key, A] of arms) {
      if (A.length !== 3 || A.some((a) => a.ln.st.rail)) continue;
      let best = null;
      for (let i = 0; i < 3; i++) {
        const t1 = A[(i + 1) % 3], t2 = A[(i + 2) % 3], th = ang(t1.d, t2.d);
        if (th > 2.6 && (!best || th > best.th)) best = { th, b: A[i], t1, t2 };
      }
      if (!best || best.b.end === null) continue;
      const { b, t1, t2 } = best;
      const elevated = b.ln.kind === 'bridge' || t1.ln.kind === 'bridge' || t2.ln.kind === 'bridge';
      if (!b.ln.p.ramp && !elevated) continue; // ruas comuns da cidade se encontram em ângulo de verdade
      const t = ang(b.d, t1.d) < ang(b.d, t2.d) ? t1 : t2, a = ang(b.d, t.d);
      if (a < 0.08 || a > 1.05) continue;
      reshape.push({ ln: b.ln, end: b.end, dt: t.d });
    }
    for (const { ln, end, dt } of reshape) {
      let r = end === 0 ? ln.raw.slice() : ln.raw.slice().reverse();
      // até onde dá para reformar: 60 m, 60% do pedaço, sem passar de um cruzamento
      let tot = 0;
      for (let k = 1; k < r.length; k++) tot += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
      let D = Math.min(60 / mRaw, tot * 0.6), acc = 0, kf = -1, Pf = null, tf = null;
      for (let k = 1; k < r.length; k++) {
        const l = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
        if (acc + l >= D || (k < r.length - 1 && (deg1.get(ck(r[k])) || 0) + (arms.get(ck(r[k]))?.length || 0) > 1)) {
          const u = Math.min(1, (D - acc) / (l || 1));
          Pf = [r[k - 1][0] + (r[k][0] - r[k - 1][0]) * u, r[k - 1][1] + (r[k][1] - r[k - 1][1]) * u];
          tf = [(r[k][0] - r[k - 1][0]) / (l || 1), (r[k][1] - r[k - 1][1]) / (l || 1)];
          D = acc + l * u; kf = k;
          break;
        }
        acc += l;
      }
      if (kf < 0 || D < 8 / mRaw) continue;
      const N = r[0], h = D * 0.4, P1 = [N[0] + dt[0] * h, N[1] + dt[1] * h], P2 = [Pf[0] - tf[0] * h, Pf[1] - tf[1] * h];
      const curve = [N];
      for (let i = 1; i <= 12; i++) {
        const s = i / 12, u = 1 - s;
        curve.push([u * u * u * N[0] + 3 * u * u * s * P1[0] + 3 * u * s * s * P2[0] + s * s * s * Pf[0], u * u * u * N[1] + 3 * u * u * s * P1[1] + 3 * u * s * s * P2[1] + s * s * s * Pf[1]]);
      }
      r = curve.concat(r.slice(kf));
      if (Math.hypot(r[13][0] - r[12][0], r[13][1] - r[12][1]) < 1e-3) r.splice(13, 1);
      ln.raw = end === 0 ? r : r.reverse();
    }
  }
  mark('saídas de alça');
  for (const ln of lines) ln.orig = ln.raw;
  // curvas suaves: cada vértice que não é cruzamento/encontro vira um arco (raio pelo tipo de via)
  {
    const d0 = new Map(), b0 = (q) => d0.set(ck(q), (d0.get(ck(q)) || 0) + 1);
    for (const ln of lines) { const r = ln.raw; for (let k = 0; k < r.length; k++) { b0(r[k]); if (k > 0 && k < r.length - 1) b0(r[k]); } }
    const RR = (ln) => (ln.p.ramp ? Math.min(RADIUS[ln.key], 25) : RADIUS[ln.key]) / mRaw;
    // EMENDA (nó de 2 braços) — o traçado é UM SÓ através dela. O dado corta a mesma via em pedaços onde muda um
    // atributo (começa a ponte, muda o nome, acaba o tile). Regra de projeto geométrico: entre duas tangentes há
    // sempre uma curva de concordância, onde quer que o cadastro tenha partido a via. Suavizar pedaço a pedaço
    // deixava as pontas presas: a dobra crua na cabeceira do viaduto e, pior, a curva inteira de uma avenida
    // espremida num pedaço de 25 m (74° com raio de 6 m numa pista de 10 m de largura — raio menor que a meia
    // pista). Por isso os pedaços são encadeados pelas emendas, a CADEIA é suavizada como uma via só (presos só
    // os cruzamentos de verdade e as pontas da cadeia) e depois recortada de volta no ponto de cada emenda.
    {
      const fx = (q) => d0.get(ck(q)) > 2;
      const filt = (ln) => ln.p.ramp || ln.kind === 'bridge' || ln.key === 'motorway' || ln.key === 'trunk' || ln.key === 'primary';
      const ends = new Map(), link = new Map();
      for (const ln of lines) {
        const r = ln.raw;
        if (r.length < 2) continue;
        for (const first of [true, false]) { const k = ck(first ? r[0] : r[r.length - 1]); if (d0.get(k) !== 2) continue; let a = ends.get(k); if (!a) ends.set(k, (a = [])); a.push({ ln, first }); }
      }
      const lk = (ln) => { let l = link.get(ln); if (!l) link.set(ln, (l = { s: null, e: null })); return l; };
      for (const a of ends.values()) {
        if (a.length !== 2 || a[0].ln === a[1].ln || !!a[0].ln.st.rail !== !!a[1].ln.st.rail) continue;
        lk(a[0].ln)[a[0].first ? 's' : 'e'] = a[1]; lk(a[1].ln)[a[1].first ? 's' : 'e'] = a[0];
      }
      const done = new Set();
      for (const ln0 of lines) {
        if (done.has(ln0)) continue;
        if (ln0.raw.length < 2) { done.add(ln0); continue; }
        // começo da cadeia (fwd: o pedaço é percorrido do início para o fim)
        let cur = ln0, fwd = true;
        for (let g = 0; g < 4096; g++) { const l = link.get(cur), o = l && (fwd ? l.s : l.e); if (!o || o.ln === ln0) break; cur = o.ln; fwd = !o.first; }
        const seq = [];
        for (let g = 0; g < 4096; g++) { seq.push({ ln: cur, fwd }); done.add(cur); const l = link.get(cur), o = l && (fwd ? l.e : l.s); if (!o || done.has(o.ln)) break; cur = o.ln; fwd = o.first; }
        let pts = [], R = Infinity, fl = false; const joints = [];
        for (const q of seq) {
          const r = q.fwd ? q.ln.raw : q.ln.raw.slice().reverse();
          if (pts.length) { joints.push(pts[pts.length - 1]); pts = pts.concat(r.slice(1)); } else pts = r.slice();
          R = Math.min(R, RR(q.ln)); fl ||= filt(q.ln);
        }
        // curvas suaves: cada vértice que não é cruzamento vira um arco (raio pelo tipo de via). Alça, ponte e via
        // rápida: também média móvel ao longo da via (o arco por vértice fica minúsculo quando o desenho tem
        // trechos curtos em volta de uma dobra)
        let sm = chaikin(chaikin(smoothLine(pts, fx, R), fx), fx);
        if (fl) sm = filterLine(sm, fx, R);
        if (seq.length === 1) { seq[0].ln.raw = seq[0].fwd ? sm : sm.reverse(); continue; }
        // recorte: a emenda passa a ser o ponto da cadeia suavizada mais próximo de onde ela estava
        let from = 0; const cuts = [0];
        for (const J of joints) {
          let best = Infinity, bi = from, bt = 0.5;
          for (let i = from; i < sm.length - 1; i++) {
            const p = sm[i], q = sm[i + 1], dx = q[0] - p[0], dy = q[1] - p[1], t = Math.min(1, Math.max(0, ((J[0] - p[0]) * dx + (J[1] - p[1]) * dy) / (dx * dx + dy * dy || 1)));
            const d = Math.hypot(J[0] - p[0] - dx * t, J[1] - p[1] - dy * t);
            if (d < best) { best = d; bi = i; bt = t; }
          }
          let idx;
          if (bt < 0.02 && bi > from) idx = bi; else if (bt > 0.98 && bi + 1 < sm.length - 1) idx = bi + 1;
          else { bt = Math.min(0.9, Math.max(0.1, bt)); const p = sm[bi], q = sm[bi + 1]; sm.splice(bi + 1, 0, [p[0] + (q[0] - p[0]) * bt, p[1] + (q[1] - p[1]) * bt]); idx = bi + 1; }
          cuts.push(idx); from = idx;
        }
        cuts.push(sm.length - 1);
        seq.forEach((q, i) => { const pc = sm.slice(cuts[i], cuts[i + 1] + 1); if (i > 0) pc[0] = [pc[0][0], pc[0][1]]; q.ln.raw = q.fwd ? pc : pc.reverse(); });
      }
    }
  }

  mark('curvas suaves');
  // ======================================================================== PISTA DUPLA (uma plataforma só)
  // Regra de projeto (DNIT/AASHTO): as duas pistas de uma via de pista dupla são UMA via — um greide só (a linha
  // de projeto fica no canteiro central) e a mesma cota em cada seção transversal. Greide independente por pista
  // só existe em rodovia de montanha com canteiro muito largo, nunca em avenida ou viaduto urbano.
  // No dado cada pista é uma via de mão única. São a mesma via as que correm em sentidos OPOSTOS, lado a lado
  // (eixos a até 25 m), com a mesma classe, a mesma obra (chão/ponte) e o mesmo layer. Mesmo sentido não entra:
  // é a pista local ao lado da expressa ou a lateral ao lado do mergulho, que têm greide próprio.
  // Daqui sai a lista de SEÇÕES: pares [ponto de uma pista, ponto da outra, no pé da perpendicular], os dois
  // vértices do traçado. Toda etapa que calcula cota (terraplenagem, grafo das estruturas, concordância) trata o
  // par como uma cota só — a regra vale por construção, não por conserto no fim.
  const twins = [];
  {
    const MAXD = 25 / mRaw, MIND = 1.5 / mRaw, STEP = 8 / mRaw, SPAN = 12 / mRaw, CELL = 32 / mRaw, grid = new Map();
    const cand = lines.filter((l) => l.fam === 0 && l.st.rank >= 1 && !l.p.ramp && l.kind !== 'tunnel' && (l.p.oneway === 1 || l.p.oneway === -1) && l.raw.length > 1);
    for (const l of cand) {
      const r = l.raw;
      for (let k = 1; k < r.length; k++) {
        const a = r[k - 1], b = r[k];
        const i0 = Math.floor(Math.min(a[0], b[0]) / CELL), i1 = Math.floor(Math.max(a[0], b[0]) / CELL), j0 = Math.floor(Math.min(a[1], b[1]) / CELL), j1 = Math.floor(Math.max(a[1], b[1]) / CELL);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const c = i * 8209 + j; let g = grid.get(c); if (!g) grid.set(c, (g = [])); g.push(l, a, b); }
      }
    }
    const found = new Map();
    for (const A of cand) {
      // estações: os vértices do traçado (a cada >= 8 m) e, nos trechos retos longos, um ponto a cada <= 12 m
      const r = A.raw, n = r.length, ST = [];
      let s = 0, last = -Infinity;
      for (let k = 0; k < n; k++) {
        if (k) {
          const a = r[k - 1], b = r[k], len = Math.hypot(b[0] - a[0], b[1] - a[1]), ns = Math.ceil(len / SPAN);
          for (let i = 1; i < ns; i++) ST.push([a[0] + (b[0] - a[0]) * i / ns, a[1] + (b[1] - a[1]) * i / ns, (b[0] - a[0]) / len * A.p.oneway, (b[1] - a[1]) / len * A.p.oneway, null]);
          s += len;
          if (ns > 1) last = s - len / ns;
        }
        if (s - last < STEP && k < n - 1) continue;
        const p0 = r[Math.max(0, k - 1)], p1 = r[Math.min(n - 1, k + 1)], tl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
        ST.push([r[k][0], r[k][1], (p1[0] - p0[0]) / tl * A.p.oneway, (p1[1] - p0[1]) / tl * A.p.oneway, r[k]]);
        last = s;
      }
      for (const q of ST) {
        const tx = q[2], ty = q[3];
        let best = null, bd = MAXD;
        const ci = Math.floor(q[0] / CELL), cj = Math.floor(q[1] / CELL);
        for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
          const g = grid.get(i * 8209 + j);
          if (!g) continue;
          for (let e = 0; e < g.length; e += 3) {
            const B = g[e], a = g[e + 1], b = g[e + 2];
            if (B === A || B.key !== A.key || B.kind !== A.kind || B.layer !== A.layer) continue;
            const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
            if (L2 < 1e-9) continue;
            const lb = Math.sqrt(L2) * B.p.oneway, ux = dx / lb, uy = dy / lb;
            if (ux * tx + uy * ty > -0.94) continue; // sentidos opostos (até ~20° de paralelas)
            // a seção é perpendicular ao EIXO da via (a média dos dois sentidos), não a uma das pistas: assim o
            // ponto de uma pista e o da outra se apontam mutuamente mesmo quando elas convergem, e a seção de
            // uma é a seção da outra (com a perpendicular de cada pista as seções se encadeavam rampa acima)
            const mx = tx - ux, my = ty - uy, den = dx * mx + dy * my;
            if (Math.abs(den) < 1e-9) continue;
            const t = ((q[0] - a[0]) * mx + (q[1] - a[1]) * my) / den;
            if (t < 0 || t > 1) continue;
            const x = a[0] + dx * t, y = a[1] + dy * t, d = Math.hypot(q[0] - x, q[1] - y);
            if (d < MIND || d >= bd) continue;
            bd = d; best = [q, B, x, y, A];
          }
        }
        if (!best) continue;
        const B = best[1], key = A.seq < B.seq ? A.seq + ':' + B.seq : B.seq + ':' + A.seq;
        let f = found.get(key); if (!f) found.set(key, (f = { short: A.L < 30 || B.L < 30, l: [] })); f.l.push(best);
      }
    }
    // o pé da perpendicular vira vértice da outra pista (ou é o vértice que já existe ali)
    const foot = (r, x, y) => {
      let bd = Infinity, bk = 1, bt = 0;
      for (let k = 1; k < r.length; k++) {
        const A = r[k - 1], B = r[k], dx = B[0] - A[0], dy = B[1] - A[1];
        const t = Math.min(1, Math.max(0, ((x - A[0]) * dx + (y - A[1]) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(x - A[0] - dx * t, y - A[1] - dy * t);
        if (d < bd) { bd = d; bk = k; bt = t; }
      }
      const A = r[bk - 1], B = r[bk], l = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (bt * l < 0.5) return A;
      if ((1 - bt) * l < 0.5) return B;
      const q = [A[0] + (B[0] - A[0]) * bt, A[1] + (B[1] - A[1]) * bt];
      r.splice(bk, 0, q);
      return q;
    };
    for (const f of found.values()) {
      if (f.l.length < 2 && !f.short) continue; // um ponto só: as vias apenas passam perto, não correm lado a lado
      // [ponto de uma pista, ponto da outra, pista, a seção saiu da pista de menor ordem do par?]. As seções tiradas
      // de UMA das pistas não se encadeiam (cada ponto tem um par só): são as que valem como igualdade rígida.
      for (const [q, B, x, y, A] of f.l) { const v = q[4] || foot(A.raw, q[0], q[1]), o = foot(B.raw, x, y); if (v === o) continue; v.tw = o.tw = 1; twins.push([v, o, A, A.seq < B.seq]); }
    }
  }

  mark('pista dupla');
  // ======================================================================== TERRAPLENAGEM (plataforma de toda via)
  // Regra de projeto (DNIT, Manual de Projeto Geométrico / AASHTO Green Book): nenhuma via é assentada direto no
  // terreno natural. Toda via tem uma PLATAFORMA terraplenada (corte/aterro) com
  //   - greide: linha suave ao longo do eixo; o comprimento das curvas verticais cresce com a velocidade de
  //     projeto (via larga: centenas de metros; rua local: dezenas);
  //   - seção transversal nivelada (caimento <= 8 %), qualquer que seja a inclinação da encosta;
  //   - taludes que devolvem a plataforma ao terreno natural.
  // Aqui isso é UMA correção do relevo, em duas escalas, e o MESMO relevo corrigido serve ao modelo (G) e à
  // malha do chão (model.grade): pista, calçada, prédio e rua vizinha assentam na mesma superfície.
  //   1ª escala, via larga (abaixo); 2ª escala, toda via de carro no nível do chão (bloco seguinte).
  //
  // 1ª ESCALA — via larga / de alta velocidade (expressa, tronco, arterial; fora alça, ponte e túnel) tem greide
  // suave: rampas longas e curvas verticais de centenas de metros, nunca a ondulação do relevo. Onde o relevo
  // oscila embaixo dela, quem está errado é o relevo: a plataforma é terraplenada (corte/aterro).
  //  - cota da plataforma K(x, y): reta ajustada (mínimos quadrados, peso gaussiano de ~100 m) ao relevo medido
  //    ao longo de TODAS as vias largas em volta. É uma função da posição: nó em comum, pistas paralelas da
  //    mesma avenida e os dois lados de uma divisa de tile recebem a mesma cota.
  //  - o relevo vira K na faixa da via e volta ao natural num talude de 30 m; no encontro de ponte/túnel a
  //    faixa acaba ali (rio, via ou trilho embaixo ficam como estão).
  //  - o MESMO relevo corrigido serve ao modelo (G) e à malha do chão (model.grade): tudo que encosta na via
  //    larga (ruas, alças, prédios) acompanha.
  let grade = null;
  const Graw = G; // relevo natural
  // cota de projeto num ponto: reta ajustada (mínimos quadrados, peso gaussiano SIG) às amostras [x, y, h, peso]
  // de `kg` (grade de células RK). Ajuste linear local: sem viés em rampa nem na ponta da via.
  const mkFit = (kg, SIG, RK) => fitFn(kg, SIG, RK, mRaw);
  const abut = new Set(); // encontros de ponte e bocas de túnel: a plataforma acaba ali
  for (const l of lines) if (l.kind && l.fam === 0) { abut.add(ck(l.raw[0])); abut.add(ck(l.raw[l.raw.length - 1])); }
  {
    const wide = lines.filter((l) => !l.kind && !l.p.ramp && (l.key === 'motorway' || l.key === 'trunk' || l.key === 'primary'));
    if (wide.length) {
      const G0 = G, SIG = 100, RK = 2.5 * SIG / mRaw, TAPER = 30, STEP = 12 / mRaw, CS = 64 / mRaw;
      const kg = new Map(), sg = new Map();
      const put = (g, i, j, v) => { const k = i * 4096 + j; let a = g.get(k); if (!a) g.set(k, (a = [])); a.push(v); };
      let hwMax = 0;
      for (const l of wide) {
        const r = l.raw, n = r.length;
        hwMax = Math.max(hwMax, l.w / 2);
        let a = r[0], acc = 0;
        for (let k = 1; k < n; k++) {
          acc += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
          if (acc < STEP && k < n - 1) continue;
          const b = r[k], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (len > 1e-6) {
            const seg = [a[0], a[1], b[0], b[1], l.w / 2, a === r[0] && abut.has(ck(a)), k === n - 1 && abut.has(ck(b))];
            const i0 = Math.floor(Math.min(a[0], b[0]) / CS), i1 = Math.floor(Math.max(a[0], b[0]) / CS);
            const j0 = Math.floor(Math.min(a[1], b[1]) / CS), j1 = Math.floor(Math.max(a[1], b[1]) / CS);
            for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) put(sg, i, j, seg);
            const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
            put(kg, Math.floor(x / RK), Math.floor(y / RK), [x, y, G0(x, y), acc * mRaw]);
          }
          a = b; acc = 0;
        }
      }
      // K numa grade alinhada ao tile (igual nos modelos vizinhos), interpolada: K varia devagar
      // relevo corrigido: h natural -> cota da plataforma, pelo peso da faixa (pad = folga em metros além da borda)
      grade = grade1Fn(sg, gridLerp(mkFit(kg, SIG, RK), ext / 128), hwMax, TAPER, CS, mRaw);
      G = onGround(grade, G0);
    }
  }
  mark('terraplenagem 1ª escala');
  // 2ª ESCALA — toda via de carro no nível do chão (rua local, coletora, alça; a via larga entra de novo, já
  // sobre a própria plataforma). O relevo de partida é o da 1ª escala.
  //  - greide Z ao longo do eixo: o mesmo ajuste linear local, com peso gaussiano de 40 m (curva vertical de rua
  //    local), sobre o relevo medido ao longo de todas essas vias. Função da posição: o nó comum a duas vias sai
  //    com a mesma cota nas duas, e os dois lados de uma divisa de tile também.
  //  - INTERSEÇÃO (regra de projeto: a via secundária chega na seção transversal da principal). Dentro do
  //    pavimento de uma via de maior prioridade (via > alça, classe, largura) o eixo da secundária fica no PLANO
  //    da principal, da borda de entrada à de saída (ou ao nó): T, cruzamento, alça que entra colada na pista.
  //    A diferença entre esse plano e o greide ajustado da secundária não vira degrau na borda: é uma correção
  //    que se dissipa ao longo da própria via (e das que ligam nela) com comprimento de 30 m — a secundária é
  //    cortada/aterrada para chegar na cota da principal, como na obra.
  //  - plataforma num ponto: a cota do eixo no pé da perpendicular (seção nivelada). Entre duas vias (esquina,
  //    pistas vizinhas) é a média das duas ponderada pelo inverso da 4ª potência da distância: em cima de cada
  //    via manda a própria via, e a superfície é uma só, contínua, no cruzamento.
  //  - o relevo vira plataforma na faixa da via (+ folga) e volta ao natural num talude de 12 m; em encontro de
  //    ponte e boca de túnel a faixa acaba ali.
  {
    const roads = lines.filter((l) => !l.kind && l.fam === 0 && l.st.rank >= 1);
    if (roads.length) {
      const G1 = G, g1 = grade, SIG = 40, RK = 2.5 * SIG / mRaw, TAPER = 12, STEP = 12 / mRaw, CS = 48 / mRaw;
      const kg = new Map(), sg = new Map(), cg = new Map(), LD = 30;
      const put = (g, i, j, v) => { const k = i * 4096 + j; let a = g.get(k); if (!a) g.set(k, (a = [])); a.push(v); };
      const cells = (ax, ay, bx, by, fn) => {
        const i0 = Math.floor(Math.min(ax, bx) / CS), i1 = Math.floor(Math.max(ax, bx) / CS), j0 = Math.floor(Math.min(ay, by) / CS), j1 = Math.floor(Math.max(ay, by) / CS);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) fn(i, j);
      };
      let hwMax = 0;
      // 1) cada via reamostrada a cada ~12 m + amostras do relevo no meio dos trechos. As pontas ficam, e também
      //    todo NÓ (ponto do traçado comum a duas vias): é ali que as vias têm de ter a mesma cota, então o nó é
      //    vértice das duas, mesmo quando uma delas só passa por ele
      const seen = new Map(), chains = [];
      for (const l of roads) for (const q of l.raw) { const k = ck(q); seen.set(k, (seen.get(k) || 0) + 1); }
      for (const l of roads) {
        const r = l.raw, n = r.length, V = [r[0]];
        hwMax = Math.max(hwMax, l.w / 2);
        let a = r[0], acc = 0;
        for (let k = 1; k < n; k++) {
          acc += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]);
          if (acc < STEP && k < n - 1 && seen.get(ck(r[k])) < 2 && !r[k].tw) continue; // a seção de pista dupla também é vértice
          const b = r[k];
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6) {
            const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
            put(kg, Math.floor(x / RK), Math.floor(y / RK), [x, y, G1(x, y), acc * mRaw]);
            V.push(b);
          }
          a = b; acc = 0;
        }
        if (V.length < 2) continue;
        // vértices da plataforma a cada <= 4 m (as amostras do relevo continuam a cada ~12 m): a curva vertical e o
        // plano da via principal num cruzamento precisam de resolução menor que a largura de uma pista
        for (let i = V.length - 1; i > 0; i--) {
          const p = V[i - 1], q = V[i], ns = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) * mRaw / 4);
          for (let j = ns - 1; j > 0; j--) { const w = [p[0] + (q[0] - p[0]) * j / ns, p[1] + (q[1] - p[1]) * j / ns]; w.sub = 1; V.splice(i, 0, w); }
        }
        const c = { l, V, hw: l.w / 2, pr: (l.p.ramp ? 0 : 100) + l.st.rank * 10 + Math.min(9, l.w / 4) };
        chains.push(c);
        for (let i = 0; i < V.length - 1; i++) cells(V[i][0], V[i][1], V[i + 1][0], V[i + 1][1], (ci, cj) => put(cg, ci, cj, [c, i]));
      }
      mark('2ª: reamostragem');
      // ENTRONCAMENTO EM T ENTRE VIAS DA MESMA CLASSE (regra de projeto: a via que PASSA mantém o greide; a que
      // TERMINA nela é a secundária e chega na seção transversal da outra). Classe e largura empatam na maioria
      // das esquinas de bairro; sem principal, a rua que desce a ladeira chegava com a própria rampa em cima da
      // pista da outra (degrau de até 0,6 m na borda). Braço que termina = ponta de via sem continuação em linha
      // reta no nó, onde dois outros braços seguem em linha reta. A prioridade dele fica logo abaixo da de quem passa.
      {
        const arms = new Map();
        const arm = (c, i, j, end) => {
          const q = c.V[i], o = c.V[j], d = Math.hypot(o[0] - q[0], o[1] - q[1]) || 1, k = ck(q);
          let a = arms.get(k); if (!a) arms.set(k, (a = [])); a.push({ c, x: (o[0] - q[0]) / d, y: (o[1] - q[1]) / d, end });
        };
        for (const c of chains) { const m = c.V.length; for (let i = 0; i < m; i++) { if (!(seen.get(ck(c.V[i])) >= 2)) continue; if (i > 0) arm(c, i, i - 1, i === m - 1); if (i < m - 1) arm(c, i, i + 1, i === 0); } }
        const STRAIGHT = -0.82; // braços opostos a menos de ~35° da linha reta
        for (let pass = 0, ch = true; ch && pass < 4; pass++) {
          ch = false;
          for (const A of arms.values()) {
            if (A.length < 3) continue;
            for (const a of A) {
              if (!a.end || A.some((b) => b !== a && b.c !== a.c && a.x * b.x + a.y * b.y < STRAIGHT)) continue;
              let thr = Infinity;
              for (let i = 0; i < A.length; i++) for (let j = i + 1; j < A.length; j++) {
                const b = A[i], d = A[j];
                if (b === a || d === a || b.c === a.c || d.c === a.c || b.x * d.x + b.y * d.y >= STRAIGHT) continue;
                thr = Math.min(thr, b.c.pr, d.c.pr);
              }
              if (thr < Infinity && a.c.pr > thr - 0.6 && a.c.pr <= thr + 0.5) { a.c.pr = thr - 0.6; ch = true; }
            }
          }
        }
      }
      mark('2ª: entroncamento em T');
      // 2) interseção: (x, y) de uma via cai no pavimento de outra de maior prioridade? -> [via, trecho, t]
      const host = (x, y, me, only) => {
        let best = null, bp = -1, bd = 0;
        for (const e of cg.get(Math.floor(x / CS) * 4096 + Math.floor(y / CS)) || []) {
          const c = e[0];
          if (only ? c !== only : c === me || c.pr <= me.pr + 0.5 || c.l.layer !== me.l.layer) continue;
          const p = c.V[e[1]], q = c.V[e[1] + 1], dx = q[0] - p[0], dy = q[1] - p[1];
          const t = Math.min(1, Math.max(0, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1)));
          const d = Math.hypot(x - p[0] - dx * t, y - p[1] - dy * t) * mRaw;
          if (d > c.hw) continue;
          if (c.pr > bp + 0.5 || (c.pr > bp - 0.5 && d < bd)) { best = [c, e[1], t, d]; bp = c.pr; bd = d; }
        }
        return best;
      };
      // vértices (por posição: o nó comum a duas vias é um só) e trechos; onde a via cruza a borda de uma
      // principal entra um vértice a mais, na borda
      const vid = new Map(), VX = [], VY = [], top = [], con = [], nb = [], edges = [];
      const vert = (q, pr, h) => {
        const k = ck(q); let v = vid.get(k);
        if (v === undefined) { vid.set(k, v = VX.length); VX.push(q[0]); VY.push(q[1]); top.push(pr); con.push(null); nb.push([]); }
        else if (pr > top[v]) top[v] = pr;
        if (h && (!con[v] || h[0].pr > con[v][0].pr)) con[v] = h;
        return v;
      };
      const orig = new Set(); // vértices do traçado (os de subdivisão e os de borda ficam fora)
      for (const c of chains) {
        const V = c.V, m = V.length, H = V.map((q) => host(q[0], q[1], c));
        let pv = vert(V[0], c.pr, H[0]);
        const path = c.path = [pv];
        orig.add(pv);
        for (let i = 1; i < m; i++) {
          const A = H[i - 1] && H[i - 1][0], B = H[i] && H[i][0];
          if (!A !== !B) {
            const on = A || B; let lo = A ? 0 : 1, hi = A ? 1 : 0, hh = A ? H[i - 1] : H[i]; // lo: dentro, hi: fora
            for (let it = 0; it < 12; it++) {
              const u = (lo + hi) / 2, h = host(V[i - 1][0] + (V[i][0] - V[i - 1][0]) * u, V[i - 1][1] + (V[i][1] - V[i - 1][1]) * u, c, on);
              if (h) { lo = u; hh = h; } else hi = u;
            }
            if (lo > 0.02 && lo < 0.98) {
              const q = [V[i - 1][0] + (V[i][0] - V[i - 1][0]) * lo, V[i - 1][1] + (V[i][1] - V[i - 1][1]) * lo], w = vert(q, c.pr, hh);
              if (w !== pv) { edges.push([pv, w, c, i === 1 && A === null ? 0 : -1]); pv = w; path.push(w); }
            }
          }
          const w = vert(V[i], c.pr, H[i]);
          if (w !== pv) { edges.push([pv, w, c, -1]); path.push(w); if (V[i].sub) (c.sub ??= new Set()).add(w); }
          if (!V[i].sub) orig.add(w);
          pv = w;
        }
        c.v0 = vid.get(ck(V[0])); c.v1 = vid.get(ck(V[m - 1]));
      }
      mark('2ª: vértices e interseções (host)');
      // 3) cota dos vértices: greide ajustado + correção. Vértice dentro de uma principal (e que não é de uma via
      //    tão importante quanto ela) fica no plano dela; nos outros a correção relaxa (decai com LD ao longo da via).
      //    HIERARQUIA: num nó, quem define a cota é a via mais importante que passa por ele; a correção só chega ao
      //    nó pelos trechos dessa classe. A rua que é cortada para chegar na avenida não arrasta a avenida junto.
      const fit = mkFit(kg, SIG, RK), NV = VX.length, FZ = new Float64Array(NV), ZV = new Float64Array(NV);
      for (let v = 0; v < NV; v++) { let z = fit(VX[v], VY[v]); if (z !== z) z = G1(VX[v], VY[v]); FZ[v] = ZV[v] = z; if (con[v] && con[v][0].pr <= top[v] + 0.5) con[v] = null; }
      // PISTA DUPLA: o greide das duas pistas é um só, o da linha de projeto no canteiro — o ajuste é avaliado no
      // ponto médio da seção e vale para os dois vértices. Como os dois são vértices do traçado (nós do greide) na
      // mesma estação, as duas pistas saem com o mesmo perfil entre uma seção e a seguinte.
      const TW = [];
      for (const [a, b] of twins) {
        const va = vid.get(ck(a)), vb = vid.get(ck(b));
        if (va === undefined || vb === undefined || va === vb) continue;
        let z = fit((VX[va] + VX[vb]) / 2, (VY[va] + VY[vb]) / 2); if (z !== z) z = (FZ[va] + FZ[vb]) / 2;
        FZ[va] = ZV[va] = FZ[vb] = ZV[vb] = z; TW.push(va, vb);
      }
      // o greide ajustado vale nos vértices do traçado; os de subdivisão e de borda ficam na reta entre eles (o
      // ajuste tem uma amostra por trecho do traçado: avaliado no meio de um trecho longo ele faz patamar e degrau)
      for (const c of chains) {
        const P = c.path;
        for (let a = 0; a < P.length - 1;) {
          let b = a + 1, len = 0; const cum = [0];
          for (;; b++) { len += Math.hypot(VX[P[b]] - VX[P[b - 1]], VY[P[b]] - VY[P[b - 1]]); cum.push(len); if (b === P.length - 1 || orig.has(P[b])) break; }
          for (let k = a + 1; k < b; k++) if (!orig.has(P[k])) FZ[P[k]] = ZV[P[k]] = FZ[P[a]] + (FZ[P[b]] - FZ[P[a]]) * cum[k - a] / (len || 1);
          a = b;
        }
      }
      for (const e of edges) { const L = Math.max(0.5, Math.hypot(VX[e[1]] - VX[e[0]], VY[e[1]] - VY[e[0]]) * mRaw); nb[e[0]].push(e[1], L, e[2].pr); nb[e[1]].push(e[0], L, e[2].pr); }
      const fixedL = [];
      for (let v = 0; v < NV; v++) if (con[v]) { const h = con[v], V = h[0].V; fixedL.push(v, vid.get(ck(V[h[1]])), vid.get(ck(V[h[1] + 1])), h[2], CROSS * h[3]); }
      // os laços pesados (passos 3 e 4) rodam em funções à parte sobre arrays planos: buildModel é grande demais
      // para o compilador otimizante do V8, e aqui dentro eles ficavam no nível básico
      const fixed = Float64Array.from(fixedL, (x) => (x === undefined ? NaN : x)), TWa = Int32Array.from(TW), TOP = Float64Array.from(top);
      const isCon = new Uint8Array(NV), off = new Int32Array(NV + 1);
      for (let v = 0; v < NV; v++) { if (con[v]) isCon[v] = 1; off[v + 1] = off[v] + nb[v].length / 3; }
      const nbV = new Int32Array(off[NV]), nbL = new Float64Array(off[NV]), nbP = new Float64Array(off[NV]);
      for (let v = 0; v < NV; v++) { const a = nb[v]; for (let k = 0, o = off[v]; k < a.length; k += 3, o++) { nbV[o] = a[k]; nbL[o] = a[k + 1]; nbP[o] = a[k + 2]; } }
      if (fixed.length) relaxCorrection(40, NV, isCon, off, nbV, nbL, nbP, TOP, FZ, ZV, fixed, TWa, LD);
      mark('2ª: relaxação 40×');
      // 4) CURVA VERTICAL DA PLATAFORMA (a mesma regra de suavidade do greide das estruturas, 5c): ao longo de toda
      //    via no chão a rampa muda no máximo KVERT por metro. Sem ela a secundária saía do plano da principal direto
      //    para a própria ladeira, numa quina na borda da pista cruzada (lombada/vala de até 20 %): na obra a curva
      //    vertical da secundária começa ANTES da interseção e chega tangente à seção da principal. Aqui cada quina
      //    vira parábola. Dentro da principal a secundária fica na SEÇÃO dela, e a seção pode inclinar até o caimento
      //    máximo (CROSS): a cota do ponto fica a no máximo CROSS x distância ao eixo do plano nivelado. Seção rígida
      //    em nível fazia terraço: a travessa de 15 m entre duas ruas de encosta virava um degrau de 40 %. O nó só se
      //    move pelas vias da classe mais alta que passam nele (hierarquia do passo 3); o resto é cortado/aterrado.
      {
        let nP = 0;
        for (const c of chains) nP += c.path.length;
        const cOff = new Int32Array(chains.length + 1), cV = new Int32Array(nP), cL = new Float64Array(nP), cLo = new Float64Array(chains.length), cK = new Float64Array(chains.length);
        chains.forEach((c, ci) => {
          const P = c.path, o = cOff[ci];
          for (let i = 0; i < P.length; i++) { const v = P[i]; cV[o + i] = v; cL[o + i] = i ? Math.max(0.05, Math.hypot(VX[v] - VX[P[i - 1]], VY[v] - VY[P[i - 1]]) * mRaw) : 0; }
          cOff[ci + 1] = o + P.length; cLo[ci] = c.pr + 0.5; cK[ci] = (c.l.p.ramp ? KPLAT.ramp : KPLAT[c.l.key]) || 0.004;
        });
        // curva mais longa = mais vértices a acomodar: o relaxamento local precisa de mais passadas (para cedo se convergir)
        verticalCurve(400, fixed, TWa, isCon, ZV, TOP, cOff, cV, cL, cLo, cK);
      }
      mark('2ª: curva vertical');
      // trechos da plataforma: vértices de subdivisão que ficaram na reta entre os vizinhos não viram trecho
      for (const c of chains) {
        const P = c.path, sub = c.sub, a0 = abut.has(ck(c.V[0])), a1 = abut.has(ck(c.V[c.V.length - 1]));
        for (let a = 0; a < P.length - 1;) {
          let b = a + 1;
          ext: while (b < P.length - 1 && sub && sub.has(P[b]) && nb[P[b]].length === 6) {
            const va = P[a], ve = P[b + 1], len = Math.hypot(VX[ve] - VX[va], VY[ve] - VY[va]) || 1;
            for (let k = a + 1; k <= b; k++) { const t = Math.hypot(VX[P[k]] - VX[va], VY[P[k]] - VY[va]) / len; if (Math.abs(ZV[P[k]] - ZV[va] - (ZV[ve] - ZV[va]) * t) > 0.012) break ext; }
            b++;
          }
          const seg = [VX[P[a]], VY[P[a]], VX[P[b]], VY[P[b]], c.hw, P[a] === c.v0 && a0, P[b] === c.v1 && a1, ZV[P[a]], ZV[P[b]]];
          cells(seg[0], seg[1], seg[2], seg[3], (i, j) => put(sg, i, j, seg));
          a = b;
        }
      }
      mark('2ª: trechos da plataforma');
      grade = grade2Fn(g1, sg, hwMax, TAPER, CS, mRaw);
      G = onGround(grade, Graw);
    }
  }

  mark('terraplenagem 2ª escala');
  // ======================================================================== PERFIL VERTICAL (greide)
  // Regras de projeto (DNIT/AASHTO), aplicadas a toda a malha de uma vez:
  //  1. vias que compartilham um nó estão na MESMA cota ali; vias que se cruzam sem nó estão em níveis
  //     diferentes, e quem passa por cima é dado pelo `layer` (ponte sem layer = 1).
  //  2. ponte/viaduto é uma estrutura reta entre os encontros (corda entre as cotas das pontas), nunca
  //     acompanha o fundo do vale. Sem nada identificado embaixo, fica na corda: não inventa lombada.
  //  3. em cada cruzamento em desnível: fundo da laje >= pista de baixo + gabarito (5,5 m via; 6,8 m trilho).
  //  4. a cota exigida se espalha pelo grafo caindo no máximo a rampa da classe da via (5% expressa ... 9% local),
  //     com concordância vertical (curva em S) no pé e no topo. Quem está ligado sobe junto (aterro de acesso).
  //  5. dentro da estrutura o tabuleiro não desce e sobe de novo entre dois pontos altos.
  //  6. níveis resolvidos de baixo para cima: o 2º nível usa a cota final do 1º.
  const effLayer = (l) => l.layer || (l.kind === 'bridge' ? 1 : l.kind === 'tunnel' ? -1 : 0);
  const bridges = lines.filter((l) => l.kind === 'bridge'), tunnels = lines.filter((l) => l.kind === 'tunnel');

  // ---- 1) cruzamentos em desnível (no traçado original: cruzamento raso não some com a suavização)
  const cons = [];
  if (bridges.length) {
    const CELL = ext / 32, grid = new Map();
    const cells = (ax, ay, bx, by, fn) => {
      const i0 = Math.floor(Math.min(ax, bx) / CELL), i1 = Math.floor(Math.max(ax, bx) / CELL);
      const j0 = Math.floor(Math.min(ay, by) / CELL), j1 = Math.floor(Math.max(ay, by) / CELL);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(i * 4099 + j);
    };
    const segs = [];
    for (const ln of lines) {
      if (ln.kind === 'tunnel') continue;
      const R0 = ln.orig;
      for (let k = 1; k < R0.length; k++) {
        const a = R0[k - 1], b = R0[k], s = segs.length;
        segs.push([a[0], a[1], b[0], b[1], ln]);
        cells(a[0], a[1], b[0], b[1], (c) => { let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(s); });
      }
    }
    const stamp = new Int32Array(segs.length);
    let st = 0;
    for (const b of bridges) {
      const RB = b.orig, lb = effLayer(b);
      for (let k = 1; k < RB.length; k++) {
        const A = RB[k - 1], B = RB[k];
        st++;
        cells(A[0], A[1], B[0], B[1], (c) => {
          for (const si of grid.get(c) || []) {
            if (stamp[si] === st) continue;
            stamp[si] = st;
            const s = segs[si], o = s[4];
            if (o === b || effLayer(o) >= lb) continue; // mesmo nível sem nó em comum: dado ambíguo, não inventa
            if (!segCross(A[0], A[1], B[0], B[1], s[0], s[1], s[2], s[3])) continue;
            const d1 = (s[2] - s[0]) * (A[1] - s[1]) - (s[3] - s[1]) * (A[0] - s[0]), d2 = (s[2] - s[0]) * (B[1] - s[1]) - (s[3] - s[1]) * (B[0] - s[0]);
            const t = d1 / (d1 - d2 || 1);
            cons.push({ b, o, x: A[0] + (B[0] - A[0]) * t, y: A[1] + (B[1] - A[1]) * t });
          }
        });
      }
    }
    // o ponto do cruzamento vira vértice nas duas vias (já suavizadas): é ali que a folga é medida
    const insertAt = (r, x, y) => {
      let bd = Infinity, bk = 1, bt = 0;
      for (let k = 1; k < r.length; k++) {
        const A = r[k - 1], B = r[k], dx = B[0] - A[0], dy = B[1] - A[1];
        const t = Math.min(1, Math.max(0, ((x - A[0]) * dx + (y - A[1]) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(x - A[0] - dx * t, y - A[1] - dy * t);
        if (d < bd) { bd = d; bk = k; bt = t; }
      }
      const A = r[bk - 1], B = r[bk], l = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (bt * l < 0.5) return A;
      if ((1 - bt) * l < 0.5) return B;
      const q = [A[0] + (B[0] - A[0]) * bt, A[1] + (B[1] - A[1]) * bt];
      q.x = 1; // vértice só desta via: as duas vias do cruzamento NÃO se ligam ali
      r.splice(bk, 0, q);
      return q;
    };
    for (const c of cons) { c.qb = insertAt(c.b.raw, c.x, c.y); c.qo = insertAt(c.o.raw, c.x, c.y); }
  }

  mark('cruzamentos em desnível');
  // ---- 2) grafo único: chão + pontes (cada vértice é um nó; coordenada igual = mesmo nó). Túnel fica de fora.
  // aresta: [vizinho, comprimento (m), família, rampa por metro, é ponte]
  const nid = new Map(), adj = [], px = [], py = [], brN = [], grN = [], brDeg = [];
  const nodeId = (q) => {
    const k = q.x ? null : ck(q); let id = q.x ? undefined : nid.get(k);
    if (id === undefined) { id = adj.length; if (q.x) q.id = id; else nid.set(k, id); adj.push([]); px.push(q[0]); py.push(q[1]); brN.push(0); grN.push(0); brDeg.push(0); }
    return id;
  };
  const aArms = [], aKeys = [], jArms = [];
  const deg = new Map(); // grau por coordenada (todas as vias): cruzamentos
  const bump = (q) => { if (!q.x) deg.set(ck(q), (deg.get(ck(q)) || 0) + 1); };
  for (const ln of lines) {
    const r = ln.raw, br = ln.kind === 'bridge' ? 1 : 0;
    ln.g = ((ln.p.ramp ? Math.max(GRADE[ln.key], 0.08) : GRADE[ln.key]) || 0.08); // rampa de projeto da classe
    for (let k = 0; k < r.length; k++) { bump(r[k]); if (k > 0 && k < r.length - 1) bump(r[k]); }
    if (ln.kind === 'tunnel') continue;
    ln.ids = r.map(nodeId);
    for (const id of ln.ids) if (br) brN[id] = 1; else grN[id] = 1;
    // braços de via comum (sem alça, sem ponte) em cada nó: é o que define um cruzamento de rua em nível
    if (!br && !ln.p.ramp && ln.st.rank >= 1) for (let k = 0; k < r.length; k++) {
      if (r[k].x) continue;
      const id = ln.ids[k];
      aArms[id] = (aArms[id] || 0) + (k > 0) + (k < r.length - 1);
      (aKeys[id] || (aKeys[id] = new Set())).add(ln.key);
    }
    // braços de qualquer via de rua (alça inclusive): entroncamento na descida de uma boca de túnel (T5)
    if (!br && ln.st.rank >= 1) for (let k = 0; k < r.length; k++) if (!r[k].x) jArms[ln.ids[k]] = (jArms[ln.ids[k]] || 0) + (k > 0) + (k < r.length - 1);
    for (let k = 1; k < r.length; k++) {
      const a = ln.ids[k - 1], b = ln.ids[k], len = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
      adj[a].push(b, len, ln.fam, ln.g, br); adj[b].push(a, len, ln.fam, ln.g, br);
      if (br) { brDeg[a]++; brDeg[b]++; }
    }
  }
  for (const ln of lines) { ln.dg0 = deg.get(ck(ln.raw[0])); ln.dg1 = deg.get(ck(ln.raw[ln.raw.length - 1])); }
  const N = adj.length, gC = new Float64Array(N).fill(NaN);
  const gN = (i) => (gC[i] === gC[i] ? gC[i] : (gC[i] = G(px[i], py[i])));

  // ---- 3) cota de referência das estruturas: corda entre os dois encontros mais próximos (rf = corda - relevo)
  // encontro = nó da ponte que também é de via no chão, ou ponta solta da estrutura
  const rf = new Float64Array(N);
  const t1 = new Int32Array(N).fill(-1), t2 = new Int32Array(N).fill(-1), d1 = new Float64Array(N), d2 = new Float64Array(N);
  if (bridges.length) {
    const heap = [];
    const term = (i) => brN[i] && (grN[i] || brDeg[i] === 1);
    for (let i = 0; i < N; i++) if (term(i)) heapPush(heap, 0, i, i);
    while (heap.length) {
      const [v, id, t] = heapPop(heap);
      if (t1[id] === t || t2[id] >= 0) continue;
      if (t1[id] < 0) { t1[id] = t; d1[id] = -v; } else { t2[id] = t; d2[id] = -v; }
      if (t !== id && term(id)) continue; // a corda vai de encontro a encontro, não passa por cima de um
      const a = adj[id];
      for (let k = 0; k < a.length; k += 5) {
        if (!a[k + 4]) continue;
        const nb = a[k];
        if (t2[nb] < 0 && t1[nb] !== t) heapPush(heap, v - a[k + 1], nb, t);
      }
    }
    for (let i = 0; i < N; i++) {
      if (!brN[i] || t1[i] < 0 || t1[i] === i) continue;
      const g1 = gN(t1[i]);
      const chord = t2[i] >= 0 ? (g1 * d2[i] + gN(t2[i]) * d1[i]) / (d1[i] + d2[i] || 1) : g1;
      rf[i] = Math.max(0, chord - gN(i)); // morro acima da corda: a pista acompanha o chão
    }
  }

  // ---- túneis, 1ª parte (regras T1–T4 do cabeçalho): grafo dos túneis e teto de cota de cada ponto
  // Nó = ponto do eixo (a cada DENS m); vértices iguais de túneis diferentes são o mesmo nó, então o túnel
  // partido em vários pedaços (ou em vários tiles) tem um perfil só. Boca = nó que também é de via de superfície.
  const TN = { g: [], adj: [], open: [], fam: [], key: [], zc: null };
  // menor cota vence e sobe pela rampa de cada trecho (x mul): o perfil mais alto que respeita todos os tetos
  const tunRelax = (z, seeds, mul) => {
    const heap = [];
    for (const i of seeds) heapPush(heap, -z[i], i);
    while (heap.length) {
      const [v, i] = heapPop(heap);
      if (-v > z[i] + 1e-9) continue;
      const a = TN.adj[i];
      for (let k = 0; k < a.length; k += 3) {
        const nz = z[i] + a[k + 2] * mul * a[k + 1];
        if (nz < z[a[k]] - 1e-9) { z[a[k]] = nz; heapPush(heap, -nz, a[k]); }
      }
    }
  };
  {
    const tk = new Map(), LC = 30; // LC = comprimento do corte de emboque
    const node = (q, fam) => {
      const k = q[5] ? ck(q) : null;
      let i = k === null ? undefined : tk.get(k);
      if (i === undefined) {
        i = TN.g.length; if (k !== null) tk.set(k, i);
        const id = k === null ? undefined : nid.get(k);
        TN.g.push(G(q[0], q[1])); TN.adj.push([]); TN.fam.push(fam); TN.key.push(k);
        TN.open.push(id !== undefined && adj[id].length > 0 ? id : -1);
      }
      return i;
    };
    for (const t of tunnels) {
      const P = t.pts = densify(t.raw, mRaw);
      t.tn = P.map((q) => node(q, t.fam));
      for (let k = 0; k < P.length; k++) {
        P[k][4] = TN.g[t.tn[k]];
        if (!k) continue;
        const a = t.tn[k - 1], b = t.tn[k], len = P[k][3] - P[k - 1][3];
        TN.adj[a].push(b, len, t.g); TN.adj[b].push(a, len, t.g);
      }
      t.open0 = TN.open[t.tn[0]] >= 0; t.open1 = TN.open[t.tn[P.length - 1]] >= 0;
    }
    const n = TN.g.length, c = new Float64Array(n).fill(Infinity), cut = new Uint8Array(n);
    // T4: profundidade da boca = o que o terreno NÃO sobe nos primeiros LC metros (chão plano: tudo; encosta: nada)
    for (let p = 0; p < n; p++) {
      if (TN.open[p] < 0) continue;
      let rise = 0;
      const dist = new Map([[p, 0]]), st = [p];
      while (st.length) {
        const i = st.pop(), d = dist.get(i), a = TN.adj[i];
        cut[i] = 1; rise = Math.max(rise, TN.g[i] - TN.g[p]);
        for (let k = 0; k < a.length; k += 3) {
          const nd = d + a[k + 1];
          if (nd <= LC && nd < (dist.get(a[k]) ?? Infinity)) { dist.set(a[k], nd); st.push(a[k]); }
        }
      }
      c[p] = TN.g[p] - Math.max(0, TUN_D - rise);
    }
    // T3: fora do corte de emboque, cobertura inteira; dentro dele o piso só não pode ficar acima do chão
    for (let i = 0; i < n; i++) if (TN.open[i] < 0) c[i] = cut[i] ? TN.g[i] : TN.g[i] - TUN_D;
    tunRelax(c, c.keys(), 1);
    TN.zc = c;
    for (const t of tunnels) for (let k = 0; k < t.pts.length; k++) t.pts[k][2] = c[t.tn[k]] - t.pts[k][4]; // provisório: o definitivo sai em tunnelFinal
  }
  // ---- túneis, 2ª parte: perfil definitivo, depois que as vias de superfície têm a cota final
  const tunnelFinal = () => {
    const n = TN.g.length;
    if (!n) return;
    const zc = TN.zc, zA = new Float64Array(n).fill(NaN), byKey = new Map();
    for (let i = 0; i < n; i++) if (TN.open[i] >= 0) byKey.set(TN.key[i], i);
    const SG = 32 / mRaw, sg = new Map(), segs = [];
    for (const t of tunnels) for (let k = 1; k < t.pts.length; k++) {
      const a = t.pts[k - 1], b = t.pts[k], id = segs.length; segs.push(t, k);
      for (let x = Math.floor(Math.min(a[0], b[0]) / SG); x <= Math.floor(Math.max(a[0], b[0]) / SG); x++)
        for (let y = Math.floor(Math.min(a[1], b[1]) / SG); y <= Math.floor(Math.max(a[1], b[1]) / SG); y++) {
          const cc = x * 16411 + y; let l = sg.get(cc); if (!l) sg.set(cc, (l = [])); l.push(id);
        }
    }
    // relevo do ponto: as vias que o modelo entrega (out) já o têm em q[4]; as de fora da área, não
    const inOut = new Set(out), low = [];
    let hasG = false;
    const za = (q) => (hasG || q[4] ? q[4] : G(q[0], q[1])) + q[2];
    for (const ln of lines) {
      if (ln.kind === 'tunnel' || !ln.pts || ln.pts.length < 2) continue;
      const P = ln.pts, m = P.length;
      hasG = inOut.has(ln);
      for (let k = 0; k < m; k++) {
        const q = P[k];
        // T1: cota da via de acesso na boca
        if (q[5] || k === 0 || k === m - 1) { const i = byKey.get(ck(q)); if (i !== undefined && !(zA[i] >= za(q))) zA[i] = za(q); }
        if (!k || ln.kind) continue;
        // T3: o teto fica 1 m abaixo do piso de toda via de chão que cruza por cima (inclusive via em trincheira)
        const c = P[k - 1];
        for (let x = Math.floor(Math.min(c[0], q[0]) / SG); x <= Math.floor(Math.max(c[0], q[0]) / SG); x++)
          for (let y = Math.floor(Math.min(c[1], q[1]) / SG); y <= Math.floor(Math.max(c[1], q[1]) / SG); y++) {
            const l = sg.get(x * 16411 + y);
            if (!l) continue;
            for (const id of l) {
              const t = segs[id], kt = segs[id + 1], a = t.pts[kt - 1], b = t.pts[kt];
              const rx = b[0] - a[0], ry = b[1] - a[1], sx = q[0] - c[0], sy = q[1] - c[1], den = rx * sy - ry * sx;
              if (Math.abs(den) < 1e-9) continue;
              const u = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, v = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
              if (u < 0 || u > 1 || v < 0 || v > 1) continue;
              const na = t.tn[kt - 1], nb = t.tn[kt], len = b[3] - a[3];
              if ((TN.open[na] >= 0 && u * len < 3) || (TN.open[nb] >= 0 && (1 - u) * len < 3)) continue; // é a própria via de acesso, na boca
              const lim = za(c) + (za(q) - za(c)) * v - TUN_CL - 1;
              for (const i of [na, nb]) if (lim < zc[i] - 1e-6) { zc[i] = lim; low.push(i); }
            }
          }
      }
    }
    tunRelax(zc, low, 1);
    for (let i = 0; i < n; i++) if (TN.open[i] >= 0 && !(zA[i] === zA[i])) zA[i] = zc[i]; // boca sem via neste modelo
    // T2: corda reta entre as duas bocas mais próximas (mesma construção da corda das pontes)
    const t1 = new Int32Array(n).fill(-1), t2 = new Int32Array(n).fill(-1), d1 = new Float64Array(n), d2 = new Float64Array(n), heap = [];
    for (let i = 0; i < n; i++) if (TN.open[i] >= 0) heapPush(heap, 0, i, i);
    while (heap.length) {
      const [v, id, t] = heapPop(heap);
      if (t1[id] === t || t2[id] >= 0) continue;
      if (t1[id] < 0) { t1[id] = t; d1[id] = -v; } else { t2[id] = t; d2[id] = -v; }
      if (t !== id && TN.open[id] >= 0) continue;
      const a = TN.adj[id];
      for (let k = 0; k < a.length; k += 3) { const nb = a[k]; if (t2[nb] < 0 && t1[nb] !== t) heapPush(heap, v - a[k + 1], nb, t); }
    }
    // piso: a partir de cada boca o túnel não desce mais depressa que o limite da classe (T1 vence a cobertura)
    const F = new Float64Array(n).fill(-Infinity);
    for (let i = 0; i < n; i++) if (TN.open[i] >= 0) { F[i] = zA[i]; heapPush(heap, zA[i], i); }
    while (heap.length) {
      const [v, i] = heapPop(heap);
      if (v < F[i] - 1e-9) continue;
      const a = TN.adj[i];
      for (let k = 0; k < a.length; k += 3) {
        const nv = F[i] - a[k + 2] * GLIM * a[k + 1];
        if (nv > F[a[k]] + 1e-9) { F[a[k]] = nv; heapPush(heap, nv, a[k]); }
      }
    }
    const z = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const H = TN.open[i] >= 0 ? zA[i] : t1[i] < 0 ? Infinity : t2[i] >= 0 ? (zA[t1[i]] * d2[i] + zA[t2[i]] * d1[i]) / (d1[i] + d2[i] || 1) : zA[t1[i]];
      z[i] = Math.max(Math.min(H, zc[i]), F[i]);
    }
    tunRelax(z, z.keys(), GLIM); // nenhum trecho acima do limite de rampa (as bocas não mexem: o piso F já garante)
    for (const t of tunnels) for (let k = 0; k < t.pts.length; k++) t.pts[k][2] = z[t.tn[k]] - t.pts[k][4];
  };

  mark('grafo, estruturas e túneis');
  // ---- 4) propagação das cotas exigidas pelo grafo (maior valor vence; cai a rampa de cada via por metro)
  const up = new Float64Array(N), down = new Float64Array(N); // 64 bits: o heap compara com o valor guardado
  const upH = new Float64Array(N), downH = new Float64Array(N);
  // cruzamento de ruas em nível fica NO CHÃO: é a âncora do greide. O aterro de acesso de uma ponte cabe entre
  // a cabeceira e o cruzamento mais próximo (lá a rua já existe na cota do terreno); se o espaço é curto, a
  // rampa aperta (até 1,6x a da classe) e o que faltar sai da altura, nunca do cruzamento. Entroncamento só
  // com alça não é âncora: alça sobe junto com o acesso.
  const CAPG = GLIM, cap = new Float64Array(N).fill(Infinity);
  {
    const heap = [];
    for (let i = 0; i < N; i++) if (!brN[i] && aArms[i] >= 3 && (aKeys[i].size >= 2 || aArms[i] >= 4)) { cap[i] = 0; heapPush(heap, 0, i); }
    // T5: o primeiro entroncamento a partir de uma boca de túnel é âncora, mesmo o de vias da mesma classe ou
    // de alça. A pista que se junta ali é a lateral de superfície: quem desce é só o trecho exclusivo do túnel
    // (sem isso a lateral afundava junto e as duas trincheiras se atravessavam).
    for (let t = 0; t < TN.g.length; t++) {
      const id0 = TN.open[t];
      if (id0 < 0 || TN.fam[t] !== 0) continue;
      const dist = new Map([[id0, 0]]), st = [id0];
      while (st.length) {
        const i = st.pop(), d = dist.get(i);
        if (!brN[i] && jArms[i] >= 3) { if (cap[i] > 0) { cap[i] = 0; heapPush(heap, 0, i); } continue; }
        const a = adj[i];
        for (let k = 0; k < a.length; k += 5) {
          const nd = d + a[k + 1];
          if (a[k + 2] === 0 && nd <= 160 && nd < (dist.get(a[k]) ?? Infinity)) { dist.set(a[k], nd); st.push(a[k]); }
        }
      }
    }
    while (heap.length) {
      const [v, id] = heapPop(heap);
      if (-v > cap[id] || cap[id] > 14) continue;
      const a = adj[id];
      for (let k = 0; k < a.length; k += 5) {
        if (a[k + 2] !== 0) continue;
        const nv = cap[id] + a[k + 3] * CAPG * a[k + 1], nb = a[k];
        if (nv < cap[nb]) { cap[nb] = nv; heapPush(heap, -nv, nb); }
      }
    }
  }
  const capF = VC; // concordância na saída do cruzamento
  // GABARITO (regra rígida, acima da âncora): quem passa por cima de outra via tem de liberar a altura livre dela.
  // hd = cota mínima que o gabarito exige em cada nó; cai pela rampa LIMITE (GLIM x a da classe) e atravessa os
  // cruzamentos: se o cruzamento em nível está perto demais da travessia, é ele que sobe (com todas as ruas
  // que chegam nele), nunca o tabuleiro que corta a pista de baixo.
  const hd = new Float64Array(N), hdH = new Float64Array(N);
  const fin = (i) => Math.max(Math.min(S2(up[i], upH[i]), capF(cap[i])), S2(hd[i], hdH[i]));
  // rebaixo (trincheira) de um nó: a âncora vale para ele como vale para a subida — a trincheira nasce do
  // cruzamento em nível em curva e na rampa limite, nunca em degrau; se o espaço é curto, sai da profundidade
  const dep = (i) => Math.min(S2(down[i], downH[i]), capF(cap[i]));
  const twA = new Float64Array(N); // ajuste de seção da pista dupla (mais abaixo); zero até lá
  const liftN = (i) => rf[i] + fin(i) - dep(i) + twA[i];
  // níveis de baixo para cima no modelo INTEIRO (ruas e trilhos juntos): o viaduto de rua sobre um viaduto de
  // trem usa a cota final do trem (resolver uma família inteira antes da outra deixava a rua 5 m baixa demais)
  const FAM = [0, 1].map((fam) => {
    const heap = [];
    // queda do potencial num trecho: liftFall (regra da cota absoluta); referência = relevo, ou a corda entre
    // encontros na ponte (rf). sg = -1 na trincheira (espelho).
    const fall = (id, k, a, mul, sg) => liftFall(a[k + 3] * mul * a[k + 1], sg * (gN(a[k]) + rf[a[k]] - gN(id) - rf[id]));
    const relax = (val, top, sg = 1) => {
      while (heap.length) {
        const [v, id] = heapPop(heap);
        if (v < val[id]) continue;
        const a = adj[id];
        for (let k = 0; k < a.length; k += 5) {
          if (a[k + 2] !== fam) continue;
          const nv = v - fall(id, k, a, 1, sg), nb = a[k];
          if (cap[nb] === 0) continue; // cruzamento em nível: fica no chão e não repassa a subida para as outras ruas
          if (nv > val[nb] + 1e-4) { val[nb] = nv; top[nb] = top[id]; heapPush(heap, nv, nb); }
        }
      }
    };
    const seed = (id, v, H) => { if (v > up[id]) { up[id] = v; upH[id] = H; heapPush(heap, v, id); } };
    const hheap = [];
    const relaxH = () => {
      while (hheap.length) {
        const [v, id] = heapPop(hheap);
        if (v < hd[id]) continue;
        const a = adj[id];
        for (let k = 0; k < a.length; k += 5) {
          if (a[k + 2] !== fam) continue;
          const nv = v - fall(id, k, a, GLIM, 1), nb = a[k];
          if (nv > hd[nb] + 1e-4) { hd[nb] = nv; hdH[nb] = hdH[id]; heapPush(hheap, nv, nb); }
        }
      }
    };
    return { fam, heap, relax, seed, hheap, relaxH, mine: cons.filter((c) => c.b.fam === fam) };
  });
  const bEnd = new Map();
  for (const b of bridges) for (const e of [0, 1]) { const id = b.ids[e ? b.ids.length - 1 : 0]; (bEnd.get(id) || bEnd.set(id, []).get(id)).push({ b, e }); }
  const lays = [...new Set(cons.map((c) => effLayer(c.b)))].sort((a, b) => a - b);
  for (const ly of lays) {
    for (const { fam, relax, seed, hheap, relaxH, mine } of FAM) {
      // QUEM CEDE NA TRAVESSIA (viaduto plano x via rebaixada): o viaduto sobe se, vindo de pelo menos UMA das
      // cabeceiras, a rampa limite alcança a altura na travessia (viaduto comprido: as rampas estão na própria
      // estrutura; a esquina colada na outra cabeceira é que sobe em aterro). Se não alcança por NENHUM dos dois
      // lados (viaduto curto de rua transversal, com esquina em nível nas duas cabeceiras), a rua de cima já
      // está na cota da cidade e é a via de BAIXO que passa em trincheira: desce pela rampa da classe dela,
      // entre as âncoras dela. Só o que nenhuma das duas consegue ceder vai para o gabarito rígido (hd).
      for (const c of mine) {
        if (effLayer(c.b) !== ly || c.o.kind === 'bridge') continue;
        const ib = c.qb.x ? c.qb.id : nid.get(ck(c.qb)), io = c.qo.x ? c.qo.id : nid.get(ck(c.qo));
        if (ib === undefined || io === undefined) continue;
        const clr = c.o.st.rail ? 6.8 : c.o.st.rank >= 1 ? 5.5 : 4.5;
        const need = gN(io) + liftN(io) + clr + DECK_T - gN(ib) - rf[ib];
        if (need <= 0.3 || t1[ib] < 0 || t2[ib] < 0) continue;
        const gl = c.b.g * GLIM;
        if (capF(cap[t1[ib]]) + gl * d1[ib] >= need || capF(cap[t2[ib]]) + gl * d2[ib] >= need) continue;
        const dn = Math.min(need, capF(cap[io]));
        if (dn < 0.5) continue;
        const F = FAM[c.o.fam], H = dn + VC(c.o.g * (c.b.w / 2 + 2)) + S2(down[io], downH[io]), v = VT(H);
        if (v > down[io]) { down[io] = v; downH[io] = H; heapPush(F.heap, v, io); F.relax(down, downH, -1); }
      }
      for (const c of mine) {
        if (effLayer(c.b) !== ly) continue;
        const ib = c.qb.x ? c.qb.id : nid.get(ck(c.qb)), io = c.qo.x ? c.qo.id : nid.get(ck(c.qo));
        if (ib === undefined || io === undefined) continue;
        const clr = c.o.st.rail ? 6.8 : c.o.st.rank >= 1 ? 5.5 : 4.5;
        const need = gN(io) + liftN(io) + clr + DECK_T - gN(ib) - rf[ib];
        // a folga vale em toda a largura da pista de baixo: no eixo sobra o que a rampa perde até a borda
        if (need > 0.3) {
          // topo = folga + o que a curva convexa perde até a borda da pista de baixo (rampa limite)
          const H = need + VC(c.b.g * GLIM * (c.o.w / 2 + 2)), hv = VT(H);
          seed(ib, hv, H);
          if (hv > hd[ib]) { hd[ib] = hv; hdH[ib] = H; heapPush(hheap, hv, ib); }
        }
      }
      relax(up, upH);
      relaxH();
      for (let it = 0; it < 4; it++) {
        let ch = false;
        // a ESTRUTURA é a cadeia de pontes emendadas, não cada trecho do mapa: o ponto alto do trecho vizinho
        // conta (sem isso o tabuleiro descia na emenda entre duas travessias e subia de novo)
        for (const b of bridges) {
          if (b.fam !== fam) continue;
          b._h = b.ids.map((i) => Math.max(S2(up[i], upH[i]), S2(hd[i], hdH[i])));
          b._mx = Math.max(...b._h); b._o = [0, 0];
        }
        for (let r = 0; r < 4; r++) {
          for (const b of bridges) {
            if (b.fam !== fam) continue;
            b._n = [0, 1].map((e) => { let o = 0; for (const x of bEnd.get(b.ids[e ? b.ids.length - 1 : 0])) if (x.b !== b && x.b.fam === fam) o = Math.max(o, x.b._mx, x.b._o[1 - x.e]); return o; });
          }
          for (const b of bridges) if (b.fam === fam) b._o = b._n;
        }
        for (const b of bridges) {
          if (b.fam !== fam) continue;
          const ids = b.ids, n = ids.length, h = b._h, suf = new Float64Array(n);
          for (let i = n - 1, m = b._o[1]; i >= 0; i--) { m = Math.max(m, h[i]); suf[i] = m; }
          for (let i = 0, m = b._o[0]; i < n; i++) {
            m = Math.max(m, h[i]);
            const f = Math.min(m, suf[i]);
            if (f > h[i] + 0.05) {
              seed(ids[i], VT(f), f); ch = true;
              if (hd[ids[i]] > 0 || hd[ids[0]] > 0 || hd[ids[n - 1]] > 0 || cap[ids[i]] < 14) { hd[ids[i]] = VT(f); hdH[ids[i]] = f; heapPush(hheap, VT(f), ids[i]); } // o vão entre dois pontos de gabarito também não faz barriga
            }
          }
        }
        if (!ch) break;
        relax(up, upH);
        relaxH();
      }
    }
  }
  for (const { fam, heap, relax } of FAM) {
    // trincheira de acesso aos túneis: a via desce até a cota da boca (T4)
    for (let i = 0; i < TN.g.length; i++) {
      const id = TN.open[i];
      if (id < 0 || TN.fam[i] !== fam) continue;
      const dep = TN.g[i] - TN.zc[i], v = VT(dep);
      if (dep <= 0 || v <= down[id]) continue;
      down[id] = v; downH[id] = dep; heapPush(heap, v, id);
    }
    relax(down, downH, -1);
  }
  // PISTA DUPLA nas estruturas (a regra do bloco "PISTA DUPLA", agora no grafo): em cada seção as duas pistas têm
  // a mesma cota absoluta. O chão das duas já é o mesmo (terraplenagem); aqui entra o que sai do chão.
  //  - viaduto de pista dupla (dois tabuleiros lado a lado): a corda entre encontros e o gabarito são calculados
  //    por tabuleiro; o mais baixo sobe até o mais alto (subir nunca fere gabarito);
  //  - aterro de acesso: as duas pistas sobem juntas; trincheira: as duas descem juntas (a mais rasa aprofunda).
  //  - pista que fica no chão ao lado da outra que sobe ou mergulha sozinha (viaduto/mergulho de um sentido só,
  //    com a pista contrária em nível) NÃO é arrastada: ali o dado diz que são duas obras diferentes.
  // É um AJUSTE DE SEÇÃO (twA) somado à cota do nó, medido uma vez sobre o perfil já resolvido: o que falta à
  // pista mais baixa em cada seção. Fora das seções ele se dissipa pela rampa da classe ao longo da via, e a
  // âncora do cruzamento em nível continua valendo (ali o ajuste é zero). Não realimenta os potenciais: cota
  // exigida de volta no grafo fazia as duas pistas se empurrarem rampa acima.
  // twN = seções que ficaram com cota única fora do chão: a concordância (5c) mantém as duas juntas.
  const twN = [];
  {
    const P = [], z = (i) => gN(i) + liftN(i);
    for (const [a, b, A, one] of twins) { const i = nid.get(ck(a)), j = nid.get(ck(b)); if (one && i !== undefined && j !== undefined && i !== j) P.push(i, j, A.kind === 'bridge' ? 1 : 0); }
    const U = new Float64Array(N), D = new Float64Array(N), tU = new Uint8Array(N), tD = new Uint8Array(N), hu = [], hn = [];
    const roomU = (i) => (brN[i] ? Infinity : Math.max(0, capF(cap[i]) - fin(i))), roomD = (i) => Math.max(0, capF(cap[i]) - dep(i));
    // 1) nas seções: a pista mais baixa recebe a diferença; a outra fica como está. Os dois pontos da seção ficam
    //    FIXOS (t): o que se dissipa de outra seção não mexe neles — a igualdade vale exata e uma pista não
    //    empurra a outra.
    for (let k = 0; k < P.length; k += 3) {
      const d0 = z(P[k]) - z(P[k + 1]), d = Math.abs(d0), hi = d0 > 0 ? P[k] : P[k + 1], lo = d0 > 0 ? P[k + 1] : P[k];
      tU[lo] = tU[hi] = tD[lo] = tD[hi] = 1;
      if (P[k + 2] || (fin(lo) > 0.03 && fin(hi) > 0.03)) U[lo] = Math.max(U[lo], Math.min(d, roomU(lo)));
      else if (liftN(lo) < -0.03 && liftN(hi) < -0.03) D[hi] = Math.max(D[hi], Math.min(d, roomD(hi)));
    }
    // 2) entre duas seções seguidas da mesma pista o ajuste vai reto (os vértices do meio não são seção)
    for (const ln of lines) {
      if (!ln.ids || ln.fam !== 0) continue;
      const ids = ln.ids, r = ln.raw;
      for (const [val, t, room] of [[U, tU, roomU], [D, tD, roomD]]) {
        let k0 = -1, s0 = 0, s = 0;
        const S = [0];
        for (let k = 1; k < ids.length; k++) S.push((s += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1])));
        for (let k = 0; k < ids.length; k++) {
          if (!t[ids[k]]) continue;
          if (k0 >= 0 && S[k] - s0 < 40 / mRaw) for (let j = k0 + 1; j < k; j++) { const i = ids[j]; if (!t[i]) val[i] = Math.max(val[i], Math.min(room(i), val[ids[k0]] + (val[ids[k]] - val[ids[k0]]) * (S[j] - s0) / (S[k] - s0 || 1))); }
          k0 = k; s0 = S[k];
        }
      }
    }
    // 3) fora das seções o ajuste se dissipa pela rampa da classe, ao longo das vias
    const spread = (val, t, heap, room) => {
      for (let i = 0; i < N; i++) if (val[i] > 0) heapPush(heap, val[i], i);
      while (heap.length) {
        const [v, id] = heapPop(heap);
        if (v < val[id]) continue;
        const a = adj[id];
        for (let k = 0; k < a.length; k += 5) {
          const nb = a[k];
          if (a[k + 2] !== 0 || t[nb]) continue;
          const nv = Math.min(v - a[k + 3] * a[k + 1], room(nb));
          if (nv > val[nb] + 1e-4) { val[nb] = nv; heapPush(heap, nv, nb); }
        }
      }
    };
    spread(U, tU, hu, roomU); spread(D, tD, hn, roomD);
    for (let i = 0; i < N; i++) twA[i] = U[i] - D[i];
    for (let k = 0; k < P.length; k += 3) if (Math.abs(z(P[k]) - z(P[k + 1])) < 0.05 && (Math.abs(liftN(P[k])) > 0.03 || Math.abs(liftN(P[k + 1])) > 0.03)) twN.push(P[k], P[k + 1]);
  }

  mark('propagação das cotas');
  // ---- 5) perfil final de cada via: [x, y, altura sobre o relevo, s, relevo, vértice original]
  // variáveis da concordância (5c): uma por nó do grafo (compartilhada pelas vias que passam nele) e uma por
  // ponto de vão; Dlo/Dhi = quanto o ponto pode descer/subir sem ferir o gabarito (piso) nem a trincheira (teto)
  const Dlo = [], Dhi = [];
  let nVar = N;
  for (const ln of lines) {
    if (ln.kind === 'tunnel') continue;
    const br = ln.kind === 'bridge', g = ln.g, r = ln.raw, ids = ln.ids, P = [], V = [];
    let s = 0;
    for (let k = 0; k < r.length; k++) {
      if (k > 0) {
        const a = ids[k - 1], b = ids[k], len = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw;
        if (br || up[a] || up[b] || down[a] || down[b] || hd[a] || hd[b] || twA[a] || twA[b]) {
          const ns = Math.ceil(len / DENS);
          for (let i = 1; i < ns; i++) {
            const t = i / ns, x = r[k - 1][0] + (r[k][0] - r[k - 1][0]) * t, y = r[k - 1][1] + (r[k][1] - r[k - 1][1]) * t;
            let ua = Math.max(S2(up[a] - g * t * len, upH[a]), S2(up[b] - g * (1 - t) * len, upH[b]));
            ua = Math.min(ua, capF(Math.min(cap[a] + g * CAPG * t * len, cap[b] + g * CAPG * (1 - t) * len)));
            const hdT = Math.max(S2(hd[a] - g * GLIM * t * len, hdH[a]), S2(hd[b] - g * GLIM * (1 - t) * len, hdH[b]));
            ua = Math.max(ua, hdT); // gabarito
            // regra 5 também dentro do vão: entre dois nós altos da estrutura o tabuleiro não faz barriga
            // (vale para qualquer via: dois nós altos vizinhos alcançados por caminhos diferentes não fazem vale no meio)
            ua = Math.max(ua, Math.min(fin(a), fin(b)));
            const da = Math.min(Math.max(S2(down[a] - g * t * len, downH[a]), S2(down[b] - g * (1 - t) * len, downH[b]), Math.min(dep(a), dep(b))),
              capF(Math.min(cap[a] + g * CAPG * t * len, cap[b] + g * CAPG * (1 - t) * len)));
            const tw = twA[a] + (twA[b] - twA[a]) * t; // pista dupla: o ajuste de seção vai reto de um nó ao outro
            if (br) {
              // estrutura: cota absoluta reta entre os nós (não ondula com o relevo embaixo)
              const gq = G(x, y), za = gN(a) + rf[a], zb = gN(b) + rf[b];
              P.push([x, y, za + (zb - za) * t + ua - da + tw - gq, s + t * len, gq, 0]);
            } else P.push([x, y, ua - da + tw, s + t * len]);
            V.push(nVar); Dlo[nVar] = hdT - ua - (da > 0 ? 3 : 0); Dhi[nVar] = da > 0 ? 0 : Infinity; nVar++;
          }
        }
        s += len;
      }
      const id = ids[k];
      P.push([r[k][0], r[k][1], liftN(id), s, br ? gN(id) : 0, r[k].x ? 0 : 1]);
      { const dn = dep(id) > 0 || twA[id] < 0; V.push(id); Dlo[id] = S2(hd[id], hdH[id]) - fin(id) - (dn ? 3 : 0); Dhi[id] = dn ? 0 : Infinity; }
    }
    ln.pts = P; ln.vv = V;
  }
  // ---- 5c) CONCORDÂNCIA VERTICAL (regra de suavidade do greide): em nenhum ponto de uma via a rampa muda mais que
  // KV por metro (curva vertical mínima). Os perfis acima são composições de máximos e mínimos (subida x âncora
  // x gabarito) e onde uma regra passa a mandar no lugar da outra sobra uma quina; aqui cada quina vira parábola.
  // Crista: o ponto desce — mas nunca abaixo do gabarito; aí são os vizinhos que sobem. Fundo: o ponto sobe — mas
  // nunca dentro de trincheira (folga do viaduto de cima); aí os vizinhos descem. O nó é uma variável só para
  // todas as vias que passam nele, então a continuidade entre vias não muda.
  const vcurve = (ties) => {
    // a quebra é medida numa janela de WV metros para cada lado (as vias têm pontos a cada poucos decímetros nas
    // curvas: medir ponto a ponto não enxerga a quina e não converge)
    const KV = KVERT, WV = 4, T = []; // [a, i, b, cota a - cota i, cota b - cota i, la, lb]
    const base = (ln, k) => ln.pts[k][2] + (ln.kind === 'bridge' ? ln.pts[k][4] : 0);
    const ends = new Map(), next = new Map(); // next: ponta de via -> ponta da via que continua (a mais alinhada)
    const L = lines.filter((ln) => ln.kind !== 'tunnel' && ln.vv && ln.pts.length > 1);
    for (const ln of L) {
      const P = ln.pts, n = P.length;
      for (const [k, kn] of [[0, 1], [n - 1, n - 2]]) {
        const d = Math.hypot(P[kn][0] - P[k][0], P[kn][1] - P[k][1]) || 1;
        (ends.get(ln.vv[k]) || ends.set(ln.vv[k], []).get(ln.vv[k])).push({ ln, k, dx: (P[kn][0] - P[k][0]) / d, dy: (P[kn][1] - P[k][1]) / d });
      }
    }
    for (const a of ends.values()) {
      let best = null, bd = a.length === 2 ? 2 : -0.7;
      for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
        if (a[i].ln.fam !== a[j].ln.fam || a[i].ln === a[j].ln) continue;
        const d = a[i].dx * a[j].dx + a[i].dy * a[j].dy;
        if (d < bd) { bd = d; best = [a[i], a[j]]; }
      }
      if (best) { best[0].ln[best[0].k ? 'nxB' : 'nxA'] = best[1]; best[1].ln[best[1].k ? 'nxB' : 'nxA'] = best[0]; }
    }
    // anda WV metros a partir do ponto k no sentido sg, passando para a via que continua: [variável, desnível, distância, |altura| máx]
    const walk = (ln, k, sg) => {
      let dz = 0, d = 0, hm = 0, hops = 0;
      for (;;) {
        const P = ln.pts, j = k + sg;
        if (j < 0 || j >= P.length) {
          const nx = sg < 0 ? ln.nxA : ln.nxB;
          if (!nx || hops++ > 3) return d >= 1 ? [ln.vv[k], dz, d, hm] : null;
          ln = nx.ln; k = nx.k; sg = k ? -1 : 1;
          continue;
        }
        dz += base(ln, j) - base(ln, k); d += Math.abs(P[j][3] - P[k][3]); hm = Math.max(hm, Math.abs(P[j][2])); k = j;
        if (d >= WV) return [ln.vv[k], dz, d, hm];
      }
    };
    for (const ln of L) {
      const P = ln.pts;
      for (let k = 0; k < P.length; k++) {
        const A = walk(ln, k, -1), B = A && walk(ln, k, 1);
        if (!B || A[0] === B[0] || A[0] === ln.vv[k] || B[0] === ln.vv[k] || Math.max(A[3], B[3], Math.abs(P[k][2])) < 0.03) continue;
        T.push([A[0], ln.vv[k], B[0], A[1], B[1], A[2], B[2], (ln.g || 0.08) * GLIM - KV * WV / 2]);
        // nó do grafo no meio da via (pode estar preso por outra regra): os vizinhos imediatos se alinham a ele,
        // senão a curva das janelas passa ao lado do nó e ele vira um dente de centímetros
        if (ln.vv[k] < N && k > 0 && k < P.length - 1 && ln.vv[k - 1] !== ln.vv[k + 1]) {
          const la = P[k][3] - P[k - 1][3], lb = P[k + 1][3] - P[k][3];
          if (la > 0.05 && lb > 0.05 && la < WV && lb < WV) T.push([ln.vv[k - 1], ln.vv[k], ln.vv[k + 1], base(ln, k - 1) - base(ln, k), base(ln, k + 1) - base(ln, k), la, lb, (ln.g || 0.08) * GLIM]);
        }
      }
    }
    for (const ln of L) { delete ln.nxA; delete ln.nxB; }
    // o chão é a referência: ponto de via que está no terreno não sobe para arredondar a quina do vizinho (viraria
    // um aterro no meio da rua); a curva se faz no trecho que sai do chão
    for (const ln of L) if (ln.kind !== 'bridge') for (let k = 0; k < ln.pts.length; k++) if (Math.abs(ln.pts[k][2]) < 0.03) Dhi[ln.vv[k]] = Math.min(Dhi[ln.vv[k]] ?? Infinity, 0);
    // DM: a concordância só arredonda quinas (ajuste pequeno); um degrau de verdade no perfil não é problema dela
    const DM = 1.5, D = new Float64Array(nVar), cl = (i, v) => Math.min(Dhi[i] ?? Infinity, DM, Math.max(Dlo[i] ?? 0, -DM, v));
    // rampa máxima da classe (a mesma regra C4) também vale aqui: arredondar uma quina nunca deixa o trecho ao
    // lado mais íngreme que o limite (nem mais íngreme do que já era, onde o perfil já nasce no limite)
    let worst = 0;
    const lo = (x) => Math.max(Dlo[x] ?? 0, -DM), hi = (x) => Math.min(Dhi[x] ?? Infinity, DM);
    const grade = (x, y, d0, l, gl) => { // cota x - cota y
      const lim = Math.max(gl * l, Math.abs(d0)), e = d0 + D[x] - D[y], r = e > lim ? e - lim : e < -lim ? e + lim : 0;
      if (r === 0) return;
      const fx = r > 0 ? D[x] > lo(x) + 1e-6 : D[x] < hi(x) - 1e-6, fy = r > 0 ? D[y] < hi(y) - 1e-6 : D[y] > lo(y) + 1e-6;
      if (!fx && !fy) return;
      if (Math.abs(r) > worst) worst = Math.abs(r);
      const st = r / ((fx ? 1 : 0) + (fy ? 1 : 0));
      if (fx) D[x] = cl(x, D[x] - st);
      if (fy) D[y] = cl(y, D[y] + st);
    };
    // AMARRA DE BIFURCAÇÃO: enquanto o ramo ainda está em cima da via principal as duas têm a mesma cota (é o
    // mesmo asfalto). É uma igualdade entre o ponto do ramo e a principal ao lado dele; os dois lados cedem, e a
    // curva de saída do ramo começa onde ele se solta. [var ramo, var principal a, var principal b, t, diferença, folga]
    const TI = [];
    if (ties) for (const [bl, i, tl, k, t, w] of ties) {
      if (!bl.vv || !tl.vv) continue;
      const ab = (ln, j) => ln.pts[j][2] + ln.pts[j][4];
      TI.push([bl.vv[i], tl.vv[k - 1], tl.vv[k], t, ab(bl, i) - (ab(tl, k - 1) * (1 - t) + ab(tl, k) * t), (1 - w) * 3]);
    }
    for (let k = 0; k < twN.length; k += 2) TI.push([twN[k], twN[k + 1], twN[k + 1], 0, 0, 0]); // pista dupla: a seção arredonda junto
    const tie = (q, only) => {
      const v = q[0], a = q[1], b = q[2], t = q[3], e = q[4] + D[v] - (1 - t) * D[a] - t * D[b], r = e > q[5] ? e - q[5] : e < -q[5] ? e + q[5] : 0;
      if (r === 0 || v === a || v === b) return;
      const fr = (x, c) => (c === 0 ? false : r * c > 0 ? D[x] > lo(x) + 1e-6 : D[x] < hi(x) - 1e-6);
      const cv = fr(v, 1) ? 1 : 0, ca = !only && fr(a, -(1 - t)) ? -(1 - t) : 0, cb = !only && a !== b && fr(b, -t) ? -t : 0, nrm = cv * cv + ca * ca + cb * cb;
      if (nrm === 0) return;
      if (Math.abs(r) > worst) worst = Math.abs(r);
      const st = r / nrm;
      if (cv) D[v] = cl(v, D[v] - st);
      if (ca) D[a] = cl(a, D[a] - st * ca);
      if (cb) D[b] = cl(b, D[b] - st * cb);
    };
    for (let it = 0; it < 300; it++) {
      worst = 0;
      for (const q of TI) tie(q);
      for (let u = 0; u < T.length; u++) {
        const t = T[it & 1 ? T.length - 1 - u : u], a = t[0], i = t[1], b = t[2], la = t[5], lb = t[6];
        grade(a, i, t[3], la, t[7]); grade(b, i, t[4], lb, t[7]);
        const dev = (la * (D[i] - t[4] - D[b]) + lb * (D[i] - t[3] - D[a])) / (la + lb), lim = KV * la * lb / 2;
        const r = dev > lim ? dev - lim : dev < -lim ? dev + lim : 0;
        if (r === 0) continue;
        if (Math.abs(r) > worst) worst = Math.abs(r);
        // projeção sobre a restrição, repartida entre os três pontos que ainda podem andar nesse sentido (quem
        // está preso ou no limite não entra): a curva se espalha para os dois lados em vez de um ponto só ceder
        const wa = -lb / (la + lb), wb = -la / (la + lb), sg = r > 0 ? 1 : -1;
        const fr = (x, w) => (sg * w > 0 ? D[x] > Math.max(Dlo[x] ?? 0, -DM) + 1e-6 : D[x] < Math.min(Dhi[x] ?? Infinity, DM) - 1e-6);
        const fa = fr(a, wa) ? wa : 0, fi = fr(i, 1) ? 1 : 0, fb = fr(b, wb) ? wb : 0, nrm = fa * fa + fi * fi + fb * fb;
        if (nrm === 0) continue;
        const st = r / nrm;
        if (fa) D[a] = cl(a, D[a] - st * fa);
        if (fi) D[i] = cl(i, D[i] - st);
        if (fb) D[b] = cl(b, D[b] - st * fb);
      }
      if (worst < 0.01) break;
    }
    for (const q of TI) tie(q, true); // a amarra fecha por último, só no ramo (a principal já está concordada): sem degrau no asfalto comum
    for (const ln of lines) if (ln.vv) for (let k = 0; k < ln.pts.length; k++) ln.pts[k][2] += D[ln.vv[k]];
    for (let i = 0; i < nVar; i++) if (D[i]) { Dlo[i] = (Dlo[i] ?? 0) - D[i]; Dhi[i] = (Dhi[i] ?? Infinity) - D[i]; }
  };
  vcurve();
  mark('perfil e concordância vertical');
  // ---- 6) seção cabe na faixa disponível: via em aterro (com muro) ao lado de outra via sem ligação entre as
  // duas não pode invadir a pista vizinha. O dado não traz largura: as duas seções encolhem até caberem lado a
  // lado (acostamento primeiro, depois uma faixa).
  {
    const CELL = 16 / mRaw, grid = new Map(), road = lines.filter((l) => l.pts && !l.st.rail && l.kind !== 'tunnel' && l.st.rank >= 1);
    road.forEach((ln, li) => {
      const P = ln.pts;
      for (let k = 1; k < P.length; k++) {
        const a = P[k - 1], b = P[k];
        const i0 = Math.floor(Math.min(a[0], b[0]) / CELL), i1 = Math.floor(Math.max(a[0], b[0]) / CELL), j0 = Math.floor(Math.min(a[1], b[1]) / CELL), j1 = Math.floor(Math.max(a[1], b[1]) / CELL);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const c = i * 8209 + j; let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(li, k); }
      }
    });
    const fit = new Map(), sets = new Map();
    const R = (l) => { let a = fit.get(l); if (!a) fit.set(l, (a = new Float32Array(l.pts.length).fill(1))); return a; };
    const idset = (l) => { let s = sets.get(l); if (!s) sets.set(l, (s = new Set(l.ids))); return s; };
    const linked = (a, b) => { const sb = idset(b); for (const id of a.ids) if (sb.has(id)) return true; return false; };
    const pairs = new Map();
    for (const A of road) {
      if (A.kind) continue;
      for (let qi = 0; qi < A.pts.length; qi++) {
        const q = A.pts[qi];
        if (q[2] < 0.6) continue;
        const gi = Math.floor(q[0] / CELL), gj = Math.floor(q[1] / CELL);
        for (let i = gi - 1; i <= gi + 1; i++) for (let j = gj - 1; j <= gj + 1; j++) {
          const l = grid.get(i * 8209 + j);
          if (!l) continue;
          for (let n = 0; n < l.length; n += 2) {
            const B = road[l[n]];
            if (B === A || B.kind) continue;
            const a = B.pts[l[n + 1] - 1], b = B.pts[l[n + 1]], dx = b[0] - a[0], dy = b[1] - a[1];
            const t = Math.min(1, Math.max(0, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
            const d = Math.hypot(q[0] - a[0] - dx * t, q[1] - a[1] - dy * t) * mRaw, sum = (A.w + B.w) / 2;
            if (d >= sum || d < 3 || Math.abs(q[2] - (a[2] + (b[2] - a[2]) * t)) < 0.6) continue;
            const pk = A.seq < B.seq ? A.seq + ':' + B.seq : B.seq + ':' + A.seq;
            let ok = pairs.get(pk);
            if (ok === undefined) pairs.set(pk, (ok = true));
            if (!ok) continue;
            // quanto falta para os dois pavimentos caberem lado a lado (0,2 m para o muro entre eles), dividido entre
            // as duas vias na proporção da folga de cada uma: nenhuma faixa fica abaixo de 2,5 m (mínimo absoluto
            // de faixa urbana) nem a pista abaixo de 70 %. O que não couber fica como conflito real.
            const fl = (L) => Math.min(1, Math.max(0.7, 2.5 / (L.lw || L.w))), fA = fl(A), fB = fl(B);
            const cap = (A.w / 2) * (1 - fA) + (B.w / 2) * (1 - fB), need = sum - (d - 0.2);
            if (need <= 0 || cap <= 1e-6) continue;
            const u = Math.min(1, need / cap), sa = 1 - u * (1 - fA), sb = 1 - u * (1 - fB), ra = R(A), rb = R(B), kb = l[n + 1];
            if (sa < ra[qi]) ra[qi] = sa;
            if (sb < rb[kb - 1]) rb[kb - 1] = sb;
            if (sb < rb[kb]) rb[kb] = sb;
          }
        }
      }
    }
    // CONTINUIDADE: a largura nunca muda de repente. O estreitamento abre e fecha em transição (1 m de largura
    // a cada 20 m de via) e atravessa a emenda com o trecho seguinte da mesma via (acesso -> viaduto).
    if (fit.size) {
      const ends = new Map();
      for (const ln of lines) {
        if (!ln.pts || ln.st.rail || ln.kind === 'tunnel') continue;
        // a mesma via (mesma classe) que continua do outro lado do nó, com ou sem outras vias chegando nele
        for (const e of [0, ln.pts.length - 1]) { const k = ck(ln.pts[e]) + ':' + ln.key + (ln.p.ramp ? 'r' : ''); let a = ends.get(k); if (!a) ends.set(k, (a = [])); a.push(ln, e); }
      }
      const joins = [...ends.values()].filter((a) => a.length >= 4);
      const sweep = () => {
        for (const [ln, sc] of fit) {
          const P = ln.pts, tr = 0.05 / ln.w;
          for (let k = 1; k < P.length; k++) sc[k] = Math.min(sc[k], sc[k - 1] + tr * (P[k][3] - P[k - 1][3]));
          for (let k = P.length - 2; k >= 0; k--) sc[k] = Math.min(sc[k], sc[k + 1] + tr * (P[k + 1][3] - P[k][3]));
        }
      };
      for (let it = 0; it < 12; it++) {
        sweep();
        let ch = false;
        for (const a of joins) {
          let mn = 1, mx = 0;
          for (let i = 0; i < a.length; i += 2) { const f = fit.get(a[i]), v = f ? f[a[i + 1]] : 1; mn = Math.min(mn, v); mx = Math.max(mx, v); }
          if (mx - mn < 1e-3) continue;
          for (let i = 0; i < a.length; i += 2) R(a[i])[a[i + 1]] = mn;
          ch = true;
        }
        if (!ch) break;
      }
      sweep();
      for (const [ln, sc] of fit) for (let k = 0; k < sc.length; k++) if (sc[k] < 0.999) ln.pts[k][6] = sc[k];
    }
  }
  mark('seção na faixa');
  curbside(tiles, lines, ext, mRaw, ck);
  // cruzamentos ao longo de cada via (a sinalização para antes deles); só ficam as vias que tocam o tile central
  mark('meio-fio (curbside)');
  const M = 96, out = [];
  const jl = new Map(); // vias (não trilho) em cada nó de cruzamento
  for (const ln of lines) {
    if (ln.st.rail || ln.kind === 'tunnel') continue;
    for (const q of ln.raw) {
      const k = ck(q);
      if ((deg.get(k) || 0) < 3) continue;
      let l = jl.get(k); if (!l) jl.set(k, (l = []));
      if (l[l.length - 1] !== ln) l.push(ln);
    }
  }
  for (const ln of lines) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of ln.raw) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    if (x1 < -M || x0 > ext + M || y1 < -M || y0 > ext + M) continue;
    for (const q of ln.pts) if (!ln.kind || q[4] === undefined) q[4] = G(q[0], q[1]); // relevo em todo ponto: altura absoluta
    // cruzamentos em nível: [s, recuo, linha de retenção]. O recuo é a meia-largura da via CRUZADA + raio de
    // esquina: é ali que a pista deste braço acaba e começa a área do cruzamento (sinalização para antes).
    // Retenção só no braço de classe menor que encontra via maior (preferencial); empate é ambíguo: nada.
    ln.jS = [];
    for (const q of ln.pts) {
      if (!q[5] || (deg.get(ck(q)) || 0) < 3) continue;
      let oh = 0, mr = -9, link = !!ln.p.ramp;
      for (const o of jl.get(ck(q)) || []) {
        if (o === ln) continue;
        oh = Math.max(oh, o.w / 2); mr = Math.max(mr, o.st.rank);
        if (o.p.ramp) link = true;
      }
      ln.jS.push([q[3], Math.min(oh || ln.w / 2, 12) + 3, !link && !ln.st.rail && !ln.kind && ln.st.rank >= 1 && ln.st.rank < mr && Math.abs(q[2]) < 0.3]);
    }
    delete ln.raw; delete ln.ids;
    out.push(ln);
  }
  out.sort((a, b) => a.st.rank - b.st.rank || a.seq - b.seq);
  const gores = [];
  // bifurcação/junção tangente (saída ou entrada de alça): enquanto as duas pistas ainda se sobrepõem, o ramo
  // fica na altura da via principal (mesmo asfalto, sem degrau nem mureta no meio); depois segue o próprio perfil
  {
    const E = new Map(), dist = 10 / mRaw;
    // nó do grafo: todas as vias que passam nele andam juntas
    const vp = new Map();
    for (const ln of lines) if (ln.vv && ln.pts) for (let k = 0; k < ln.pts.length; k++) if (ln.vv[k] < N) { let a = vp.get(ln.vv[k]); if (!a) vp.set(ln.vv[k], (a = [])); a.push(ln.pts[k]); }
    const shiftVar = (v, dz) => {
      dz = Math.min(Dhi[v] ?? Infinity, Math.max(Dlo[v] ?? 0, dz));
      if (!dz) return;
      for (const q of vp.get(v) || []) q[2] += dz;
      Dlo[v] = (Dlo[v] ?? 0) - dz; Dhi[v] = (Dhi[v] ?? Infinity) - dz;
    };
    const armDir = (P, i, sg) => {
      const A = P[i];
      let j = i;
      while (j + sg >= 0 && j + sg < P.length) { j += sg; if (Math.hypot(P[j][0] - A[0], P[j][1] - A[1]) >= dist) break; }
      const dx = P[j][0] - A[0], dy = P[j][1] - A[1], l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    };
    for (const ln of out) {
      if (!ln.pts || ln.pts.length < 2 || ln.st.rail || ln.kind === 'tunnel') continue;
      const P = ln.pts, n = P.length;
      for (const [i, sg] of [[0, 1], [n - 1, -1]]) { const k = ck(P[i]); let a = E.get(k); if (!a) E.set(k, (a = [])); a.push({ ln, i, sg, end: true, d: armDir(P, i, sg) }); }
    }
    for (const ln of out) {
      if (!ln.pts || ln.st.rail || ln.kind === 'tunnel') continue;
      const P = ln.pts;
      for (let i = 1; i < P.length - 1; i++) {
        if (!P[i][5]) continue;
        const a = E.get(ck(P[i]));
        if (a) for (const sg of [1, -1]) a.push({ ln, i, sg, end: false, d: armDir(P, i, sg) });
      }
    }
    const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    const nearOn = (P, x, y) => {
      let bd = Infinity, bh = 0, bk = 1, bt = 0;
      for (let k = 1; k < P.length; k++) {
        const A = P[k - 1], B = P[k], dx = B[0] - A[0], dy = B[1] - A[1];
        const t = Math.min(1, Math.max(0, ((x - A[0]) * dx + (y - A[1]) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(x - A[0] - dx * t, y - A[1] - dy * t);
        if (d < bd) { bd = d; bh = A[4] + A[2] + (B[4] + B[2] - A[4] - A[2]) * t; bk = k; bt = t; }
      }
      return [bd, bh, bk, bt];
    };
    for (const A of E.values()) {
      if (A.length !== 3) continue;
      let pi = -1, pj = -1, best = 0.6;
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const t = ang(A[i].d, A[j].d); if (t < best) { best = t; pi = i; pj = j; } }
      if (pi < 0) continue;
      const third = A[3 - pi - pj];
      if (ang(third.d, A[pi].d) < 2.4) continue; // não é uma via que se divide em duas
      let br = A[pi], th = A[pj];
      if (!br.end || (th.end && (th.ln.w < br.ln.w || (th.ln.w === br.ln.w && th.ln.key !== third.ln.key)))) [br, th] = [th, br];
      if (!br.end || br.ln === th.ln) continue;
      const P = br.ln.pts, T = th.ln.pts, lim = (br.ln.w + th.ln.w) / 2;
      const s0 = P[br.i][3];
      // o ajuste acaba antes do próximo nó do ramo (outro cruzamento ou a outra ponta): ali a cota é a do nó,
      // igual para todas as vias que chegam nele
      let sEnd = 200, iEnd = -1;
      for (let i = br.i + br.sg; i >= 0 && i < P.length; i += br.sg) {
        if (i === 0 || i === P.length - 1 || (P[i][5] && (deg.get(ck(P[i])) || 0) >= 3)) { sEnd = Math.min(sEnd, Math.abs(P[i][3] - s0)); iEnd = i; break; }
      }
      // o próximo nó do ramo ainda está em cima da via principal: o nó inteiro (com todas as vias que chegam nele)
      // fica na cota da principal — é ele que cede, não o asfalto comum que ganha um degrau
      let endTied = false;
      if (iEnd >= 0 && sEnd < 200 && br.ln.vv && th.ln.vv && br.ln.vv[iEnd] < N) {
        const q = P[iEnd], [d, h] = nearOn(T, q[0], q[1]), dh = h - q[4] - q[2];
        if (d * mRaw < lim && Math.abs(dh) < 1.5) { endTied = true; shiftVar(br.ln.vv[iEnd], dh); }
      }
      // NARIZ: enquanto os dois asfaltos se sobrepõem o ramo tem a cota da principal (asfalto comum). No nariz
      // (as bordas se separam) o ramo ganha perfil próprio: sai com a mesma cota E a mesma rampa da principal
      // e volta ao seu greide numa curva vertical (Hermite), com comprimento pela rampa e pela curvatura máximas
      let last = -1;
      const run = [], sFade = endTied ? Infinity : sEnd - Math.min(12, sEnd / 2);
      let rel = -1, sR = 0, dR = 0, m0 = 0, Lr = 0;
      for (let i = br.i + br.sg; i >= 0 && i < P.length; i += br.sg) {
        const q = P[i], ds = Math.abs(q[3] - s0);
        if (endTied ? ds > sEnd + 1e-6 : ds >= sEnd) break;
        if (rel < 0) {
          const [d, h, tk, tt] = nearOn(T, q[0], q[1]);
          if (d * mRaw > lim - Math.max(0.5, br.ln.w * 0.25) || ds > sFade) { // sobra só uma lasca de sobreposição: já são pistas separadas
            if (!run.length) break;
            rel = run.length - 1; sR = run[rel][1]; dR = run[rel][2];
            let j = rel; while (j > 0 && sR - run[j][1] < 4) j--;
            const sj = sR - run[j][1] >= 4 ? run[j][1] : 0, oj = sR - run[j][1] >= 4 ? run[j][2] : 0;
            m0 = sR - sj > 0.5 ? (dR - oj) / (sR - sj) : 0;
            const gm = br.ln.g * GLIM * 2; m0 = Math.max(-gm, Math.min(gm, m0));
            Lr = Math.min(sEnd - sR, Math.max(12, 1.5 * Math.abs(dR) / br.ln.g, 4 * Math.abs(m0) / 0.008));
            if (Lr < 1) break;
          } else { run.push([i, ds, h - q[4] - q[2], tk, tt]); continue; }
        }
        const u = (ds - sR) / Lr;
        if (u >= 1) break;
        last = i;
        if (i !== iEnd) q[2] += dR * (2 * u * u * u - 3 * u * u + 1) + m0 * Lr * (u * u * u - 2 * u * u + u);
      }
      for (const [i, , off, tk, tt] of run) {
        if (i !== iEnd) P[i][2] += off;
        gores.push([br.ln, i, th.ln, tk, tt, 1]);
      }
      if (last < 0 && run.length) last = run[run.length - 1][0];
      // a rampa máxima do ramo continua valendo: do ponto livre de volta até o nó, o greide não passa do limite
      const gmax = br.ln.g * GLIM;
      for (let i = last; last >= 0 && i !== br.i; i -= br.sg) {
        const q = P[i], nx = P[i + br.sg];
        if (!nx || i === iEnd) continue;
        const zn = nx[4] + nx[2], dz = gmax * Math.abs(nx[3] - q[3]);
        q[2] = Math.min(zn + dz, Math.max(zn - dz, q[4] + q[2])) - q[4];
      }
    }
  }
  // o ramo que se solta da via principal também concorda (sem bico onde deixa de acompanhar a principal)
  vcurve(gores);
  for (const ln of lines) delete ln.vv;
  // EMENDA: duas pontas que são a MESMA via seguindo em frente usam a mesma direção de corte (média das duas),
  // senão cada uma é cortada no esquadro da própria via e sobra um vão em cunha na borda (e as muretas não se
  // encontram). Vale no nó de 2 braços (qualquer dobra até 120°, inclusive chão × ponte: é na cabeceira que a
  // cunha mais aparece) e no nó com mais braços para o par que segue em frente (dobra < 35°): a pista principal
  // que passa por uma saída de alça também é um pavimento só.
  {
    const outv = (ln, first) => {
      const P = ln.pts, n = P.length, q = first ? P[0] : P[n - 1], s0 = q[3];
      let i = first ? 1 : n - 2;
      while (i > 0 && i < n - 1 && Math.abs(P[i][3] - s0) < 6) i += first ? 1 : -1;
      const o = P[i], dx = q[0] - o[0], dy = q[1] - o[1], l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    };
    const ends = new Map();
    for (const ln of lines) {
      if (!ln.pts || ln.pts.length < 2 || ln.st.rail) continue;
      for (const first of [true, false]) {
        const P = ln.pts, q = first ? P[0] : P[P.length - 1], k = ck(q);
        let a = ends.get(k); if (!a) ends.set(k, (a = []));
        a.push({ ln, first, o: outv(ln, first), k });
      }
    }
    const pairs = [];
    for (const a of ends.values()) {
      if (a.length < 2) continue;
      if (deg.get(a[0].k) === 2) { if (a.length === 2) pairs.push(a); continue; }
      // par mais alinhado primeiro; cada ponta entra em um par só
      const c = [];
      for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) { const dt = -(a[i].o[0] * a[j].o[0] + a[i].o[1] * a[j].o[1]); if (dt > 0.82 && a[i].ln.kind === a[j].ln.kind && a[i].ln.key === a[j].ln.key && !a[i].ln.p.ramp === !a[j].ln.p.ramp) c.push([dt, a[i], a[j]]); }
      c.sort((p, q) => q[0] - p[0]);
      const used = new Set();
      for (const [, p, q] of c) { if (used.has(p) || used.has(q)) continue; used.add(p); used.add(q); pairs.push([p, q]); }
    }
    for (const a of pairs) {
      const [A, B] = a;
      // sentido de percurso no nó: chega por A (o de A) e sai por B (-o de B); média das duas
      let tx = A.o[0] - B.o[0], ty = A.o[1] - B.o[1]; const l = Math.hypot(tx, ty);
      if (l < 1) continue; // dobra de mais de 120°: não é emenda
      tx /= l; ty /= l;
      // guardado como direção de percurso saindo da ponta para dentro da via
      for (const E of a) { const t = [-tx, -ty], sgn = E === A ? 1 : -1; E.ln[E.first ? 'jt0' : 'jt1'] = [t[0] * sgn * (E.first ? 1 : -1), t[1] * sgn * (E.first ? 1 : -1)]; }
    }
  }
  mark('cruzamentos, bifurcações e emendas');
  // ======================================================================== CONTINUIDADE (regra rígida)
  // Última etapa, vale para o modelo inteiro e não depende de como as etapas anteriores chegaram ao resultado:
  //  C1. toda ponta de via continua em outra via no MESMO ponto, ou acaba no chão. Ponta elevada sem
  //      continuação é proibida: se há outra ponta/vértice a menos de 3 m, as duas são o mesmo nó (solda);
  //      se não há nada, a via desce até o chão pela rampa da classe.
  //  C2. vias que dividem um ponto têm a mesma cota ali (a mais alta vence; a outra sobe pela rampa).
  //  C3. dentro de uma via a cota não salta entre pontos vizinhos.
  //  C4. a declividade do greide não passa do limite da classe (GLIM x rampa de projeto): via larga, rampa suave.
  // Cada violação é corrigida aqui E registrada em model.breaks (aviso no console com a coordenada): é defeito
  // de uma regra anterior, que precisa ser consertada na origem. Nunca passa em silêncio.
  const breaks = [];
  {
    // vale para tudo que o modelo entrega (as vias da área deste tile + margem)
    const all = out.filter((l) => l.pts.length > 1);
    const nk = (ln, q) => ln.fam + ck(q) * 2;
    const CG = 6 / mRaw, cg = (x, y) => Math.floor(x / CG) * 16411 + Math.floor(y / CG);
    // corrige a cota num ponto e dilui a correção ao longo da via (rampa da classe, concordância em S)
    const shift = (ln, k, dz) => {
      const P = ln.pts, s0 = P[k][3], run = Math.max(8, 1.5 * Math.abs(dz) / (ln.g || 0.06));
      for (const q of P) { const t = 1 - Math.abs(q[3] - s0) / run; if (t > 0) q[2] += dz * smooth(t); }
    };
    for (let pass = 0; pass < 8; pass++) {
      let ch = false;
      const at = new Map(), grid = new Map();
      for (const ln of all) {
        const P = ln.pts, n = P.length;
        for (let k = 0; k < n; k++) {
          const q = P[k], end = k === 0 || k === n - 1;
          if (!q[5] && !end) continue;
          const c = nk(ln, q); let a = at.get(c); if (!a) at.set(c, (a = [])); a.push(ln, k);
          const g = cg(q[0], q[1]); let l = grid.get(g); if (!l) grid.set(g, (l = [])); l.push(ln, k);
        }
      }
      // C1: ponta elevada sem continuação
      for (const ln of all) {
        if (ln.kind === 'tunnel') continue;
        const P = ln.pts;
        for (const k of [0, P.length - 1]) {
          const q = P[k];
          if (Math.abs(q[2]) < 0.3) continue;
          if (at.get(nk(ln, q)).some((o, i) => i % 2 === 0 && o !== ln)) continue;
          if (q[0] < -M || q[0] > ext + M || q[1] < -M || q[1] > ext + M) continue; // fora da área: a continuação não está neste modelo
          let best = null, bd = 3 / mRaw;
          for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
            const l = grid.get(cg(q[0] + i * CG, q[1] + j * CG));
            if (!l) continue;
            for (let m = 0; m < l.length; m += 2) {
              const o = l[m], ok = l[m + 1];
              if (o === ln || o.fam !== ln.fam || o.kind === 'tunnel') continue;
              const oe = ok === 0 || ok === o.pts.length - 1;
              if (!oe && (o.kind !== ln.kind || o.layer !== ln.layer)) continue;
              const d = Math.hypot(o.pts[ok][0] - q[0], o.pts[ok][1] - q[1]);
              if (d < bd) { bd = d; best = o.pts[ok]; }
            }
          }
          ch = true;
          if (best) { breaks.push({ t: 'ponta desligada', x: q[0], y: q[1], d: bd * mRaw, z: q[2] }); q[0] = best[0]; q[1] = best[1]; }
          else {
            // sem continuação nos dados: a via chega ao chão ali, descendo no limite de rampa da classe
            breaks.push({ t: 'via acaba no ar', x: q[0], y: q[1], d: 0, z: q[2] });
            const gl = (ln.g || 0.08) * GLIM, s0 = q[3];
            for (const o of P) { const lim = gl * Math.abs(o[3] - s0); if (o[2] > lim) o[2] = lim; else if (o[2] < -lim) o[2] = -lim; }
          }
        }
      }
      if (ch) continue; // refaz os grupos com as pontas soldadas
      // C2: mesmo ponto = mesma cota
      for (const a of at.values()) {
        if (a.length < 4) continue;
        let hi = -Infinity, lo = Infinity;
        for (let i = 0; i < a.length; i += 2) { if (a[i].kind === 'tunnel') continue; const z = a[i].pts[a[i + 1]][2]; hi = Math.max(hi, z); lo = Math.min(lo, z); } // o túnel não entra: ele parte da cota da via (T1)
        if (hi - lo < 0.05) continue;
        const q = a[0].pts[a[1]];
        if (pass === 0) breaks.push({ t: 'degrau no nó', x: q[0], y: q[1], d: hi - lo, z: hi });
        for (let i = 0; i < a.length; i += 2) { if (a[i].kind === 'tunnel') continue; const dz = hi - a[i].pts[a[i + 1]][2]; if (dz > 1e-3) shift(a[i], a[i + 1], dz); }
        ch = true;
      }
      // C4: declividade dentro do limite da classe: o ponto baixo sobe. Na ponte vale a cota absoluta do
      // tabuleiro; no chão a regra do espalhamento (liftFall), então a rua sem elevação acompanha o morro.
      for (const ln of all) {
        if (ln.kind === 'tunnel') continue;
        const P = ln.pts, gl = (ln.g || 0.08) * GLIM, B = ln.kind === 'bridge' ? 1 : 0;
        let worst = 0, wk = 0;
        const fix = (k, j) => {
          // no chão a mesma regra do espalhamento (liftFall: cota absoluta, com piso); na ponte, absoluta pura
          const gd = gl * Math.abs(P[k][3] - P[j][3]), dG = P[k][4] - P[j][4];
          const lim = P[j][2] - (B ? gd + dG : liftFall(gd, dG));
          if (P[k][2] < lim - 0.03) { if (lim - P[k][2] > worst) { worst = lim - P[k][2]; wk = k; } P[k][2] = lim; }
        };
        for (let k = 1; k < P.length; k++) fix(k, k - 1);
        for (let k = P.length - 2; k >= 0; k--) fix(k, k + 1);
        if (worst > 0) { ch = true; if (worst > 0.1 && pass === 0) breaks.push({ t: 'rampa acima do limite', x: P[wk][0], y: P[wk][1], d: worst, z: P[wk][2] }); }
      }
      if (!ch) break;
    }
    // C6: PLATAFORMA ÚNICA (regra de projeto de entroncamento: a via que chega entra na seção da principal, e as
    //     duas só ganham greide próprio depois do nariz, onde os pavimentos se separam).
    //     Onde o pavimento de uma via se SOBREPÕE ao de outra de maior prioridade, no mesmo nível (diferença
    //     menor que 1,5 m: não é travessia em desnível), e uma das duas está em aterro, rampa de acesso ou
    //     tabuleiro, as duas são uma plataforma só: a secundária fica na cota da principal ali — senão sobra um
    //     degrau/muro de meio metro atravessado na pista (alça que entra colada num acesso de viaduto, duas pistas
    //     de um mesmo aterro, ramos de um viaduto). A correção se dilui na própria via, pela rampa da classe, e
    //     zera nos nós (lá a cota já é comum). Entre duas vias no chão quem faz isso é a terraplenagem (2ª escala).
    //     Ordem: da via mais importante para a menos; cada uma só olha as que já estão na cota final.
    {
      const pri = (l) => (l.p.ramp ? 0 : 100) + l.st.rank * 10 + Math.min(9, l.w / 4);
      const ord = all.filter((l) => l.kind !== 'tunnel').sort((a, b) => pri(b) - pri(a) || a.pts[0][0] - b.pts[0][0] || a.pts[0][1] - b.pts[0][1]);
      const HG = 24 / mRaw, hg = new Map();
      // cota da principal no ponto (x, y) de uma via que ali está na cota z com elevação lf; NaN = não há
      const hostAt = (ln, x, y, z, lf) => {
        let best = NaN, bd = Infinity;
        const l = hg.get(Math.floor(x / HG) * 16411 + Math.floor(y / HG));
        if (l) for (let i = 0; i < l.length; i += 2) {
          const o = l[i], a = o.pts[l[i + 1]], b = o.pts[l[i + 1] + 1];
          if (o.fam !== ln.fam) continue;
          const dx = b[0] - a[0], dy = b[1] - a[1], tr = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1), t = Math.min(1, Math.max(0, tr));
          // além da PONTA da outra via não há pavimento dela (senão o começo da via seguinte ficava achatado na
          // cota da ponta); nas dobras internas vale o ponto mais próximo
          if ((tr < 0 && l[i + 1] === 0) || (tr > 1 && l[i + 1] === o.pts.length - 2)) continue;
          const d = Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t) * mRaw;
          if (d >= (o.w + ln.w) / 2 || d >= bd) continue; // os dois pavimentos ainda se sobrepõem
          const zo = a[2] + a[4] + (b[2] + b[4] - a[2] - a[4]) * t;
          if (Math.abs(zo - z) >= 1.5 || (Math.abs(lf) < 0.3 && Math.abs(a[2] + (b[2] - a[2]) * t) < 0.3)) continue;
          bd = d; best = zo;
        }
        return best;
      };
      for (const ln of ord) {
        // estações a cada ~2 m nos trechos que passam por dentro de uma principal (a cota de cada estação nova é
        // a que a pista já tinha ali: no chão acompanha o relevo, elevada segue reta entre os pontos)
        let P = ln.pts;
        if (hg.size) {
          const Q = [P[0]];
          for (let k = 1; k < P.length; k++) {
            const a = P[k - 1], b = P[k], len = b[3] - a[3], ns = Math.ceil(len / 2);
            if (ns > 1) {
              const add = []; let hit = false;
              for (let i = 1; i < ns; i++) {
                const t = i / ns, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, lf = a[2] + (b[2] - a[2]) * t, g = G(x, y);
                const q = [x, y, lf + smooth((Math.abs(lf) - 0.3) / 1.2) * (a[4] + (b[4] - a[4]) * t - g), a[3] + len * t, g, 0];
                if (a[6] !== undefined || b[6] !== undefined) q[6] = (a[6] ?? 1) + ((b[6] ?? 1) - (a[6] ?? 1)) * t;
                if (a[7] !== undefined || b[7] !== undefined) q[7] = (a[7] ?? 1) + ((b[7] ?? 1) - (a[7] ?? 1)) * t;
                if (!hit && hostAt(ln, x, y, q[2] + g, q[2]) === hostAt(ln, x, y, q[2] + g, q[2])) hit = true;
                add.push(q);
              }
              if (hit) for (const q of add) Q.push(q);
            }
            Q.push(b);
          }
          if (Q.length > P.length) P = ln.pts = Q;
        }
        const m = P.length, c = new Float64Array(m), on = new Uint8Array(m);
        let any = false;
        if (hg.size) for (let k = 0; k < m; k++) {
          const q = P[k], z = hostAt(ln, q[0], q[1], q[2] + q[4], q[2]);
          if (z === z) { on[k] = 1; c[k] = z - q[2] - q[4]; if (Math.abs(c[k]) > 0.02) any = true; }
        }
        if (any) {
          // fora da principal a correção se dilui (rampa da classe, concordância em S) e zera no próximo nó
          const g = ln.g || 0.06, node = (k) => k === 0 || k === m - 1 || (P[k][5] && (deg.get(ck(P[k])) || 0) >= 3);
          for (const dir of [1, -1]) {
            let src = -1, run = 0;
            for (let k = dir > 0 ? 0 : m - 1; k >= 0 && k < m; k += dir) {
              if (on[k]) {
                src = k; run = Math.max(12, 6 * Math.abs(c[k]) / g);
                for (let j = k + dir; j >= 0 && j < m && !on[j]; j += dir) if (node(j)) { run = Math.min(run, Math.abs(P[j][3] - P[k][3])); break; }
                continue;
              }
              if (src < 0) continue;
              const t = 1 - Math.abs(P[k][3] - P[src][3]) / (run || 1);
              if (t <= 0) { src = -1; continue; }
              const v = c[src] * smooth(t);
              if (on[k] !== 2 || Math.abs(v) > Math.abs(c[k])) { c[k] = v; on[k] = 2; }
              if (node(k)) src = -1;
            }
            for (let k = 0; k < m; k++) if (on[k] === 2 && dir > 0) on[k] = 3;
          }
          // o nó é de todas as vias que chegam nele: ali a cota não muda. E a correção nunca varia mais depressa
          // que um quarto da rampa da classe (senão a via salta em relação às outras do nó ou ganha uma rampa impossível
          // onde as duas pistas sobem em ritmos diferentes): fica o envelope de menor módulo que respeita isso
          const r = 0.25 * g, e = new Float64Array(m);
          for (const sg of [1, -1]) {
            // dentro da sobreposição a cota é a da principal (que já é suave): ali a taxa só limita a partida do nó
            const rt = (k) => (on[k] === 1 && on[k + 1] === 1 ? 4 : 1) * r * (P[k + 1][3] - P[k][3]);
            for (let k = 0; k < m; k++) { e[k] = node(k) ? 0 : Math.max(0, sg * c[k]); if (k) e[k] = Math.min(e[k], e[k - 1] + rt(k - 1)); }
            for (let k = m - 2; k >= 0; k--) e[k] = Math.min(e[k], e[k + 1] + rt(k));
            for (let k = 0; k < m; k++) P[k][2] += sg * e[k];
          }
        }
        for (let k = 0; k < m - 1; k++) {
          const a = P[k], b = P[k + 1], h = (ln.w / 2 + 8) / mRaw;
          for (let i = Math.floor((Math.min(a[0], b[0]) - h) / HG); i <= Math.floor((Math.max(a[0], b[0]) + h) / HG); i++)
            for (let j = Math.floor((Math.min(a[1], b[1]) - h) / HG); j <= Math.floor((Math.max(a[1], b[1]) + h) / HG); j++) {
              const cc = i * 16411 + j; let l = hg.get(cc); if (!l) hg.set(cc, (l = [])); l.push(ln, k);
            }
        }
      }
    }
    tunnelFinal(); // as vias de superfície estão na cota final: o túnel sai delas
    // C3: salto dentro da via (só registra: não há correção segura sem saber a causa). Mede a COTA ABSOLUTA
    //     (plataforma + elevação): no túnel e na trincheira a plataforma acompanha o relevo e a elevação
    //     compensa, então a elevação sozinha "salta" onde a pista é perfeitamente lisa.
    for (const ln of all) {
      const P = ln.pts;
      for (let k = 1; k < P.length; k++) {
        const ds = P[k][3] - P[k - 1][3], dz = Math.abs(P[k][2] + P[k][4] - P[k - 1][2] - P[k - 1][4]);
        if (dz > 0.4 && dz > ds * 0.5) { breaks.push({ t: 'salto na via', x: P[k][0], y: P[k][1], d: dz, z: P[k][2] }); break; }
      }
    }
    // C5: PASSAGEM LIVRE. Onde o eixo de uma via cruza o de outra sem nó em comum, ou as duas estão no mesmo
    //     nível (cruzamento) ou a de cima deixa o gabarito inteiro para a de baixo. Meio-termo é uma pista
    //     atravessando a outra: o carro de baixo bate na laje/aterro. Só registra (sinal de viaduto errado): a
    //     correção é da regra do gabarito (hd), na origem.
    {
      const SG = 40 / mRaw, sg = new Map(), segs = [];
      const ok5 = (l) => l.st.rail || l.st.rank >= 1;
      all.forEach((ln, li) => {
        if (!ok5(ln)) return;
        const P = ln.pts;
        for (let k = 0; k < P.length - 1; k++) {
          const a = P[k], b = P[k + 1], id = segs.length; segs.push(ln, k, li);
          for (let x = Math.floor(Math.min(a[0], b[0]) / SG); x <= Math.floor(Math.max(a[0], b[0]) / SG); x++)
            for (let y = Math.floor(Math.min(a[1], b[1]) / SG); y <= Math.floor(Math.max(a[1], b[1]) / SG); y++) {
              const c = x * 16411 + y; let l = sg.get(c); if (!l) sg.set(c, (l = [])); l.push(id);
            }
        }
      });
      const worst = new Map();
      for (const l of sg.values()) {
        for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) {
          const A = segs[l[i]], ka = segs[l[i] + 1], la = segs[l[i] + 2], B = segs[l[j]], kb = segs[l[j] + 1], lb = segs[l[j] + 2];
          if (A === B || (A.st.rail && B.st.rail)) continue;
          const a = A.pts[ka], b = A.pts[ka + 1], c = B.pts[kb], d = B.pts[kb + 1];
          const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = rx * sy - ry * sx;
          if (Math.abs(den) < 1e-9) continue;
          const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
          if (t < 0 || t > 1 || u < 0 || u > 1) continue;
          const x = a[0] + rx * t, y = a[1] + ry * t;
          if (x < 0 || x >= ext || y < 0 || y >= ext) continue; // cada cruzamento é avisado por um tile só
          const za = a[2] + a[4] + (b[2] + b[4] - a[2] - a[4]) * t, zb = c[2] + c[4] + (d[2] + d[4] - c[2] - c[4]) * u;
          const hiL = za > zb ? A : B, loL = za > zb ? B : A, dz = Math.abs(za - zb);
          const clr = (loL.st.rail ? 6.8 : 4.5) + (hiL.kind === 'bridge' ? DECK_T : 0); // mínimo físico (o de projeto é maior)
          if (dz < 0.6 || dz > clr - 0.3) continue;
          const key = Math.min(la, lb) * 65536 + Math.max(la, lb), w = worst.get(key);
          if (!w || dz < w.d) worst.set(key, { t: hiL.kind === 'bridge' ? 'viaduto corta a pista de baixo' : loL.kind === 'tunnel' ? 'pista corta o túnel/trincheira' : 'pista corta outra', x, y, d: dz, z: Math.max(za, zb) - Math.min(a[4], c[4]) });
        }
      }
      for (const w of worst.values()) breaks.push(w);
    }
  }
  mark('continuidade');
  const jn = new Map();
  // pontas das vias por nó: o braço de um cruzamento não acaba onde o TRECHO do dado acaba. Se a ponta emenda em
  // outra via e mais nada (nó de 2), é a mesma rua seguindo em frente, e o braço continua por ela.
  const jEnds = new Map();
  for (const ln of out) {
    if (ln.kind || ln.st.rail || !ln.pts || ln.pts.length < 2) continue;
    for (const i of [0, ln.pts.length - 1]) { const key = ck(ln.pts[i]); let l = jEnds.get(key); if (!l) jEnds.set(key, l = []); l.push([ln, i]); }
  }
  const jNext = (ln, i) => { // a via que continua a ponta `i` de `ln`: [via, ponta, sentido] ou null
    const q = ln.pts[i], key = ck(q);
    if ((deg.get(key) || 0) !== 2 || Math.abs(q[2]) > 0.3) return null;
    const l = jEnds.get(key); if (!l || l.length !== 2) return null;
    const o = l[0][0] === ln && l[0][1] === i ? l[1] : l[0];
    return o[0] === ln ? null : [o[0], o[1], o[1] === 0 ? 1 : -1];
  };
  for (const ln of out) {
    if (ln.kind || ln.st.rail) continue;
    const P = ln.pts;
    for (let k = 0; k < P.length; k++) {
      const q = P[k];
      if (!q[5] || (deg.get(ck(q)) || 0) < 3 || Math.abs(q[2]) > 0.3) continue;
      let j = jn.get(ck(q)); if (!j) jn.set(ck(q), j = { q: [q[0], q[1]], arms: [] });
      // braço: direção pela corda de ~8 m (o vértice seguinte pode estar a 1 m e apontar torto) e L = quanto de
      // via existe para aquele lado (limita o raio do canto pelo comprimento real, não pelo trecho do desenho)
      for (const dir of [-1, 1]) {
        if (!P[k + dir]) continue;
        let e = k + dir;
        while (P[e + dir] && Math.abs(P[e][3] - q[3]) < 8) e += dir;
        // perfil da seção ao longo do braço (distância ao nó em m, fator): o leito muda de largura perto do nó (a faixa
        // de estacionamento entra/sai em transição, C1/C2), e o canto usa a largura no ponto em que o arco encosta
        // `pl`: o EIXO do braço (x, y, distância ao nó): a via pode curvar logo depois do nó, e o canto encosta na borda
        // real no ponto de tangência, não numa reta tirada do nó
        const ws = [[0, q[6] || 1]], pl = [[q[0], q[1], 0]];
        let far = false;
        for (let f = k + dir; P[f]; f += dir) { const df = Math.abs(P[f][3] - q[3]); ws.push([df, P[f][6] || 1]); pl.push([P[f][0], P[f][1], df]); if (df > 45) { far = true; break; } }
        // …e segue pela continuação da rua (nó de 2): comprimento, eixo e seção do braço não param na ponta do trecho
        let L = Math.abs(P[dir < 0 ? 0 : P.length - 1][3] - q[3]);
        for (let c = jNext(ln, dir < 0 ? 0 : P.length - 1), hop = 0; c && L < 120 && hop < 8; hop++) {
          const [nl, ni, nd] = c, Q = nl.pts, s0 = Q[ni][3], base = L;
          for (let f = ni + nd; Q[f] && !far; f += nd) { const df = base + Math.abs(Q[f][3] - s0); ws.push([df, (Q[f][6] || 1) * nl.w / ln.w]); pl.push([Q[f][0], Q[f][1], df]); if (df > 45) far = true; }
          const ne = nd < 0 ? 0 : Q.length - 1;
          L = base + Math.abs(Q[ne][3] - s0);
          c = jNext(nl, ne);
        }
        j.arms.push({ pl, d: [P[e][0] - q[0], P[e][1] - q[1]], L, w: ln.w * (q[6] || 1), ws, rank: ln.st.rank, col: paveCol(ln),
          f: (ln.p.oneway === 1 || ln.p.oneway === -1 ? ln.p.oneway : 0) * dir }); // fluxo no braço: 1 sai do nó, -1 chega, 0 mão dupla
      }
    }
  }
  const junctions = [...jn.values()].filter((j) => j.arms.length >= 3);
  // ALÇA OBRIGATÓRIA (a mesma regra do trânsito: life/net.js, rampBans): onde uma alça sai da via antes do
  // cruzamento e entrega na transversal depois dele, ninguém vira direto na esquina — a conversão é pela alça.
  // A esquina entre esses dois braços deixa então de ser canto de conversão (`sharp`: fica viva, sem o arco).
  {
    const D = 400, arcs = new Map(), at = (k) => { let l = arcs.get(k); if (!l) arcs.set(k, l = []); return l; };
    for (const ln of out) {
      if (ln.kind || ln.st.rail) continue;
      const P = ln.pts, L = P.length - 1, ow = ln.p.oneway === 1 || ln.p.oneway === -1 ? ln.p.oneway : 0, idx = [];
      for (let k = 0; k <= L; k++) if (k === 0 || k === L || (P[k][5] && (deg.get(ck(P[k])) || 0) >= 3)) idx.push(k);
      const chord = (k, dir) => { let e = k + dir; while (P[e + dir] && Math.abs(P[e][3] - P[k][3]) < 8) e += dir; const x = P[e][0] - P[k][0], y = P[e][1] - P[k][1], l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
      for (let i = 0; i + 1 < idx.length; i++) {
        const a = idx[i], b = idx[i + 1], len = Math.abs(P[b][3] - P[a][3]), ka = ck(P[a]), kb = ck(P[b]);
        if (ka === kb) continue;
        const fw = { k: ka, to: kb, d: chord(a, 1), len, ramp: !!ln.p.ramp, dep: ow !== -1, arr: ow !== 1, rev: null };
        const bw = { k: kb, to: ka, d: chord(b, -1), len, ramp: !!ln.p.ramp, dep: ow !== 1, arr: ow !== -1, rev: fw };
        fw.rev = bw; at(ka).push(fw); at(kb).push(bw);
      }
    }
    const straight = (from, ok) => { // arco que continua em frente, no mesmo nó, o arco `from`
      let best = null, bc = 0.7;
      for (const o of arcs.get(from.k)) if (o !== from && !o.ramp && ok(o)) { const c = -(from.d[0] * o.d[0] + from.d[1] * o.d[1]); if (c > bc) { bc = c; best = o; } }
      return best;
    };
    for (const [S, list] of arcs) {
      const outs = list.filter((o) => o.ramp && o.dep); if (!outs.length) continue;
      const ins = list.filter((o) => !o.ramp && o.arr); if (!ins.length) continue;
      const ends = [], seen = new Set(), st = outs.map((o) => [o, 0]);
      while (st.length) {
        const [o, d] = st.pop(); if (seen.has(o) || seen.has(o.rev) || d + o.len > 800) continue;
        seen.add(o);
        for (const x of arcs.get(o.to)) { if (x === o.rev || !x.dep) continue; if (x.ramp) st.push([x, d + o.len]); else ends.push(x); }
      }
      if (!ends.length) continue;
      for (const a of ins) {
        const X = new Map(); // nó adiante na via de origem → arco por onde se chega a ele
        for (let cur = a, d = 0; ;) {
          const o = straight(cur, (x) => x.dep); if (!o || (d += o.len) > D) break;
          cur = o.rev; if (X.has(cur.k) || cur.k === S) break;
          X.set(cur.k, cur);
        }
        if (!X.size) continue;
        for (const e0 of ends) {
          for (let o = e0, d = 0; ;) {
            const u = straight(o, (x) => x.arr); if (!u || (d += u.len) > D) break;
            o = u.rev; if (o.k === e0.k) break;
            const me = X.get(o.k);
            if (me) { const j = jn.get(o.k); if (j && me !== o && -(me.d[0] * o.d[0] + me.d[1] * o.d[1]) <= 0.7) (j.sharp || (j.sharp = [])).push([me.d[0], me.d[1], o.d[0], o.d[1]]); break; }
          }
        }
      }
    }
  }
  mark('junções e alças');
  return { ext, lines: out, junctions, grade, breaks, G, prof };
}

// ---- funções que o modelo DEVOLVE (grade, G) nascem aqui, FORA de buildModel. No V8 as closures de um escopo
// dividem um contexto só, com toda variável que QUALQUER closure daquele escopo captura; criada dentro de
// buildModel, a grade guardada no cache de modelos prendia as estruturas da montagem (medido no centro de SP:
// lines + junctions = 22 MB, o modelo inteiro retinha 304 MB por worker). Cada fábrica recebe só o que usa.

// cota de projeto num ponto: reta ajustada (mínimos quadrados, peso gaussiano SIG) às amostras [x, y, h, peso]
// de `kg` (grade de células RK). Ajuste linear local: sem viés em rampa nem na ponta da via.
function fitFn(kg, SIG, RK, mRaw) {
  return (x, y) => {
    const ci = Math.floor(x / RK), cj = Math.floor(y / RK);
    let s0 = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, sh = 0, sxh = 0, syh = 0;
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const l = kg.get(i * 4096 + j);
      if (!l) continue;
      for (const s of l) {
        const dx = (s[0] - x) * mRaw, dy = (s[1] - y) * mRaw, r2 = dx * dx + dy * dy;
        if (r2 > 6.25 * SIG * SIG) continue;
        // peso gaussiano que chega a ZERO no raio de corte (2,5 sigma): o greide é função contínua da posição.
        // Com o corte seco (peso ainda 4 % ali) uma amostra que entra na janela faz a cota pular entre dois
        // vértices vizinhos.
        const w = s[3] * Math.max(0, Math.exp(-r2 / (2 * SIG * SIG)) - 0.0439), h = s[2];
        s0 += w; sx += w * dx; sy += w * dy; sxx += w * dx * dx; sxy += w * dx * dy; syy += w * dy * dy;
        sh += w * h; sxh += w * dx * h; syh += w * dy * h;
      }
    }
    if (s0 < 1e-9) return NaN;
    const lam = 0.02 * s0 * SIG * SIG, A = sxx + lam, B = syy + lam;
    const det = s0 * (A * B - sxy * sxy) - sx * (sx * B - sxy * sy) + sy * (sx * sxy - A * sy);
    if (!(Math.abs(det) > 1e-9)) return sh / s0;
    return (sh * (A * B - sxy * sxy) - sx * (sxh * B - sxy * syh) + sy * (sxh * sxy - A * syh)) / det;
  };
}
// f amostrada numa grade de passo LS (memorizada) e interpolada bilinearmente
function gridLerp(f, LS) {
  const kc = new Map();
  const kn = (i, j) => { const k = (i + 2048) * 8192 + j + 2048; let v = kc.get(k); if (v === undefined) kc.set(k, (v = f(i * LS, j * LS))); return v; };
  return (x, y) => {
    const u = x / LS, v = y / LS, i = Math.floor(u), j = Math.floor(v), fx = u - i, fy = v - j;
    const a = kn(i, j), b = kn(i + 1, j), c = kn(i, j + 1), d = kn(i + 1, j + 1);
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  };
}
// 1ª escala: h natural -> cota K da plataforma da via larga, pelo peso da faixa (pad = folga em metros além da borda)
function grade1Fn(sg, K, hwMax, TAPER, CS, mRaw) {
  return (x, y, h, pad = 3) => {
    const R = (hwMax + pad + TAPER) / mRaw;
    const i0 = Math.floor((x - R) / CS), i1 = Math.floor((x + R) / CS), j0 = Math.floor((y - R) / CS), j1 = Math.floor((y + R) / CS);
    let best = 0;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const l = sg.get(i * 4096 + j);
      if (!l) continue;
      for (const s of l) {
        const dx = s[2] - s[0], dy = s[3] - s[1], len = Math.hypot(dx, dy), px = x - s[0], py = y - s[1];
        const al = (px * dx + py * dy) / len, lat = Math.abs(px * dy - py * dx) / len;
        const over = al < 0 ? -al * (s[5] ? 6 : 1) : al > len ? (al - len) * (s[6] ? 6 : 1) : 0;
        const w = 1 - smooth((Math.hypot(lat, over) * mRaw - s[4] - pad) / TAPER);
        if (w > best) best = w;
      }
    }
    if (best <= 0) return h;
    const k = K(x, y);
    return k === k ? h + (k - h) * best : h;
  };
}
// 2ª escala: sobre a 1ª (g1), a plataforma de cada via no nível do chão (média dos trechos pelo inverso da 4ª potência)
function grade2Fn(g1, sg, hwMax, TAPER, CS, mRaw) {
  return (x, y, h, pad = 3) => {
    if (g1) h = g1(x, y, h, pad);
    const R = (hwMax + pad + TAPER) / mRaw;
    const i0 = Math.floor((x - R) / CS), i1 = Math.floor((x + R) / CS), j0 = Math.floor((y - R) / CS), j1 = Math.floor((y + R) / CS);
    let best = 0, sw = 0, sz = 0;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const l = sg.get(i * 4096 + j);
      if (!l) continue;
      for (const s of l) {
        const dx = s[2] - s[0], dy = s[3] - s[1], len = Math.hypot(dx, dy), px = x - s[0], py = y - s[1];
        const al = (px * dx + py * dy) / len, lat = Math.abs(px * dy - py * dx) / len;
        const over = al < 0 ? -al * (s[5] ? 6 : 1) : al > len ? (al - len) * (s[6] ? 6 : 1) : 0;
        const d = Math.hypot(lat, over) * mRaw, w = 1 - smooth((d - s[4] - pad) / TAPER);
        if (w <= 0) continue;
        const t = al <= 0 ? 0 : al >= len ? 1 : al / len, e = d * d + 1, wi = w / (e * e);
        sw += wi; sz += wi * (s[7] + (s[8] - s[7]) * t);
        if (w > best) best = w;
      }
    }
    return best > 0 ? h + (sz / sw - h) * best : h;
  };
}
const onGround = (grade, base) => (x, y) => grade(x, y, base(x, y));

// raio das curvas (m) por tipo de via
const RADIUS = { motorway: 80, trunk: 60, primary: 35, secondary: 25, tertiary: 15, minor: 10, busway: 10, service: 6, track: 6, pedestrian: 5, rail: 200 };
// troca cada vértice interno (que não seja fixo) por um arco tangente aos dois trechos; raio R em unidades
function smoothLine(r, fixed, R) {
  if (r.length < 3) return r;
  const out = [r[0]];
  for (let k = 1; k < r.length - 1; k++) {
    const A = r[k - 1], B = r[k], Cq = r[k + 1];
    if (fixed(B)) { out.push(B); continue; }
    let d1x = B[0] - A[0], d1y = B[1] - A[1], d2x = Cq[0] - B[0], d2y = Cq[1] - B[1];
    const l1 = Math.hypot(d1x, d1y), l2 = Math.hypot(d2x, d2y);
    if (l1 < 1e-6 || l2 < 1e-6) { out.push(B); continue; }
    d1x /= l1; d1y /= l1; d2x /= l2; d2y /= l2;
    const cr = d1x * d2y - d1y * d2x, phi = Math.acos(Math.max(-1, Math.min(1, d1x * d2x + d1y * d2y)));
    if (phi < 0.03 || phi > 2.6) { out.push(B); continue; } // quase reto, ou retorno brusco (dado estranho)
    const tn = Math.tan(phi / 2);
    // metade do trecho para cada vértice (os dois lados de um trecho podem ter arco); inteiro se o vizinho é ponta/fixo
    const m1 = k - 1 === 0 || fixed(A) ? 0.9 : 0.45, m2 = k + 1 === r.length - 1 || fixed(Cq) ? 0.9 : 0.45;
    const t = Math.min(R * tn, m1 * l1, m2 * l2), rr = t / tn, sg = cr > 0 ? 1 : -1;
    const Sx = B[0] - d1x * t, Sy = B[1] - d1y * t;
    const Ox = Sx - sg * d1y * rr, Oy = Sy + sg * d1x * rr;
    const vx = Sx - Ox, vy = Sy - Oy, steps = Math.max(2, Math.ceil(phi / 0.17));
    for (let i = 0; i <= steps; i++) {
      const a = (sg * phi * i) / steps, c = Math.cos(a), s = Math.sin(a);
      out.push([Ox + vx * c - vy * s, Oy + vx * s + vy * c]);
    }
  }
  out.push(r[r.length - 1]);
  return out;
}

// corte de cantos (Chaikin) mantendo pontas e vértices fixos: arredonda curvas já digitalizadas em trechos curtos
// reamostra a cada ~R/5 e passa 3 médias móveis (meia janela ~0,6 R); pontas e cruzamentos ficam presos e a
// suavização cresce aos poucos a partir deles
function filterLine(r, fixed, R) {
  if (r.length < 3) return r;
  const step = Math.max(R / 5, 1.5), P = [[r[0][0], r[0][1]]], pin = [true];
  for (let k = 1; k < r.length; k++) {
    const a = r[k - 1], b = r[k], l = Math.hypot(b[0] - a[0], b[1] - a[1]), ns = Math.max(1, Math.ceil(l / step));
    for (let i = 1; i <= ns; i++) { P.push([a[0] + ((b[0] - a[0]) * i) / ns, a[1] + ((b[1] - a[1]) * i) / ns]); pin.push(i === ns && (k === r.length - 1 || fixed(b))); }
  }
  const n = P.length, dp = new Float32Array(n).fill(1e9);
  for (let i = 0, d = 1e9; i < n; i++) { d = pin[i] ? 0 : d + step; dp[i] = d; }
  for (let i = n - 1, d = 1e9; i >= 0; i--) { d = pin[i] ? 0 : d + step; dp[i] = Math.min(dp[i], d); }
  const hw = Math.max(1, Math.round((0.6 * R) / step));
  let cur = P;
  for (let pass = 0; pass < 3; pass++) {
    const nx = cur.map((q) => q.slice());
    for (let i = 1; i < n - 1; i++) {
      if (pin[i]) continue;
      let sx = 0, sy = 0, c = 0;
      for (let j = Math.max(0, i - hw); j <= Math.min(n - 1, i + hw); j++) { sx += cur[j][0]; sy += cur[j][1]; c++; }
      const w = smooth(dp[i] / R);
      nx[i][0] = cur[i][0] + (sx / c - cur[i][0]) * w; nx[i][1] = cur[i][1] + (sy / c - cur[i][1]) * w;
    }
    cur = nx;
  }
  return cur;
}
function chaikin(r, fixed) {
  if (r.length < 3) return r;
  const out = [r[0]], last = r.length - 1;
  for (let i = 0; i < last; i++) {
    const a = r[i], b = r[i + 1];
    const keepA = i === 0 || fixed(a), keepB = i + 1 === last || fixed(b);
    if (!keepA) out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
    if (!keepB) out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    else out.push(b);
  }
  return out;
}

// ---- 7) O QUE FICA ENTRE A PISTA E O LOTE: CALÇADA E PONTO DE ÔNIBUS
// C1. A calçada tem prioridade sobre a faixa de estacionamento. Calçada mínima: 1,90 m (faixa livre de 1,20 m,
//     NBR 9050, mais 0,70 m de faixa de serviço, Decreto SP 59.671/2020). Onde o prédio deixa menos que isso entre
//     a borda do leito (com a faixa de estacionamento) e a fachada, não cabe carro parado ali: o leito fica com a
//     MESMA largura (a rua não estreita nem faz sanfona), mas é proibido estacionar naquele trecho, sinalizado pela
//     LPP (Linha de indicação de Proibição de estacionamento/Parada, MBST vol. IV): amarela, junto ao meio-fio,
//     tracejada 1 m / 1 m (proibido estacionar; parar para embarque/desembarque pode). O dado de largura é
//     simétrico, então a proibição vale dos DOIS lados naquele trecho.
// C2. A proibição começa e acaba PARK_TAPER m além do trecho estreito; entre dois trechos estreitos que não
//     deixam ao menos duas vagas inteiras, ela segue direto (não há vaga solta entre duas proibições).
// C3. Ponto de ônibus (poi bus_stop do mapa): é a MVE (Manual Brasileiro de Sinalização, vol. IV, 7.2), amarela,
//     junto ao meio-fio, com as linhas de fechamento a 2,70 m dele (veículo comercial), do lado da via onde está o
//     ponto. O ônibus para com a porta da frente no ponto: a área vai BUS_L m para trás (sentido do trânsito
//     daquele lado) e 3 m para a frente. Ali não se estaciona.
// Resultado nos pontos das vias: q[7] = 1 onde se pode estacionar (ausente = 1), < 1 no trecho proibido (C1/C2);
// a seção (q[6]) não muda; ln.bus = [[s0, s1, lado], ...] em metros da via.
export const SIDEWALK_MIN = 1.9, PARK_TAPER = 10, BUS_L = 15, MVE_W = 2.7;
function curbside(tiles, lines, ext, mRaw, ck) {
  const M = 150 / mRaw, inBox = (x, y) => x > -M && y > -M && x < ext + M && y < ext + M;
  const withPk = lines.filter((l) => l.pts && l.pk > 0 && !l.kind);
  // C1: arestas dos prédios numa grade (unidades do tile central), só no tile central e em volta dele
  if (withPk.length) {
    const CELL = 16 / mRaw, grid = new Map(), ED = [];
    for (const { dx, dy, layers } of tiles) {
      const B = layers.building;
      if (!B) continue;
      const sc = ext / B.extent, ox = dx * ext, oy = dy * ext;
      for (const ft of B.features) {
        if (ft.type !== 3) continue;
        for (const r of ft.geom) for (let i = 1; i < r.length; i++) {
          const ax = r[i - 1][0] * sc + ox, ay = r[i - 1][1] * sc + oy, bx = r[i][0] * sc + ox, by = r[i][1] * sc + oy;
          if (!inBox(ax, ay) && !inBox(bx, by)) continue;
          const e = ED.length; ED.push(ax, ay, bx, by);
          const i0 = Math.floor(Math.min(ax, bx) / CELL), i1 = Math.floor(Math.max(ax, bx) / CELL), j0 = Math.floor(Math.min(ay, by) / CELL), j1 = Math.floor(Math.max(ay, by) / CELL);
          for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) { const c = ii * 8209 + j; let l = grid.get(c); if (!l) grid.set(c, (l = [])); l.push(e); }
        }
      }
    }
    const seen = new Uint32Array(ED.length / 4 + 1); let stamp = 0;
    // distância (unidades) do ponto à primeira fachada no raio (nx, ny), até L; Infinity se nenhuma
    const hit = (px, py, nx, ny, L) => {
      let best = Infinity; stamp++;
      for (let d = 0; d <= L + CELL / 2; d += CELL / 2) {
        const l = grid.get(Math.floor((px + nx * d) / CELL) * 8209 + Math.floor((py + ny * d) / CELL));
        if (!l) continue;
        for (const e of l) {
          if (seen[e / 4] === stamp) continue;
          seen[e / 4] = stamp;
          const ax = ED[e], ay = ED[e + 1], ex = ED[e + 2] - ax, ey = ED[e + 3] - ay, den = nx * ey - ny * ex;
          if (Math.abs(den) < 1e-9) continue;
          const t = ((ax - px) * ey - (ay - py) * ex) / den, u = ((ax - px) * ny - (ay - py) * nx) / den;
          if (t >= 0 && t <= L && u >= 0 && u <= 1 && t < best) best = t;
        }
      }
      return best;
    };
    const GAP = 2 * PARK_L + 2 * PARK_TAPER;
    const zones = new Map(); // via -> trechos [s0, s1] (m) sem faixa
    for (const ln of withPk) {
      const P = ln.pts, need = ln.w / 2 + SIDEWALK_MIN, L = need / mRaw, iv = [];
      for (let k = 1; k < P.length; k++) {
        const a = P[k - 1], b = P[k], len = b[3] - a[3];
        if (len < 1e-3) continue;
        const ux = (b[0] - a[0]) / (len / mRaw), uy = (b[1] - a[1]) / (len / mRaw), ns = Math.max(1, Math.ceil(len / 2));
        for (let i = 0; i <= ns; i++) {
          const t = i / ns, px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
          if (!inBox(px, py)) continue;
          if (hit(px, py, -uy, ux, L) * mRaw < need || hit(px, py, uy, -ux, L) * mRaw < need) {
            const s = a[3] + len * t, q = iv[iv.length - 1];
            // os pontos da via ficam a até DENS m: o trecho cobre os vizinhos, para a proibição valer em todo ele
            if (q && s - DENS <= q[1] + GAP) q[1] = s + DENS; else iv.push([s - DENS, s + DENS]);
          }
        }
      }
      if (iv.length) zones.set(ln, iv);
    }
    // C2 nos nós: a mesma via que segue do outro lado (só ela) continua a transição
    const ends = new Map();
    for (const ln of withPk) for (const e of [0, ln.pts.length - 1]) { const k = ck(ln.pts[e]) + ':' + ln.key; let a = ends.get(k); if (!a) ends.set(k, (a = [])); a.push(ln, e); }
    const F = (ln, s) => { let d = Infinity; for (const [a, b] of zones.get(ln) || []) d = Math.min(d, s < a ? a - s : s > b ? s - b : 0); return Math.min(1, d / PARK_TAPER); };
    for (let it = 0; it < 3; it++) {
      let ch = false;
      for (const a of ends.values()) {
        if (a.length !== 4) continue;
        const [A, ea, B, eb] = a, sa = A.pts[ea][3], sb = B.pts[eb][3], fa = F(A, sa), fb = F(B, sb);
        if (Math.abs(fa - fb) < 0.05) continue;
        // a do lado mais estreito continua do outro: um trecho fora da via, a fa·TAPER m da ponta
        const [S, es, f] = fa < fb ? [B, eb, fa] : [A, ea, fb], s0 = S.pts[es][3], out = es === 0 ? s0 - f * PARK_TAPER : s0 + f * PARK_TAPER;
        let z = zones.get(S); if (!z) zones.set(S, (z = []));
        z.push([out, out]); ch = true;
      }
      if (!ch) break;
    }
    for (const [ln] of zones) for (const q of ln.pts) { const f = F(ln, q[3]); if (f < 1) q[7] = f; }
  }
  // C3: pontos de ônibus
  const cand = lines.filter((l) => l.pts && !l.kind && !l.p.ramp && l.st.rank >= 1 && l.st.rank <= 4);
  const bb = cand.map((l) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of l.pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); } return [x0, y0, x1, y1]; });
  for (const { dx, dy, layers } of tiles) {
    const T = layers.poi;
    if (!T) continue;
    const sc = ext / T.extent, ox = dx * ext, oy = dy * ext;
    for (const ft of T.features) {
      if (ft.type !== 1 || ft.props.class !== 'bus' || ft.props.subclass !== 'bus_stop') continue;
      const x = ft.geom[0][0][0] * sc + ox, y = ft.geom[0][0][1] * sc + oy;
      if (!inBox(x, y)) continue;
      let best = null, bd = Infinity;
      cand.forEach((ln, li) => {
        const R = (ln.w / 2 + 10) / mRaw, b = bb[li];
        if (x < b[0] - R || x > b[2] + R || y < b[1] - R || y > b[3] + R) return;
        const P = ln.pts;
        for (let k = 1; k < P.length; k++) {
          const a = P[k - 1], c = P[k], ex = c[0] - a[0], ey = c[1] - a[1], l2 = ex * ex + ey * ey || 1;
          const t = Math.min(1, Math.max(0, ((x - a[0]) * ex + (y - a[1]) * ey) / l2)), d = Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t) * mRaw;
          if (d < bd && d <= ln.w / 2 + 10) { bd = d; best = { ln, s: a[3] + (c[3] - a[3]) * t, sg: (x - a[0]) * -ey + (y - a[1]) * ex >= 0 ? 1 : -1 }; }
        }
      });
      if (!best) continue;
      const { ln, s, sg } = best, ow = ln.p.oneway === 1 || ln.p.oneway === -1 ? ln.p.oneway : 0, dir = ow || sg;
      const a = s - dir * BUS_L, b = s + dir * 3;
      (ln.bus ??= []).push([Math.min(a, b), Math.max(a, b), sg]);
    }
  }
}

function densify(r, mRaw) {
  const P = [];
  let s = 0;
  for (let k = 0; k < r.length; k++) {
    if (k > 0) {
      const len = Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]) * mRaw, ns = Math.ceil(len / DENS);
      for (let i = 1; i < ns; i++) P.push([r[k - 1][0] + (r[k][0] - r[k - 1][0]) * i / ns, r[k - 1][1] + (r[k][1] - r[k - 1][1]) * i / ns, 0, s + len * i / ns, 0, 0]);
      s += len;
    }
    P.push([r[k][0], r[k][1], 0, s, 0, 1]);
  }
  return P;
}
// recorte de uma polilinha [x,y] na caixa; pontos de corte caem exatamente na borda (pedaços vizinhos se encontram)
function clipBox(r, x0, y0, x1, y1) {
  const out = [];
  let cur = null;
  const inside = (q) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
  for (let i = 1; i < r.length; i++) {
    const a = r[i - 1], b = r[i], dx = b[0] - a[0], dy = b[1] - a[1];
    let t0 = 0, t1 = 1, ok = true, e0 = -1, e1 = -1;
    const lim = [[-dx, a[0] - x0, 0], [dx, x1 - a[0], 1], [-dy, a[1] - y0, 2], [dy, y1 - a[1], 3]];
    for (const [p, q, e] of lim) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) { t0 = t; e0 = e; } } else { if (t < t0) { ok = false; break; } if (t < t1) { t1 = t; e1 = e; } }
    }
    if (!ok || t1 - t0 < 1e-9) { cur = null; continue; }
    const at = (t, e) => {
      const q = [a[0] + dx * t, a[1] + dy * t];
      if (e === 0) q[0] = x0; else if (e === 1) q[0] = x1; else if (e === 2) q[1] = y0; else if (e === 3) q[1] = y1;
      return q;
    };
    if (!cur || t0 > 0) { cur = [t0 === 0 ? a : at(t0, e0)]; out.push(cur); }
    cur.push(t1 === 1 ? b : at(t1, e1));
    if (t1 < 1) cur = null;
  }
  return out.filter((c) => c.length > 1 && (c.length > 2 || inside(c[0]) || inside(c[1])));
}
function segCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
// concordância vertical no pé da rampa: a cota exigida `v` cai reta (rampa da classe) e a altura é VC(v), função
// SÓ de v. Assim "maior v vence" = "maior altura vence" em qualquer nó, venha de onde vier a exigência: o perfil
// é contínuo por construção (antes a curva dependia de qual exigência tinha vencido e criava degraus no viaduto).
// VR = faixa de potencial da parábola: comprimento da curva = VR / rampa (2,5 -> ~20 m numa rampa de 12%)
// A RAMPA DA CLASSE VALE PARA A COTA ABSOLUTA (relevo + elevação), não para a elevação: quanto a elevação
// (aterro, viaduto, profundidade da trincheira) cai num trecho de rampa-limite `gd` (= g x ds) onde o relevo
// varia `dG` no mesmo sentido. Relevo subindo: cai mais rápido (a via desce na rampa enquanto o morro sobe);
// relevo descendo: cai mais devagar. Sem isso a rampa do relevo somava à da estrutura (24 % numa via de 11 %).
// Piso de metade da rampa: num morro mais íngreme que a classe a estrutura ainda termina (a via então segue o
// morro, como a rua real), em vez de se estender morro abaixo.
const liftFall = (gd, dG) => Math.max(0.5 * gd, gd + dG);
const VR = 2.5, VC = (v) => (v <= 0 ? 0 : v < VR ? v * v / (2 * VR) : v - VR / 2);
// CURVA VERTICAL (regra única de suavidade): toda subida/descida de altura H é um S — parábola côncava no pé,
// rampa da classe no meio, parábola convexa no topo (tangente horizontal no ponto alto). v = potencial (cai g
// por metro a partir do ponto alto, onde vale VT(H)). Sem a curva do topo o tabuleiro fazia bico em cada travessia.
const VT = (H) => (H <= 0 ? 0 : H < VR ? 2 * Math.sqrt(VR * H) : H + VR);
const S2 = (v, H) => { if (v <= 0 || !(H > 0)) return 0; const V = VT(H); return v >= V ? H : v <= V / 2 ? VC(v) : H - VC(V - v); };
const smooth = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
function heapPush(h, v, id, x) {
  h.push([v, id, x]);
  let i = h.length - 1;
  while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] >= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; }
}
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < h.length && h[l][0] > h[m][0]) m = l;
      if (r < h.length && h[r][0] > h[m][0]) m = r;
      if (m === i) break;
      [h[m], h[i]] = [h[i], h[m]]; i = m;
    }
  }
  return top;
}

// recorte [0,E]² de uma polilinha [x, y, lift, s]; marca se as pontas do pedaço são pontas reais da via
function clip4(pts, E, pad = 0) {
  const out = [];
  let cur = null;
  const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1], p1 = pts[i];
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[-dx, p0[0] + pad], [dx, E + pad - p0[0]], [-dy, p0[1] + pad], [dy, E + pad - p0[1]]]) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { ok = false; break; } if (t < t1) t1 = t; }
    }
    if (!ok || t1 - t0 < 1e-9) { cur = null; continue; }
    if (!cur || t0 > 0) { cur = { p: [t0 === 0 ? p0 : lerp(p0, p1, t0)], start: t0 === 0 && i === 1, end: false }; out.push(cur); }
    cur.p.push(t1 === 1 ? p1 : lerp(p0, p1, t1));
    if (t1 === 1 && i === pts.length - 1) cur.end = true;
    if (t1 < 1) cur = null;
  }
  return out.filter((c) => c.p.length > 1);
}

// sinalização horizontal: {off, wd, col, dash:[pintado, período]|null, dy}
function markings(ln) {
  const st = ln.st, half = ln.w / 2, out = [];
  if (st.rail) {
    out.push({ off: 0.72, wd: 0.09, col: C.steel, dash: null, dy: 0.13, all: true }, { off: -0.72, wd: 0.09, col: C.steel, dash: null, dy: 0.13, all: true });
    return out;
  }
  // regra (CONTRAN): amarelo separa sentidos opostos, branco separa faixas do mesmo sentido e marca as bordas;
  // contínua onde não se ultrapassa (2+ faixas por sentido = dupla), tracejada entre faixas. Cadência 1:2 urbana
  // (2 m pintado / 4 m vão) e 1:3 em via expressa (4 / 12).
  const r = st.rank, p = ln.p, lanes = ln.lanes || 1, lw = ln.lw || ln.w;
  const oneway = p.oneway === 1 || p.oneway === -1, dash = r >= 5 ? [4, 16] : [2, 6];
  // com faixa de estacionamento (E1) uma linha branca separa a faixa de rolamento da de estacionamento
  // (marca delimitadora de estacionamento): fica a `pk` m do meio-fio, não junto dele
  // com estacionamento ela é pontilhada (MEE: 1 m pintado / 1 m vão) onde há a faixa; onde o C1 a remove, a via
  // larga (r>=3) tem a linha de bordo contínua no mesmo lugar e a local fica sem ela.
  // LPP (Linha de indicação de Proibição de estacionamento/Parada, MBST vol. IV): amarela, contínua, encostada na
  // borda do asfalto (0,1 m dela; ainda não há meio-fio), em todo trecho onde a regra PROIBIDO ESTACIONAR proíbe
  // (buildRoads: forbid); no ponto de ônibus não, que lá já há a MVE
  if (ln.pk > 0) for (const sg of [1, -1]) {
    out.push({ off: sg * (half - ln.pk), wd: 0.12, col: C.white, dash: [1, 2], dy: 0.035, edge: sg, park: 1 });
    if (r >= 3) out.push({ off: sg * (half - ln.pk), wd: 0.13, col: C.white, dash: null, dy: 0.035, edge: sg, park: -1 });
    out.push({ off: sg * (half - 0.1), wd: 0.15, col: C.yellow, dash: null, dy: 0.035, edge: sg, lpp: sg });
  } else if (r >= 3 || (p.ramp && r >= 2)) for (const sg of [1, -1]) out.push({ off: sg * (half - 0.3), wd: 0.13, col: C.white, dash: null, dy: 0.035, edge: sg });
  if (oneway) {
    if (r >= 2) for (let i = 1; i < lanes; i++) out.push({ off: (i - lanes / 2) * lw, wd: 0.12, col: C.white, dash, dy: 0.035 });
  } else if (lanes >= 4 || r >= 4) {
    out.push({ off: 0.12, wd: 0.1, col: C.yellow, dash: null, dy: 0.035 }, { off: -0.12, wd: 0.1, col: C.yellow, dash: null, dy: 0.035 });
    for (let i = 1; i < lanes / 2; i++) for (const sg of [1, -1]) out.push({ off: sg * i * lw, wd: 0.12, col: C.white, dash, dy: 0.035 });
  } else if (r === 3) {
    out.push({ off: 0, wd: 0.12, col: C.yellow, dash: null, dy: 0.035 });
  } else if (r === 2) {
    out.push({ off: 0, wd: 0.12, col: C.yellow, dash, dy: 0.035 });
  }
  return out;
}

/**
 * Monta as vias deste bloco. env: { toChunk, E, m, gh, gh0 (relevo antes do leito dos rios), gn, L (cor linear) }.
 * rm = malha das superfícies (recebe sombra), sm = estruturas (projetam sombra).
 * Devolve { holes, blocks } (holes em unidades do bloco, para a textura do chão).
 */
export function buildRoads(model, env, rm, sm) {
  const { E, m, gh, gn, L } = env, gh0 = env.gh0 || gh, toChunk = env.toChunk(model.ext);
  // braços de cada nó em coordenadas do bloco (m): direção unitária e meia-largura. A ponta arredondada de uma via
  // num nó não pode passar da faixa das outras vias que se encontram ali (num T a transversal larga termina no eixo
  // da avenida estreita: o disco com a meia-largura dela atravessava a avenida e invadia a calçada oposta).
  const nodeArms = new Map(), nk = (x, z) => Math.round(x * 2) + ',' + Math.round(z * 2);
  for (const j of model.junctions || []) {
    const c = toChunk(j.q), cx = c[0] * m, cz = c[1] * m;
    const arms = j.arms.map((A) => { const e = toChunk([j.q[0] + A.d[0], j.q[1] + A.d[1]]), dx = e[0] - c[0], dz = e[1] - c[1], l = Math.hypot(dx, dz) || 1; return { x: dx / l, z: dz / l, h: A.w / 2 }; });
    nodeArms.set(nk(cx, cz), arms);
  }
  const armsAt = (x, z) => { for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const r = nodeArms.get(Math.round(x * 2) + a + ',' + (Math.round(z * 2) + b)); if (r) return r; } return null; };
  const occ = env.occ || (() => false); // (x, z) em metros do bloco cai em prédio ou água
  const holes = [];
  // SUPERFÍCIE DE PROJETO (regra única da cota do pavimento): a pista assenta na plataforma terraplenada do
  // modelo (model.G: greide suave no eixo, seção nivelada), NÃO na malha do chão. A malha é uma grade de ~9 m:
  // não representa uma plataforma de 7 m de largura em encosta nem duas ruas a 10 m uma da outra em cotas
  // diferentes; quando a pista seguia a malha herdava caimento lateral e quebras de greide que não existem no
  // projeto. Como na obra, quem se ajusta é o terreno: sob a pista o chão é furado (textura).
  const tc0 = toChunk([0, 0]), tc1 = toChunk([1, 1]), tcx = (tc1[0] - tc0[0]) * m, tcz = (tc1[1] - tc0[1]) * m;
  const Gd = model.G ? (x, z) => model.G((x - tc0[0] * m) / tcx, (z - tc0[1] * m) / tcz) : gh;
  const col = (h, k = 1) => { const c = L(h); return k === 1 ? c : [c[0] * k, c[1] * k, c[2] * k]; };
  const UP = [0, 1, 0];
  // quadrilátero a,b,c,d ([x,y,z]) com a frente para n
  const faces = []; let fTag = null, fLn = null; // faces verticais das estruturas, para a validação de fluxo (F1)
  const quad = (M, a, b, c, d, n, cl) => {
    if (M === sm) sm.part('st:' + (fTag || 'estrutura'), 1);
    if (fTag && n[1] === 0) faces.push({ x0: a[0], z0: a[2], x1: b[0], z1: b[2], lo: Math.min(a[1], b[1], c[1], d[1]), hi: Math.max(a[1], b[1], c[1], d[1]), t: fTag, ln: fLn });
    const i = M.v(a[0], a[1], a[2], n[0], n[1], n[2], cl);
    M.v(b[0], b[1], b[2], n[0], n[1], n[2], cl); M.v(c[0], c[1], c[2], n[0], n[1], n[2], cl); M.v(d[0], d[1], d[2], n[0], n[1], n[2], cl);
    M.tri(i, i + 1, i + 2, n[0], n[1], n[2]); M.tri(i, i + 2, i + 3, n[0], n[1], n[2]);
  };
  const cConc = col(C.concrete), cConcD = col(C.concreteDark), cPier = col(C.pier), cRet = col(C.retain);
  const cFill = col(C.fill), cSteel = col(C.steel);
  const cTunR = col(C.tunRoad), cTunW = col(C.tunWall), cTunC = col(C.tunCeil), cPortal = col(C.portal);

  // 1ª passada: eixo de cada pedaço em metros do bloco, com a altura final da pista
  // pontas de ponte por nó: onde duas pontes se emendam a estrutura continua (sem encontro nem transição de mureta)
  const brEnds = new Map(), ekey = (q) => q[0] + ',' + q[1];
  for (const ln of model.lines) if (ln.kind === 'bridge' && ln.pts.length > 1) for (const q of [ln.pts[0], ln.pts[ln.pts.length - 1]]) brEnds.set(ekey(q), (brEnds.get(ekey(q)) || 0) + 1);
  for (const ln of model.lines) if (ln.kind === 'bridge' && ln.pts.length > 1) { ln.brA = brEnds.get(ekey(ln.pts[0])) > 1; ln.brB = brEnds.get(ekey(ln.pts[ln.pts.length - 1])) > 1; }
  const mkPreps = (pad) => {
  const preps = [];
  for (const ln of model.lines) {
    if (ln.pts.length < 2) continue;
    const st = ln.st, yOff = 0.22 + st.rank * 0.035;
    const chunkPts = ln.pts.map((q) => { const c = toChunk(q); return [c[0], c[1], q[2], q[3], q[4], q[6] || 1, q[7] ?? 1]; });
    for (const piece of clip4(chunkPts, E, pad)) {
      // metros + pontos a cada <= DENS m
      const X = [], Z = [], LF = [], SS = [], GG = [], SC = [], PF = [];
      for (let k = 0; k < piece.p.length; k++) {
        const q = piece.p[k], x = q[0] * m, z = q[1] * m;
        if (k > 0) {
          const px = X[X.length - 1], pz = Z[Z.length - 1], len = Math.hypot(x - px, z - pz);
          if (len < 0.05) continue;
          const ns = Math.ceil(len / DENS), pl = LF[LF.length - 1], ps = SS[SS.length - 1], pg = GG[GG.length - 1], pc = SC[SC.length - 1], pp = PF[PF.length - 1];
          for (let i = 1; i < ns; i++) { const t = i / ns; X.push(px + (x - px) * t); Z.push(pz + (z - pz) * t); LF.push(pl + (q[2] - pl) * t); SS.push(ps + (q[3] - ps) * t); GG.push(pg + (q[4] - pg) * t); SC.push(pc + (q[5] - pc) * t); PF.push(pp + (q[6] - pp) * t); }
        }
        X.push(x); Z.push(z); LF.push(q[2]); SS.push(q[3]); GG.push(q[4]); SC.push(q[5]); PF.push(q[6]);
      }
      // ESTAÇÕES ONDE A PLATAFORMA QUEBRA: no chão a pista é a plataforma lida em cada estação e reta entre elas.
      // A plataforma não é reta em 8 m onde entra o plano de uma via principal (cruzamento, T) ou numa curva
      // vertical curta: a pista passava reta por cima (ou por baixo) e chegava com degrau na borda da outra.
      // Entre duas estações cujo ponto médio foge da reta, entra uma estação a mais (até ~1 m). Só nas vias que
      // FAZEM a plataforma: a ponta de uma ponte/túnel lê a plataforma das vias vizinhas, que ali não é o perfil dela.
      if (!ln.kind && ln.fam === 0) {
        const gd = X.map((x, k) => (Math.abs(LF[k]) < 0.3 ? Gd(x, Z[k]) : NaN));
        for (let k = 0; k < X.length - 1;) {
          if (gd[k] === gd[k] && gd[k + 1] === gd[k + 1] && Math.hypot(X[k + 1] - X[k], Z[k + 1] - Z[k]) > 2) {
            const mx = (X[k] + X[k + 1]) / 2, mz = (Z[k] + Z[k + 1]) / 2, gm = Gd(mx, mz);
            if (Math.abs(gm - (gd[k] + gd[k + 1]) / 2) > 0.03) {
              X.splice(k + 1, 0, mx); Z.splice(k + 1, 0, mz); gd.splice(k + 1, 0, gm);
              for (const A of [LF, SS, GG, SC, PF]) A.splice(k + 1, 0, (A[k] + A[k + 1]) / 2);
              continue;
            }
          }
          k++;
        }
      }
      if (X.length < 2) continue;
      const n = X.length;
      const GR = new Float32Array(n), HS = new Float32Array(n), WG = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        GR[k] = gh(X[k], Z[k]);
        // toda pista (no chão, elevada, enterrada, ponte ou não) segue o perfil absoluto do modelo: plataforma de
        // projeto + elevação. A regra só depende do ponto: as duas pistas de uma emenda calculam a mesma cota, e o
        // leito de rio rebaixado na malha não afunda a via junto.
        const wA = smooth((Math.abs(LF[k]) - 0.3) / 1.2), cut = gh0(X[k], Z[k]) - GR[k];
        // no chão a plataforma é lida em CADA estação (os vértices da via podem estar a dezenas de metros um do
        // outro, e entre eles a plataforma não é reta: há o plano da via principal num cruzamento, a curva
        // vertical); elevada/enterrada segue reta entre os vértices (viga, laje)
        GG[k] += (1 - wA) * (Gd(X[k], Z[k]) - GG[k]);
        HS[k] = GG[k] + yOff + LF[k];
        WG[k] = 1 - wA; // no chão a seção acompanha a plataforma (2ª passada); elevada/enterrada é plana
        if (ln.flat) { HS[k] = Math.max(GR[k], GG[k] + LF[k]) + yOff; WG[k] = 0; } // nas margens encosta na rua; no vão segue reto
        if (cut > 0.5) LF[k] = HS[k] - yOff - GR[k]; // altura real sobre o chão (estruturas, pintura)
        // Fora do chão (elevada/enterrada) a estrutura é decidida pela altura REAL da pista sobre o relevo, não
        // pela elevação sobre a plataforma de projeto: perto do encontro de uma ponte o relevo pode estar acima da
        // plataforma suavizada, e uma laje "1,4 m acima da plataforma" fica abaixo do chão ali — é corte.
        // O relevo vale na SEÇÃO inteira (eixo e as duas bordas): em encosta a borda de cima é que enterra.
        else if (wA > 0) {
          const ka = Math.max(0, k - 1), kb = Math.min(n - 1, k + 1), dl = Math.hypot(X[kb] - X[ka], Z[kb] - Z[ka]) || 1;
          const nx = -(Z[kb] - Z[ka]) / dl, nz = (X[kb] - X[ka]) / dl, o = (ln.w / 2) * SC[k];
          const top = Math.max(GR[k], gh(X[k] + nx * o, Z[k] + nz * o), gh(X[k] - nx * o, Z[k] - nz * o));
          LF[k] = Math.min(LF[k], HS[k] - yOff - top);
        }
      }
      // SF: a seção das pistas de rolamento; com o C1 sem estreitar o leito, é a própria SC
      const SF = SC;
      preps.push({ ln, piece, X, Z, LF, SS, SC, SF, PF, GR, HS, WG, n, id: preps.length, jA: piece.start ? ln.jt0 : null, jB: piece.end ? ln.jt1 : null });
    }
  }
  return preps;
  };
  // malha: só o que cai no bloco. Vizinhança (quem encosta em quem): com folga além da borda do bloco, para a
  // decisão de cada borda ser a mesma nos dois blocos de uma divisa
  const preps = mkPreps(0), near = mkPreps(40 / m);
  // índice dos eixos (para abrir o guarda-corpo onde outra pista no mesmo nível encosta: alças, emendas)
  const CELL = 24, grid = new Map(), segs = [];
  for (const pr of near) {
    const h = pr.ln.w / 2;
    for (let k = 0; k < pr.n - 1; k++) {
      const s = segs.length;
      segs.push(pr, k);
      const i0 = Math.floor((Math.min(pr.X[k], pr.X[k + 1]) - h) / CELL), i1 = Math.floor((Math.max(pr.X[k], pr.X[k + 1]) + h) / CELL);
      const j0 = Math.floor((Math.min(pr.Z[k], pr.Z[k + 1]) - h) / CELL), j1 = Math.floor((Math.max(pr.Z[k], pr.Z[k + 1]) + h) / CELL);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const c = i * 8191 + j; let l = grid.get(c); if (!l) grid.set(c, l = []); l.push(s); }
    }
  }
  // diferença de altura (outra - y) da pista vizinha que cobre (x,z) mais próxima em altura; null se nenhuma
  // all: conta também túneis e trilhos (bordas enterradas: muro de trincheira, parede de túnel, emboque)
  const nearDy = (self, x, z, y, pad, all, up) => {
    let best = null;
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      // trilho ao lado de trilho é a mesma plataforma (via dupla): entre eles não há guarda-corpo
      if (pr.ln === self.ln || (!all && (pr.ln.kind === 'tunnel' || (pr.ln.st.rail && !self.ln?.st.rail)))) continue;
      if (up && pr.LF[k] < -0.3) continue; // via rebaixada (trincheira): tem parede própria, não é vizinha de aterro
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) >= pr.ln.w / 2 * pr.SC[k] + pad) continue;
      const dy = pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t - y;
      if (best === null || Math.abs(dy) < Math.abs(best)) best = dy;
    }
    return best;
  };

  // cota mais baixa do pavimento de OUTRA via (fora túnel e trilho) que cobre (x,z), estimada pelo eixo com
  // caimento de 3 % até o ponto (por baixo: a seção real pode subir com o relevo); Infinity se nenhuma cobre.
  // Peças de preenchimento (disco de ponta, canto de cruzamento) que passariam disso não são desenhadas: elas
  // fecham frestas, nunca formam degrau sobre a faixa (rebaixar só alguns vértices inclinaria a peça e
  // exporia muros que ela cobre).
  const paveBelow = (self, x, z, mg = 0) => {
    let y = Infinity;
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const q = segs[s], kq = segs[s + 1];
      if ((self && q.ln === self.ln) || q.ln.kind === 'tunnel' || q.ln.st.rail) continue;
      const ax = q.X[kq], az = q.Z[kq], dx = q.X[kq + 1] - ax, dz = q.Z[kq + 1] - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))), d = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (d < (q.ln.w / 2) * q.SC[kq] + mg) y = Math.min(y, q.HS[kq] + (q.HS[kq + 1] - q.HS[kq]) * t - 0.03 * d);
    }
    return y;
  };

  // Cota REAL do pavimento em (x,z): a seção assentada (`yAt`) da pista de cuja BORDA o ponto está mais perto.
  // É o que uma peça que encosta na borda (canto de cruzamento) tem de seguir: a seção acompanha o terreno e a
  // via cruzada, então a borda fica até CROSS·meia-largura acima ou abaixo do eixo.
  // desnível da borda (x,z) em relação ao eixo no ponto k do trecho `p`, a `r` m dele: a regra da seção assentada
  const seatOf = (p, k, x, z, r) => {
    const { WG, LF, HS, X, Z } = p, lim = CROSS * r; let d = WG[k] > 0 ? WG[k] * (Gd(x, z) - Gd(X[k], Z[k])) : 0;
    if (WG[k] < 1 && LF[k] > 0) { const v = nearDy(p, x, z, HS[k], 0, false, true); if (v !== null) d += (1 - WG[k]) * v * (1 - smooth((Math.abs(v) - 0.6) / 0.6)); } // só o desnível que o caimento fecha: acima disso é outro nível
    return d > lim ? lim : d < -lim ? -lim : d;
  };
  // Só vale pista do MESMO nível: eixo a até `tol` m da cota de referência (viaduto ou trincheira ao lado não conta).
  const paveAt = (x, z, yRef, tol) => {
    let y = Infinity, best = -1, lv = tol;
    const cell = grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || [];
    // nível: o da pista que passa pelo ponto mais perto da cota de referência (a de baixo de um viaduto não conta)
    for (const s of cell) {
      const q = segs[s], kq = segs[s + 1];
      if (q.ln.kind === 'tunnel' || q.ln.st.rail) continue;
      const ax = q.X[kq], az = q.Z[kq], dx = q.X[kq + 1] - ax, dz = q.Z[kq + 1] - az, l2 = dx * dx + dz * dz || 1, tu = ((x - ax) * dx + (z - az) * dz) / l2, t = Math.min(1, Math.max(0, tu));
      if (Math.abs(tu - t) * Math.sqrt(l2) > 0.3 || Math.hypot(x - ax - dx * t, z - az - dz * t) >= (q.ln.w / 2) * q.SC[kq] + 0.3) continue;
      lv = Math.min(lv, Math.abs(q.HS[kq] + (q.HS[kq + 1] - q.HS[kq]) * t - yRef));
    }
    tol = Math.min(tol, lv + 0.6);
    for (const s of cell) {
      const q = segs[s], kq = segs[s + 1];
      if (q.ln.kind === 'tunnel' || q.ln.st.rail) continue;
      const ax = q.X[kq], az = q.Z[kq], dx = q.X[kq + 1] - ax, dz = q.Z[kq + 1] - az;
      const l2 = dx * dx + dz * dz || 1, tu = ((x - ax) * dx + (z - az) * dz) / l2, t = Math.min(1, Math.max(0, tu)), px = x - ax - dx * t, pz = z - az - dz * t;
      const d = Math.hypot(px, pz), hw = (q.ln.w / 2) * q.SC[kq], r = d / hw;
      if (Math.abs(tu - t) * Math.sqrt(l2) > 0.3) continue;                    // só a seção que passa pelo ponto, não a ponta de um trecho vizinho
      if (d >= hw + 0.3 || r <= best) continue;
      if (Math.abs(q.HS[kq] + (q.HS[kq + 1] - q.HS[kq]) * t - yRef) > tol) continue;
      const l = Math.hypot(dx, dz) || 1, sg = pz * dx - px * dz >= 0 ? hw / l : -hw / l, ox = -dz * sg, oz = dx * sg;   // do eixo à borda do lado do ponto
      const s0 = seatOf(q, kq, ax + ox, az + oz, hw), s1 = seatOf(q, kq + 1, ax + dx + ox, az + dz + oz, hw);
      best = r; y = q.HS[kq] + (q.HS[kq + 1] - q.HS[kq]) * t + (s0 + (s1 - s0) * t) * Math.min(1.3, r);
    }
    return y;
  };

  // (x,z) cai sobre outra pista ou trilho cuja superfície ficaria enterrada por um talude na cota y
  const buried = (self, x, z, y) => {
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      if (pr.ln === self.ln || pr.ln.kind === 'tunnel') continue;
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < pr.ln.w / 2 * pr.SC[k] + 0.5 && pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t < y - 0.3) return true;
    }
    return false;
  };

  // (x,z) cai sobre outra pista bem mais baixa que y (pista de baixo de um viaduto: lugar ruim para pilar)
  const onLower = (self, x, z, y) => {
    for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const pr = segs[s], k = segs[s + 1];
      if (pr.ln === self.ln) continue;
      const ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1], dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < pr.ln.w / 2 * pr.SC[k] + 0.8 && pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t < y - 2) return true;
    }
    return false;
  };

  // 2ª passada: malhas
  rm.part('rd:pista'); sm.part('st:estrutura');
  // PEGADA DO ASFALTO (worker → engine/pave.js): os triângulos de piso daqui até a sinalização, menos os das
  // vias que não são asfalto de carro (trilho, túnel, trilha, calçadão), que ficam marcados em nonPave
  const pave0 = rm.i.length, nonPave = [];
  let npFrom = -1;
  for (const pr of preps) {
    if (npFrom >= 0) { nonPave.push(npFrom, rm.i.length); npFrom = -1; }
    const { ln, piece, X, Z, LF, SS, SC, GR, HS, n } = pr;
    const st = ln.st, half = ln.w / 2, tunnel = ln.kind === 'tunnel', bridge = ln.kind === 'bridge';
    if (tunnel || st.rail || ln.key === 'track' || ln.key === 'pedestrian') npFrom = rm.i.length;
    const surf = tunnel ? cTunR : col(paveCol(ln));
    fLn = ln; fTag = null;
    {
      // referencial: normal no plano e fator de esquadro (miter) por ponto
      const NX = new Float32Array(n), NZ = new Float32Array(n), MK = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const a = Math.max(0, k - 1), c = Math.min(n - 1, k + 1);
        let d1x = X[k] - X[a], d1z = Z[k] - Z[a], d2x = X[c] - X[k], d2z = Z[c] - Z[k];
        const l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
        d1x /= l1; d1z /= l1; d2x /= l2; d2z /= l2;
        if (k === 0) { d1x = d2x; d1z = d2z; } if (k === n - 1) { d2x = d1x; d2z = d1z; }
        // emenda com outra via: corte na direção comum às duas (sem vão em cunha)
        if (k === 0 && pr.jA) { d1x = d2x = pr.jA[0]; d1z = d2z = pr.jA[1]; }
        if (k === n - 1 && pr.jB) { d1x = d2x = pr.jB[0]; d1z = d2z = pr.jB[1]; }
        let tx = d1x + d2x, tz = d1z + d2z; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        NX[k] = -tz; NZ[k] = tx;
        MK[k] = Math.min(2.5, 1 / Math.max(0.35, NX[k] * -d1z + NZ[k] * d1x));
      }
      const ex = (k, o) => X[k] + NX[k] * MK[k] * o * SC[k], ez = (k, o) => Z[k] + NZ[k] * MK[k] * o * SC[k];
      const P3 = (k, o, y) => [ex(k, o), y, ez(k, o)];
      const side = (k, sg) => [NX[k] * sg, 0, NZ[k] * sg];

      // SEÇÃO ASSENTADA NA PLATAFORMA: a cota da borda vem da mesma superfície de projeto do eixo, no ponto da
      // borda. Em trecho corrente a plataforma é nivelada (seção plana); num cruzamento em nível a superfície é
      // uma só para as duas vias, então a seção da via que cruza acompanha o greide da outra (regra de projeto de
      // interseção), até o caimento máximo de norma. Pista elevada ou enterrada tem seção plana (WG = 0).
      const { WG } = pr, DP = new Float32Array(n), DM = new Float32Array(n);
      // Fora do chão (aterro, laje) não há plataforma comum: a borda que cai sobre outra pista do mesmo nível
      // (braços de um entroncamento em aterro, emenda de alça no tabuleiro) acompanha a cota DELA, no mesmo
      // limite de caimento. Seção plana ali deixava um degrau de 0,4-0,5 m entre os braços, e a regra da borda
      // erguia um muro no meio da pista vizinha.
      const seat = (k, x, z, r) => seatOf(pr, k, x, z, r);
      for (let k = 0; k < n; k++) {
        DP[k] = seat(k, ex(k, half), ez(k, half), half * SC[k]);
        DM[k] = seat(k, ex(k, -half), ez(k, -half), half * SC[k]);
      }
      // cota do pavimento no ponto k, a `o` metros do eixo (seção: reta do eixo a cada borda)
      pr.DP = DP; pr.DM = DM; // caimento de cada borda: a rede (packNet) leva para a pintura das faixas de pedestres
      const yAt = pr.yAt = (k, o) => HS[k] + (o >= 0 ? DP[k] : DM[k]) * Math.min(1.3, Math.abs(o) / half);
      // superfície
      const first = rm.p.length / 3;
      for (let k = 0; k < n; k++) {
        const nr = Math.abs(LF[k]) < 0.3 ? gn(X[k], Z[k]) : UP;
        rm.v(ex(k, half), HS[k] + DP[k], ez(k, half), nr[0], nr[1], nr[2], surf);
        rm.v(X[k], HS[k], Z[k], nr[0], nr[1], nr[2], surf);
        rm.v(ex(k, -half), HS[k] + DM[k], ez(k, -half), nr[0], nr[1], nr[2], surf);
      }
      for (let k = 0; k < n - 1; k++) {
        const a = first + k * 3;
        rm.tri(a, a + 1, a + 3, 0, 1, 0); rm.tri(a + 3, a + 1, a + 4, 0, 1, 0);
        rm.tri(a + 1, a + 2, a + 4, 0, 1, 0); rm.tri(a + 4, a + 2, a + 5, 0, 1, 0);
      }
      // pontas arredondadas nas pontas reais (cobrem os encontros)
      if (!st.rail) {
        for (const [k, real, dg] of [[0, piece.start, ln.dg0], [n - 1, piece.end, ln.dg1]]) {
          if (!real || tunnel) continue;
          // elevada: só em nó de 3+ vias (o disco fica dentro das outras pistas e fecha a cunha entre as pontas);
          // em emenda simples as pontas já se encontram e na ponta solta o disco sobraria no ar
          if ((bridge || Math.abs(LF[k]) > 0.3) && !(dg >= 3)) continue;
          // mesma normal e mesma altura da pista (no chão acompanha o relevo): sem disco mais escuro no encontro
          // elevada: plano com a rampa da própria pista e um pouco abaixo dela (as outras pistas ficam por cima)
          const ground = Math.abs(LF[k]) < 0.3, kk = k === 0 ? 1 : n - 2;
          const dl = Math.hypot(X[kk] - X[k], Z[kk] - Z[k]) || 1, gx = (X[kk] - X[k]) / dl, gz = (Z[kk] - Z[k]) / dl, gr = (HS[kk] - HS[k]) / dl;
          const y = HS[k] - (ground ? 0.004 : 0.03), nr = ground ? gn(X[k], Z[k]) : UP, rim = [];
          // raio em cada direção: o da própria via, limitado pela faixa das outras vias do nó (distância à linha de
          // um braço ≤ meia-largura dele); a direção para dentro da própria pista não precisa de limite
          const others = (armsAt(X[k], Z[k]) || []).filter((A) => A.x * gx + A.z * gz < 0.97);
          const rad = (cs, sn) => {
            const R = half * SC[k];
            if (!others.length || cs * gx + sn * gz > 0) return R;
            let lim = 0;
            for (const A of others) { const d = Math.abs(cs * A.z - sn * A.x); lim = Math.max(lim, d < 1e-3 ? R : (A.h - 0.15) / d); }
            return Math.min(R, lim);
          };
          for (let s = 0; s <= 16; s++) {
            const ang = (s / 16) * Math.PI * 2, cs = Math.cos(ang), sn = Math.sin(ang), rr = rad(cs, sn), x = X[k] + cs * rr, z = Z[k] + sn * rr;
            rim.push([x, ground ? y + seat(k, x, z, half * SC[k]) : y + ((x - X[k]) * gx + (z - Z[k]) * gz) * gr, z]);
          }
          // o disco fica dentro das outras pistas do nó; se em algum ponto ele sobe mais de 15 cm acima de
          // uma delas (perfis diferentes no encontro), seria uma lâmina atravessando a faixa: não desenha
          if (rim.some((p) => p[1] > paveBelow(pr, p[0], p[2]) + 0.15)) continue;
          // furo no chão sob o disco no chão (PISTA NO CHÃO), 0,3 m para dentro da borda
          if (ground) holes.push({ poly: rim.map((p) => { const dx = p[0] - X[k], dz = p[2] - Z[k], l = Math.hypot(dx, dz) || 1, f = Math.max(0, l - 0.3) / l; return [(X[k] + dx * f) / m, (Z[k] + dz * f) / m]; }) });
          const c0 = rm.v(X[k], y, Z[k], nr[0], nr[1], nr[2], surf);
          rim.forEach((p, s) => { rm.v(p[0], p[1], p[2], nr[0], nr[1], nr[2], surf); if (s > 0) rm.tri(c0, c0 + s, c0 + s + 1, 0, 1, 0); });
        }
      }
      pr.ex = ex; pr.ez = ez; // a sinalização é a 3ª passada, sobre o pavimento pronto

      // túnel: caixa fechada (paredes + teto) só onde há terra sobre o teto, no eixo e nas duas bordas; onde não
      // há, o trecho é trincheira a céu aberto (muros de contenção e furo no chão), nunca caixa saindo da terra.
      // A terra é a maior entre a malha e o relevo original: sob um rio rebaixado o túnel continua fechado.
      let CL = null;
      if (tunnel) {
        const o = half + 0.2, top = (x, z) => Math.max(gh(x, z), gh0(x, z));
        const CV = new Uint8Array(n);
        for (let k = 0; k < n; k++) CV[k] = Math.min(top(X[k], Z[k]), top(ex(k, o), ez(k, o)), top(ex(k, -o), ez(k, -o))) >= HS[k] + TUN_CL + 0.3 ? 1 : 0;
        CL = new Uint8Array(n - 1);
        for (let k = 0; k < n - 1; k++) CL[k] = CV[k] & CV[k + 1];
      }
      // BORDA ENTERRADA: a regra da borda da plataforma vale também para o muro da trincheira e a parede do
      // túnel. Cada ponto da borda olha logo para fora: outra pista (túnel inclusive) no mesmo nível ou mais
      // baixa (até o gabarito dela) = não é borda, a parede ficaria no meio da pista vizinha; pista mais alta =
      // a parede sobe só até o piso dela (degrau); senão é borda livre, parede inteira. Troca por bisseção.
      // emit(ta, tb, limA, limB): lim = cota máxima do topo em cada ponta (Infinity = livre).
      const sunk = (k, sg, o, emit) => {
        const k1 = k + 1, oe = sg * (o + EDGE), nsub = Math.max(1, Math.min(24, Math.ceil(Math.hypot(X[k1] - X[k], Z[k1] - Z[k]))));
        const dy = (t) => nearDy(pr, ex(k, oe) + (ex(k1, oe) - ex(k, oe)) * t, ez(k, oe) + (ez(k1, oe) - ez(k, oe)) * t, HS[k] + (HS[k1] - HS[k]) * t, 0, true);
        const cls = (t) => { const v = dy(t); return v === null || v <= -(4.6) ? 2 : v > 0.3 ? 1 : 0; };
        const lim = (t, c) => c === 1 ? HS[k] + (HS[k1] - HS[k]) * t + (dy(t) ?? Infinity) - 0.02 : Infinity;
        const run = (ta, tb, c) => { if (c && tb - ta > 1e-5) emit(ta, tb, lim(ta + 1e-4, c), lim(tb - 1e-4, c)); };
        let ca = cls(0);
        for (let u = 0; u < nsub; u++) {
          const ta = u / nsub, tb = (u + 1) / nsub, cb = cls(tb);
          if (ca === cb) run(ta, tb, ca);
          else {
            let lo = ta, up = tb;
            for (let i = 0; i < 7; i++) { const md = (lo + up) / 2; if (cls(md) === ca) lo = md; else up = md; }
            run(ta, lo, ca); run(up, tb, cb);
          }
          ca = cb;
        }
      };
      const S3k = (k, t, o, y) => [ex(k, o) + (ex(k + 1, o) - ex(k, o)) * t, y, ez(k, o) + (ez(k + 1, o) - ez(k, o)) * t];
      // estruturas por trecho
      for (let k = 0; k < n - 1; k++) {
        // A ESTRUTURA DE CADA TRECHO SEGUE O NÍVEL DA PISTA, NÃO A ETIQUETA: acima do chão é laje/aterro, abaixo
        // é corte (trincheira com muro de arrimo). Uma "ponte" do OSM cuja ponta o greide leva para baixo do chão
        // (ex.: viaduto que desce direto para a trincheira de um túnel) é, nesse trecho, corte — laje enterrada
        // deixaria o relevo encostado na borda da pista. Só a cobertura do túnel depende da etiqueta.
        const k1 = k + 1, hi = Math.max(LF[k], LF[k1]), lo = Math.min(LF[k], LF[k1]);
        const bridge = ln.kind === 'bridge' && hi > 0.2;
        fTag = tunnel && CL[k] ? 'parede do túnel' : bridge || (!tunnel && hi > 0.2) ? 'muro/mureta' : 'muro da trincheira';
        if (tunnel && CL[k]) {
          const o = half + 0.2;
          for (const sg of [1, -1]) sunk(k, sg, o, (ta, tb, la, lb) => {
            const ha = HS[k] + (HS[k1] - HS[k]) * ta, hb = HS[k] + (HS[k1] - HS[k]) * tb;
            quad(rm, S3k(k, ta, sg * o, ha - 0.2), S3k(k, tb, sg * o, hb - 0.2), S3k(k, tb, sg * o, Math.min(hb + TUN_CL, lb)), S3k(k, ta, sg * o, Math.min(ha + TUN_CL, la)), side(k, -sg), cTunW);
          });
          quad(rm, P3(k, o, HS[k] + TUN_CL), P3(k1, o, HS[k1] + TUN_CL), P3(k1, -o, HS[k1] + TUN_CL), P3(k, -o, HS[k] + TUN_CL), [0, -1, 0], cTunC);
        } else if (bridge || (!tunnel && hi > 0.2)) {
          // BORDA DA PLATAFORMA (regra única de mureta e parede): pistas no mesmo nível formam uma plataforma só.
          // Cada ponto da borda olha logo para fora (EDGE m): se cai em outra pista no mesmo nível, não é borda
          // (nada a desenhar); se cai em pista pouco mais baixa, é degrau (face sem guarda-corpo); senão é borda
          // livre: parede/lateral da laje + guarda-corpo. A troca de estado é localizada por bisseção, então a
          // mureta de uma pista termina onde começa a da vizinha (sem toco nem vão), e a decisão não depende do
          // bloco nem do comprimento dos trechos.
          const segL = Math.hypot(X[k1] - X[k], Z[k1] - Z[k]), nsub = Math.max(1, Math.min(24, Math.ceil(segL / 1.0)));
          const sx = (t, o) => ex(k, o) + (ex(k1, o) - ex(k, o)) * t, sz = (t, o) => ez(k, o) + (ez(k1, o) - ez(k, o)) * t, sh = (t) => HS[k] + (HS[k1] - HS[k]) * t;
          const S3 = (t, o, y) => [sx(t, o), y, sz(t, o)];
          // guarda-corpo nasce junto com o desnível (sem toco de 1 m brotando do chão); na ponte é inteiro, menos
          // na ponta que encosta em aterro baixo (mesma altura dos dois lados da emenda)
          const park = (t) => {
            const kl = smooth((LF[k] + (LF[k1] - LF[k]) * t - 0.2) / 0.8);
            if (!bridge) return kl;
            const s = SS[k] + (SS[k1] - SS[k]) * t;
            return Math.max(kl, smooth(Math.min(ln.brA ? 1e9 : s, ln.brB ? 1e9 : ln.pts[ln.pts.length - 1][3] - s) / 4));
          };
          for (const sg of [1, -1]) {
            const o = sg * half, oi = sg * (half - PAR_W), oe = sg * (half + EDGE);
            // cota da BORDA (a seção pode inclinar): é ela que se compara com a pista vizinha e que as faces seguem
            const D = sg > 0 ? DP : DM, sh = (t) => HS[k] + D[k] + (HS[k1] + D[k1] - HS[k] - D[k]) * t;
            // ATERRO: largura do talude até o chão (o chão pode subir ou cair para fora: ponto fixo em 3 voltas)
            const toeW = (t) => {
              const h = sh(t); let w = 0;
              for (let i = 0; i < 3; i++) w = Math.max(0, FILL_SLOPE * (h - gh(sx(t, sg * (half + w)), sz(t, sg * (half + w)))));
              return w;
            };
            // a faixa do talude (+1,5 m de folga no pé) está livre? Amostra a cada <= 3 m
            const canFill = (t) => {
              const h = sh(t), w = toeW(t);
              if (w > FILL_SLOPE * FILL_MAX) return false;
              const ns = Math.max(1, Math.ceil(w / 3));
              for (let i = 0; i <= ns + 1; i++) {
                const d = i <= ns ? w * i / ns : w + 1.5, x = sx(t, sg * (half + d)), z = sz(t, sg * (half + d));
                if ((i > 0 && occ(x, z)) || buried(pr, x, z, h - Math.min(d, w) / FILL_SLOPE)) return false;
              }
              return true;
            };
            const toe = (t, w) => { const x = sx(t, sg * (half + w)), z = sz(t, sg * (half + w)); return [x, gh(x, z) - 0.3, z]; };
            // muro de ala: triângulo vertical que fecha a ponta do aterro (onde ele encontra muro, ponte ou o fim da via)
            const cap = (t) => {
              const w = toeW(t);
              if (w < 0.3) return;
              const e = S3(t, o, sh(t) - 0.02), b = S3(t, o, gh(sx(t, o), sz(t, o)) - 0.3), p = toe(t, w);
              let tx = X[k1] - X[k], tz = Z[k1] - Z[k]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
              for (const s2 of [1, -1]) {
                sm.part('st:talude');
                const i = sm.v(e[0], e[1], e[2], tx * s2, 0, tz * s2, cRet);
                sm.v(b[0], b[1], b[2], tx * s2, 0, tz * s2, cRet); sm.v(p[0], p[1], p[2], tx * s2, 0, tz * s2, cRet);
                sm.tri(i, i + 1, i + 2, tx * s2, 0, tz * s2);
              }
            };
            // 0 = outra pista no mesmo nível, 1 = degrau, 2 = borda livre com muro, 3 = borda livre com aterro
            const cls = (t) => { const v = nearDy(pr, sx(t, oe), sz(t, oe), sh(t), 0); const c = v === null || v > 1.5 || v <= -1.5 ? 2 : v >= -0.3 ? 0 : 1; return c === 2 && !bridge && canFill(t) ? 3 : c; };
            const emit = (ta, tb, c) => {
              if (!c || tb - ta < 1e-5) return;
              if (c === 3) {
                const wa = toeW(ta), wb = toeW(tb), A = toe(ta, wa), B = toe(tb, wb), sd = side(k, sg);
                quad(sm, S3(ta, o, sh(ta) - 0.02), S3(tb, o, sh(tb) - 0.02), B, A, [sd[0] * 0.55, 0.83, sd[2] * 0.55], cFill);
                const ra = RAIL_H * smooth(wa / FILL_SLOPE - 2.5), rb = RAIL_H * smooth(wb / FILL_SLOPE - 2.5);
                if (ra > 0.05 || rb > 0.05) for (const s2 of [1, -1]) quad(sm, S3(ta, oi, sh(ta)), S3(tb, oi, sh(tb)), S3(tb, oi, sh(tb) + rb), S3(ta, oi, sh(ta) + ra), side(k, sg * s2), cSteel);
                return;
              }
              const ha = sh(ta), hb = sh(tb), pa = c === 2 ? PAR_H * park(ta) : 0, pb = c === 2 ? PAR_H * park(tb) : 0;
              const ba = bridge ? ha - DECK_T : gh(sx(ta, o), sz(ta, o)) - 0.3, bb = bridge ? hb - DECK_T : gh(sx(tb, o), sz(tb, o)) - 0.3;
              const topa = pa > 0.02 ? ha + pa : ha - 0.02, topb = pb > 0.02 ? hb + pb : hb - 0.02;
              quad(sm, S3(ta, o, ba), S3(tb, o, bb), S3(tb, o, topb), S3(ta, o, topa), side(k, sg), bridge ? cConc : cRet);
              if (pa > 0.02 || pb > 0.02) {
                quad(sm, S3(ta, o, topa), S3(tb, o, topb), S3(tb, oi, topb), S3(ta, oi, topa), UP, cConc);
                quad(sm, S3(ta, oi, ha - 0.05), S3(tb, oi, hb - 0.05), S3(tb, oi, topb), S3(ta, oi, topa), side(k, -sg), cConc);
              }
              if (env.probe) env.probe(sx(ta, o), sz(ta, o), sx(tb, o), sz(tb, o), ba, bb, topa, topb, ln);
            };
            let ca = cls(0);
            if (ca === 3 && k === 0 && piece.start) cap(0);
            for (let u = 0; u < nsub; u++) {
              const ta = u / nsub, tb = (u + 1) / nsub, cb = cls(tb);
              if (ca === cb) emit(ta, tb, ca);
              else {
                let lo = ta, up = tb;
                for (let i = 0; i < 7; i++) { const md = (lo + up) / 2; if (cls(md) === ca) lo = md; else up = md; }
                emit(ta, up, ca); emit(up, tb, cb);
                if (ca === 3 || cb === 3) cap(up);
              }
              ca = cb;
            }
            if (ca === 3 && k === n - 2 && piece.end) cap(1);
          }
          if (bridge) quad(sm, P3(k, half, HS[k] - DECK_T), P3(k1, half, HS[k1] - DECK_T), P3(k1, -half, HS[k1] - DECK_T), P3(k, -half, HS[k] - DECK_T), [0, -1, 0], cConcD);
        } else if (lo < -0.4) {
          // trincheira: muro de contenção dos dois lados, topo um pouco acima do chão
          for (const sg of [1, -1]) {
            const oi = sg * half, oo = sg * (half + 0.3);
            sunk(k, sg, half, (ta, tb, la, lb) => {
              const A = S3k(k, ta, oi, 0), B = S3k(k, tb, oi, 0), Ao = S3k(k, ta, oo, 0), Bo = S3k(k, tb, oo, 0);
              const ha = HS[k] + (HS[k1] - HS[k]) * ta, hb = HS[k] + (HS[k1] - HS[k]) * tb, step = la < Infinity || lb < Infinity;
              const t0 = Math.min(Math.max(gh(A[0], A[2]), gh(Ao[0], Ao[2])) + 0.45, la), t1 = Math.min(Math.max(gh(B[0], B[2]), gh(Bo[0], Bo[2])) + 0.45, lb);
              if (t0 <= ha - 0.2 && t1 <= hb - 0.2) return;
              quad(sm, [A[0], ha - 0.2, A[2]], [B[0], hb - 0.2, B[2]], [B[0], t1, B[2]], [A[0], t0, A[2]], side(k, -sg), cRet);
              if (step) return; // degrau: só a face, sem coroamento (em cima passa a pista vizinha)
              quad(sm, [A[0], t0, A[2]], [B[0], t1, B[2]], [Bo[0], t1, Bo[2]], [Ao[0], t0, Ao[2]], UP, cConc);
              quad(sm, [Ao[0], t0 - 1, Ao[2]], [Bo[0], t1 - 1, Bo[2]], [Bo[0], t1, Bo[2]], [Ao[0], t0, Ao[2]], side(k, sg), cRet);
            });
          }
        }
      }
      // encontro: na ponta da ponte que apoia em aterro, parede de cabeça fechando o vão sob a laje (sem isso o
      // aterro, que só tem os muros laterais, fica oco visto de baixo do viaduto)
      fTag = 'encontro da ponte';
      if (bridge) {
        for (const [k, real, cont, kk] of [[0, piece.start, ln.brA, 1], [n - 1, piece.end, ln.brB, n - 2]]) {
          if (!real || cont || LF[k] < 0.4) continue;
          const a = P3(k, half, 0), b = P3(k, -half, 0), top = HS[k] - 0.03;
          const ya = gh(a[0], a[2]) - 0.3, yb = gh(b[0], b[2]) - 0.3;
          let tx = X[kk] - X[k], tz = Z[kk] - Z[k]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl; // para dentro do vão
          quad(sm, [a[0], ya, a[2]], [b[0], yb, b[2]], [b[0], top, b[2]], [a[0], top, a[2]], [tx, 0, tz], cRet);
          quad(sm, [b[0], yb, b[2]], [a[0], ya, a[2]], [a[0], top, a[2]], [b[0], top, b[2]], [-tx, 0, -tz], cRet);
        }
      }
      // pilares da ponte (posições fixas no comprimento da via: iguais em todos os blocos)
      fTag = 'pilar';
      if (bridge) {
        const sA = SS[0], sB = SS[n - 1], Lt = ln.pts[ln.pts.length - 1][3];
        const at = (s) => {
          let k = 0;
          while (k < n - 2 && SS[k + 1] < s) k++;
          const t = (s - SS[k]) / Math.max(1e-6, SS[k + 1] - SS[k]);
          const cx = X[k] + (X[k + 1] - X[k]) * t, cz = Z[k] + (Z[k + 1] - Z[k]) * t;
          let tx = X[k + 1] - X[k], tz = Z[k + 1] - Z[k]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
          const top = HS[k] + (HS[k + 1] - HS[k]) * t - DECK_T, b = Math.min(half * 0.5, 3.2);
          const c4 = [[0.7, b], [-0.7, b], [-0.7, -b], [0.7, -b]].map(([u, v]) => [cx + tx * u - tz * v, cz + tz * u + tx * v]);
          return { cx, cz, top, c4 };
        };
        for (let s0 = Math.ceil((sA - PIER_STEP / 2) / PIER_STEP) * PIER_STEP + PIER_STEP / 2; s0 < sB; s0 += PIER_STEP) {
          // pilar não fica em cima de outra pista mais baixa: escorrega até 12 m ao longo do viaduto, senão fica sem
          let pos = null;
          for (const dsh of [0, 3, -3, 6, -6, 9, -9, 12, -12]) {
            const s = s0 + dsh;
            if (s < 8 || s > Lt - 8 || s < sA || s > sB) continue;
            const c = at(s);
            if ([[c.cx, c.cz], ...c.c4].some(([x, z]) => onLower(pr, x, z, c.top))) continue;
            pos = c; break;
          }
          if (!pos) continue;
          const { cx, cz, top, c4 } = pos, g = gh(cx, cz), bot = g - 0.6;
          if (top - g < 2.5) continue;
          for (let i = 0; i < 4; i++) {
            const p = c4[i], q = c4[(i + 1) % 4], mx = (p[0] + q[0]) / 2 - cx, mz = (p[1] + q[1]) / 2 - cz, ml = Math.hypot(mx, mz);
            quad(sm, [p[0], bot, p[1]], [q[0], bot, q[1]], [q[0], top, q[1]], [p[0], top, p[1]], [mx / ml, 0, mz / ml], cPier);
          }
        }
      }
      // emboque: parede de cabeça sobre a boca do túnel. A boca é onde a caixa fechada começa: na ponta que dá
      // para a via de acesso e em toda passagem de trincheira aberta para trecho coberto (kk = vizinho coberto)
      fTag = 'emboque';
      if (tunnel) {
        const heads = [];
        if (piece.start && ln.open0 && CL[0]) heads.push([0, 1]);
        if (piece.end && ln.open1 && CL[n - 2]) heads.push([n - 1, n - 2]);
        for (let k = 1; k < n - 1; k++) if (CL[k - 1] !== CL[k]) heads.push([k, CL[k] ? k + 1 : k - 1]);
        for (const [k, kk] of heads) {
          let tx = (X[k] - X[kk]), tz = (Z[k] - Z[kk]); const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl; // para fora
          const o = half + 0.6, nx = -tz, nz = tx, bot = HS[k] + TUN_CL - 0.3;
          const gl = gh(X[k] + nx * o, Z[k] + nz * o), gr = gh(X[k] - nx * o, Z[k] - nz * o);
          const top = Math.max(gl, gr, GR[k]) + 0.6;
          if (top <= bot) continue;
          const A = (u, back) => [X[k] + nx * u - tx * back, 0, Z[k] + nz * u - tz * back];
          // mesma regra de borda, ao longo da testa: onde passa outra pista (a lateral de superfície por cima,
          // um tubo vizinho ao lado) a testa para no piso dela; se não sobra altura, não há testa ali
          const NP = Math.max(2, Math.ceil(2 * o / 0.75)), tops = [];
          for (let i = 0; i <= NP; i++) {
            const u = o - (2 * o * i) / NP; let tp = top;
            for (const back of [0, 0.7]) { const a = A(u, back), v = nearDy(pr, a[0], a[2], HS[k], 0.3, true); if (v !== null && v > -(4.6)) tp = Math.min(tp, v > 0.3 ? HS[k] + v - 0.02 : -Infinity); }
            tops.push(tp);
          }
          for (let i = 0; i < NP; i++) {
            const ua = o - (2 * o * i) / NP, ub = o - (2 * o * (i + 1)) / NP, ta = tops[i], tb = tops[i + 1];
            if (ta <= bot || tb <= bot) continue;
            const a0 = A(ua, 0), b0 = A(ub, 0), a1 = A(ua, 0.7), b1 = A(ub, 0.7);
            quad(sm, [a0[0], bot, a0[2]], [b0[0], bot, b0[2]], [b0[0], tb, b0[2]], [a0[0], ta, a0[2]], [tx, 0, tz], cPortal);
            quad(sm, [a1[0], bot, a1[2]], [b1[0], bot, b1[2]], [b1[0], tb, b1[2]], [a1[0], ta, a1[2]], [-tx, 0, -tz], cPortal);
            quad(sm, [a0[0], ta, a0[2]], [b0[0], tb, b0[2]], [b1[0], tb, b1[2]], [a1[0], ta, a1[2]], UP, cConc);
            quad(sm, [a0[0], bot, a0[2]], [b0[0], bot, b0[2]], [b1[0], bot, b1[2]], [a1[0], bot, a1[2]], [0, -1, 0], cConcD);
          }
        }
      }

      fTag = null;
      // PISTA NO CHÃO: furo no chão sob o pavimento (um pouco mais estreito que ele: a borda do furo, na
      // resolução da textura, fica sempre coberta). Vale também para o trecho de ponte rente ao chão (perto do
      // encontro): a regra é o nível, não a etiqueta.
      if (!tunnel) {
        // A largura do furo segue a do pavimento PONTO A PONTO (half × SC: onde a faixa de estacionamento some, o
        // leito estreita); com a largura nominal fixa, o furo ficava descoberto ao lado do leito estreitado e
        // deixava ver o que está sob o chão. O trecho é partido onde a largura muda (degraus de 5 %), cada pedaço
        // com a MENOR largura dele, e os pedaços vizinhos dividem o ponto da troca.
        const low = (k) => Math.abs(LF[k]) < 0.3, band = (k) => Math.round(SC[k] * 20);
        let run = null, rsc = 1;
        const flush = () => { if (run && run.length > 1) holes.push({ pts: run, hw: Math.max(0.3, half * rsc - 0.3) / m }); run = null; };
        for (let k = 0; k < n; k++) {
          if (!low(k)) { flush(); continue; }
          const p = [X[k] / m, Z[k] / m];
          if (run && band(k) !== band(k - 1)) { run.push(p); rsc = Math.min(rsc, SC[k]); flush(); }
          if (!run) { run = []; rsc = SC[k]; }
          run.push(p);
          rsc = Math.min(rsc, SC[k]);
        }
        flush();
        // BORDA SOB O TERRENO: o furo acima para 0,3 m antes da borda, contando que o chão ali está abaixo do
        // asfalto. Entre duas ruas próximas em cotas diferentes (bifurcação em ladeira) o relevo, na resolução da
        // grade, sobe para a vizinha já em cima da borda desta e a cobria com a textura do chão. Onde o chão passa
        // da cota da borda, o furo vai do eixo até 0,15 m além dela (só desse lado), como na trincheira.
        const over = (k, sg) => gh(ex(k, sg * half), ez(k, sg * half)) > yAt(k, sg * half) - 0.05;
        for (const sg of [-1, 1]) {
          let prev = low(0) && over(0, sg);
          for (let k = 0; k < n - 1; k++) {
            const cur = low(k + 1) && over(k + 1, sg);
            if ((prev || cur) && low(k) && low(k + 1)) {
              const o0 = sg * (half + 0.15 / Math.max(0.3, SC[k])), o1 = sg * (half + 0.15 / Math.max(0.3, SC[k + 1]));
              holes.push({ poly: [[X[k] / m, Z[k] / m], [ex(k, o0) / m, ez(k, o0) / m], [ex(k + 1, o1) / m, ez(k + 1, o1) / m], [X[k + 1] / m, Z[k + 1] / m]] });
            }
            prev = cur;
          }
        }
      }
      // furo no chão da trincheira (também no trecho de ponte que o greide leva para baixo do chão)
      {
        let run = null;
        // túnel: só o trecho a céu aberto fura o chão (o ponto coberto que fecha o trecho entra, para o furo chegar à
        // boca). Fora do túnel, o ponto rente ao chão vizinho de um ponto em corte também entra: a passagem do chão
        // para o corte acontece ENTRE os dois pontos (a ~8 m um do outro), e o furo tem de cobrir esse trecho todo.
        const sunkK = (k) => LF[k] < -0.25 && (!tunnel || (k > 0 && !CL[k - 1]) || (k < n - 1 && !CL[k]));
        for (let k = 0; k < n; k++) {
          if (sunkK(k) || (!tunnel && LF[k] < 0.3 && ((k > 0 && sunkK(k - 1)) || (k < n - 1 && sunkK(k + 1))))) { (run ??= []).push([X[k] / m, Z[k] / m]); } else if (run) { holes.push({ pts: run, hw: (half + 0.15) / m }); run = null; }
        }
        if (run) holes.push({ pts: run, hw: (half + 0.15) / m });
      }
    }
  }
  if (npFrom >= 0) nonPave.push(npFrom, rm.i.length);
  rm.part('rd:no');
  // FECHO DA PLATAFORMA NOS NÓS ELEVADOS (3+ vias): o piso do nó é o disco da via mais larga; a borda da
  // plataforma ali é o arco desse disco que não cai dentro de nenhum braço. A parede/mureta segue esse arco e
  // liga a mureta de um braço à do vizinho (larguras diferentes deixavam um vão de metros entre as pontas).
  {
    const nodes = new Map();
    for (const pr of near) {
      const ln = pr.ln;
      if (ln.kind === 'tunnel' || ln.st.rail) continue;
      for (const [k, real, q, dg] of [[0, pr.piece.start, ln.pts[0], ln.dg0], [pr.n - 1, pr.piece.end, ln.pts[ln.pts.length - 1], ln.dg1]]) {
        if (!real || !(dg >= 3) || !(ln.kind === 'bridge' || pr.LF[k] > 0.3)) continue;
        const key = ekey(q); let l = nodes.get(key); if (!l) nodes.set(key, l = []);
        l.push({ pr, k });
      }
    }
    const none = { ln: null };
    for (const arms of nodes.values()) {
      const cx = arms[0].pr.X[arms[0].k], cz = arms[0].pr.Z[arms[0].k];
      if (cx < 0 || cx >= E * m || cz < 0 || cz >= E * m) continue; // cada nó é fechado por um bloco só
      let R = 0, y = -Infinity, pk = 0, allBr = true;
      for (const { pr, k } of arms) {
        R = Math.max(R, pr.ln.w / 2 * pr.SC[k]); y = Math.max(y, pr.HS[k]);
        pk = Math.max(pk, smooth((pr.LF[k] - 0.2) / 0.8)); if (pr.ln.kind !== 'bridge') allBr = false;
      }
      const ln0 = arms[0].pr.ln, NS = 24, TAU = Math.PI * 2;
      fTag = 'fecho do nó'; fLn = ln0;
      const cls = (a) => { const v = nearDy(none, cx + Math.cos(a) * (R + EDGE), cz + Math.sin(a) * (R + EDGE), y, 0); return v === null || v > 1.5 || v <= -1.5 ? 2 : v >= -0.3 ? 0 : 1; };
      const emit = (a0, a1, c) => {
        if (!c || a1 - a0 < 1e-4) return;
        const A = [cx + Math.cos(a0) * R, cz + Math.sin(a0) * R], B = [cx + Math.cos(a1) * R, cz + Math.sin(a1) * R], am = (a0 + a1) / 2, nx = Math.cos(am), nz = Math.sin(am);
        const ba = allBr ? y - DECK_T : gh(A[0], A[1]) - 0.3, bb = allBr ? y - DECK_T : gh(B[0], B[1]) - 0.3;
        const par = c === 2 && pk > 0.02, top = par ? y + PAR_H * pk : y - 0.02;
        quad(sm, [A[0], ba, A[1]], [B[0], bb, B[1]], [B[0], top, B[1]], [A[0], top, A[1]], [nx, 0, nz], allBr ? cConc : cRet);
        if (par) {
          const Ai = [cx + Math.cos(a0) * (R - PAR_W), cz + Math.sin(a0) * (R - PAR_W)], Bi = [cx + Math.cos(a1) * (R - PAR_W), cz + Math.sin(a1) * (R - PAR_W)];
          quad(sm, [A[0], top, A[1]], [B[0], top, B[1]], [Bi[0], top, Bi[1]], [Ai[0], top, Ai[1]], UP, cConc);
          quad(sm, [Ai[0], y - 0.05, Ai[1]], [Bi[0], y - 0.05, Bi[1]], [Bi[0], top, Bi[1]], [Ai[0], top, Ai[1]], [-nx, 0, -nz], cConc);
        }
        if (env.probe) env.probe(A[0], A[1], B[0], B[1], ba, bb, top, top, ln0);
      };
      let ca = cls(0);
      for (let u = 0; u < NS; u++) {
        const a0 = (u / NS) * TAU, a1 = ((u + 1) / NS) * TAU, cb = cls(a1);
        if (ca === cb) emit(a0, a1, ca);
        else {
          let lo = a0, up = a1;
          for (let i = 0; i < 7; i++) { const md = (lo + up) / 2; if (cls(md) === ca) lo = md; else up = md; }
          emit(a0, up, ca); emit(up, a1, cb);
        }
        ca = cb;
      }
    }
  }
  fTag = null;
  // F1: VALIDAÇÃO DE FLUXO. O gabarito de toda pista (largura das faixas x 4,3 m de altura) tem de estar livre de
  //     ponta a ponta: nenhuma face de estrutura (muro, mureta, parede, pilar, emboque) pode cair dentro dele.
  //     Só registra: quem corrige é a regra que desenhou a face (borda da plataforma), na origem.
  const blocks = [];
  {
    const FC = 24, fg = new Map(), fs = [];
    for (const pr of near) for (let k = 0; k < pr.n - 1; k++) {
      const h = pr.ln.w / 2, s = fs.length; fs.push(pr, k);
      for (let j = Math.floor((Math.min(pr.Z[k], pr.Z[k + 1]) - h) / FC); j <= Math.floor((Math.max(pr.Z[k], pr.Z[k + 1]) + h) / FC); j++)
        for (let i = Math.floor((Math.min(pr.X[k], pr.X[k + 1]) - h) / FC); i <= Math.floor((Math.max(pr.X[k], pr.X[k + 1]) + h) / FC); i++) { const c = i * 8191 + j; let l = fg.get(c); if (!l) fg.set(c, l = []); l.push(s); }
    }
    const pd = (px, pz, ax, az, bx, bz) => { const dx = bx - ax, dz = bz - az, t = Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1))); return [Math.hypot(px - ax - dx * t, pz - az - dz * t), t]; };
    const worst = new Map();
    for (const f of faces) {
      const mx = (f.x0 + f.x1) / 2, mz = (f.z0 + f.z1) / 2;
      if (mx < 0 || mx >= E * m || mz < 0 || mz >= E * m) continue;
      const seen = new Set();
      for (let j = Math.floor(Math.min(f.z0, f.z1) / FC); j <= Math.floor(Math.max(f.z0, f.z1) / FC); j++) for (let i = Math.floor(Math.min(f.x0, f.x1) / FC); i <= Math.floor(Math.max(f.x0, f.x1) / FC); i++) {
        for (const s of fg.get(i * 8191 + j) || []) {
          if (seen.has(s)) continue; seen.add(s);
          const pr = fs[s], k = fs[s + 1], ax = pr.X[k], az = pr.Z[k], bx = pr.X[k + 1], bz = pr.Z[k + 1];
          // distância entre a face e o eixo do trecho (0 se cruzam) e a posição no eixo
          let d, t;
          if (segCross(f.x0, f.z0, f.x1, f.z1, ax, az, bx, bz)) { d = 0; t = pd(mx, mz, ax, az, bx, bz)[1]; }
          else {
            const c0 = pd(f.x0, f.z0, ax, az, bx, bz), c1 = pd(f.x1, f.z1, ax, az, bx, bz), c2 = pd(ax, az, f.x0, f.z0, f.x1, f.z1), c3 = pd(bx, bz, f.x0, f.z0, f.x1, f.z1);
            d = Math.min(c0[0], c1[0], c2[0], c3[0]); t = d === c0[0] ? c0[1] : d === c1[0] ? c1[1] : d === c2[0] ? 0 : 1;
          }
          const free = pr.ln.w / 2 * pr.SC[k] - 0.5;
          if (d >= free) continue;
          const y = pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t;
          if (f.hi < y + 0.4 || f.lo > y + 4.3) continue;
          const key = f.t + '|' + (f.ln?.seq ?? -1) + '|' + pr.ln.seq, w = worst.get(key), pen = free - d;
          if (!w || pen > w.d) worst.set(key, { t: `${f.t} no meio da pista`, x: mx, z: mz, d: pen, h: Math.min(f.hi, y + 4.3) - Math.max(f.lo, y), lo: f.lo - y, hi: f.hi - y, own: f.ln === pr.ln, a: f.ln, b: pr.ln });
        }
      }
    }
    for (const w of worst.values()) blocks.push(w);
  }
  rm.part('rd:canto');
  // CANTOS DOS CRUZAMENTOS (nível do chão): entre a borda de um braço e a do vizinho o meio-fio faz um arco
  // tangente às duas. O canto é pavimento do cruzamento, não um remendo: o leque nasce no CENTRO do nó e vai
  // até o arco, por baixo das pistas (mesma cor), então não sobra fresta entre o canto e as bordas reais das
  // pistas, mesmo quando elas curvam. O raio cabe no comprimento real dos braços (até metade de cada um).
  // Os cantos entram na pintura (P3): ao lado de um canto a borda da pista não é borda, a linha de bordo para
  // no ponto de tangência. Calculados também para os nós dos blocos vizinhos; desenhados só os deste bloco.
  const fillets = [];
  const isArm = (A, x, y) => { const l = Math.hypot(A.d[0], A.d[1]) || 1; return (A.d[0] * x + A.d[1] * y) / l > 0.97; }; // o braço aponta para (x, y) (coordenadas do modelo)
  for (const j of model.junctions || []) {
    const c = toChunk(j.q), PADJ = 40 / m;
    if (c[0] < -PADJ || c[0] >= E + PADJ || c[1] < -PADJ || c[1] >= E + PADJ) continue;
    const draw = c[0] >= 0 && c[0] < E && c[1] >= 0 && c[1] < E; // cada cruzamento é feito por um bloco só
    const cx = c[0] * m, cz = c[1] * m;
    const arms = j.arms.map((A) => {
      const e = toChunk([j.q[0] + A.d[0], j.q[1] + A.d[1]]), dx = e[0] - c[0], dz = e[1] - c[1], l = Math.hypot(dx, dz) || 1;
      return { ...A, x: dx / l, z: dz / l, a: Math.atan2(dz, dx), len: A.L ?? l * m, pl: (A.pl || [[j.q[0], j.q[1], 0], [j.q[0] + A.d[0], j.q[1] + A.d[1], l * m]]).map((q) => { const t = toChunk(q); return [t[0] * m, t[1] * m, q[2]]; }) };
    }).sort((p, q) => p.a - q.a);
    for (let i = 0; i < arms.length; i++) {
      const A = arms[i], B = arms[(i + 1) % arms.length];
      let th = B.a - A.a; if (th <= 0) th += Math.PI * 2;
      if (th < 0.45 || th > 2.9) continue; // ramos quase paralelos (bifurcação) ou em linha reta: nada a arredondar
      // O CANTO SEGUE O FLUXO: só se arredonda a esquina por onde um veículo vira, isto é, quando dá para chegar
      // por um braço e sair pelo outro. Dois braços que só saem (abertura em Y) ou só chegam (junção em Y) não têm
      // conversão entre si: a quina fica viva (nariz da bifurcação).
      if (!((A.f <= 0 && B.f >= 0) || (B.f <= 0 && A.f >= 0))) continue;
      // …e quando a conversão entre os dois é feita por uma ALÇA (j.sharp, do modelo), a esquina também fica viva:
      // quem vira sai antes, pela alça; na esquina fica a ponta da ilha, não um canto de conversão
      if (j.sharp && j.sharp.some((h) => (isArm(A, h[0], h[1]) && isArm(B, h[2], h[3])) || (isArm(B, h[0], h[1]) && isArm(A, h[2], h[3])))) continue;
      const minor = Math.min(A.rank, B.rank);
      // O ARCO ENCOSTA NA BORDA REAL: cada braço entra com a meia-largura que tem no ponto de tangência (não a do
      // nó). Como o ponto de tangência depende da largura, resolve-se em poucas passadas.
      const wAt = (S, d) => { const ws = S.ws; if (!ws) return S.w / 2; let i = 1; while (i < ws.length - 1 && ws[i][0] < d) i++;
        const [d0, v0] = ws[i - 1], [d1, v1] = ws[Math.min(i, ws.length - 1)], t = d1 > d0 ? Math.max(0, Math.min(1, (d - d0) / (d1 - d0))) : 1;
        return (S.w / (ws[0][1] || 1)) * (v0 + (v1 - v0) * t) / 2; };
      // …e na DIREÇÃO real: a via pode curvar logo depois do nó (a corda de 8 m do braço não vale 20 m adiante).
      // Cada braço entra com a reta tangente à sua borda no ponto em que o arco encosta: ponto do eixo a `u` metros
      // do nó, direção pela corda de ±4 m em volta dele (um vértice torto a 1 m não desvia), borda deslocada para
      // o lado do vizinho (A para o lado de B, B para o lado de A). O arco é o das duas tangentes.
      const atP = (S, u) => { const pl = S.pl; let i = 1; while (i < pl.length - 1 && pl[i][2] < u) i++; const a = pl[i - 1], b = pl[i], t = (u - a[2]) / ((b[2] - a[2]) || 1); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
      const at = (S, u) => { const p = atP(S, u), a = atP(S, Math.max(0, u - 4)), b = atP(S, Math.max(8, u + 4)); let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz);
        if (l < 1e-6) { tx = S.x; tz = S.z; } else { tx /= l; tz /= l; } return { x: p[0], z: p[1], tx, tz }; };
      const geo = (r) => {
        let uA = 0, uB = 0, q = null;
        for (let it = 0; it < 6; it++) {
          const a = at(A, uA), b = at(B, uB), hA = wAt(A, uA), hB = wAt(B, uB);
          const nAx = -a.tz, nAz = a.tx, nBx = b.tz, nBz = -b.tx;
          const ax = a.x + nAx * hA, az = a.z + nAz * hA, bx = b.x + nBx * hB, bz = b.z + nBz * hB;
          const den = a.tx * b.tz - a.tz * b.tx, thL = Math.atan2(den, a.tx * b.tx + a.tz * b.tz);
          if (!(thL > 0.3 && thL < 3)) return q;                              // ali as bordas já correm paralelas ou em linha: fica a passada anterior
          const sA = ((bx - ax) * b.tz - (bz - az) * b.tx) / den, Px = ax + a.tx * sA, Pz = az + a.tz * sA, sB = (Px - bx) * b.tx + (Pz - bz) * b.tz;
          const tA = uA + sA, tB = uB + sB, tn = Math.tan(thL / 2);
          // tangentes dentro dos braços: no máximo até a metade de cada um (a outra metade é do nó seguinte)
          // ESQUINA AGUDA: a tangente nunca passa da de uma esquina em ângulo reto (= o raio padrão da classe). Com o
          // raio cheio num ângulo fechado (bifurcação em V) a tangente r/tan(θ/2) ia a dezenas de metros e o canto
          // virava uma cunha de asfalto entre as duas ruas; o raio é que diminui ali (nariz da ilha).
          const tl = Math.min(r / tn, r0, A.len * 0.5 - tA, B.len * 0.5 - tB, 30);
          q = { tA, tB, Px, Pz, tl, tn, th: thL, Ax: a.tx, Az: a.tz, Bx: b.tx, Bz: b.tz, nAx, nAz, nBx, nBz };
          const vA = Math.max(0, tA + tl), vB = Math.max(0, tB + tl);
          if (Math.abs(vA - uA) < 0.05 && Math.abs(vB - uB) < 0.05) break;
          uA = vA; uB = vB;
        }
        return q;
      };
      // RAIO DA ESQUINA: o padrão por classe (9 / 6 / 4 m) só fica se a calçada da esquina continua com a largura
      // das calçadas vizinhas (até 3 m). Se o prédio da esquina está perto, o raio diminui até a calçada caber, mas
      // não abaixo do mínimo do veículo de projeto: o carro (VP) faz a conversão com a roda interna em raio de
      // 4,4 m; ônibus e caminhão (CO), 7,5 m (via coletora ou maior). O veículo não encosta no meio-fio: anda pela
      // faixa a ~0,6 m dele, e o raio que a roda interna consegue fazer é o do meio-fio + e / (1 - sen(θ/2)) (θ:
      // ângulo entre os braços; conversão aberta tolera meio-fio bem mais fechado). Mínimo absoluto de 2 m. Onde
      // nem o raio mínimo dá a calçada, vale o raio mínimo: a conversão do veículo vem antes.
      const r0 = minor >= 3 ? 9 : minor >= 1 ? 6 : 4, rMin = Math.min(r0, Math.max(2, (minor >= 3 ? 7.5 : 4.4) - 0.6 / (1 - Math.sin(th / 2))));
      const free = (x, z, dx, dz, lim) => { for (let t = 0.25; t < lim; t += 0.25) if (occ(x + dx * t, z + dz * t)) return t - 0.25; return lim; };
      let g = geo(r0);
      if (!g) continue;
      if (rMin < r0 - 0.25 && g.tl > 0.4) {
        // calçada dos braços logo depois da esquina (a maior de duas seções: um recorte da fachada não conta)
        const side = (S, sg, u0) => Math.max(...[2, 5].map((du) => { const u = u0 + du, h = wAt(S, u), a = at(S, u), nx = -a.tz * sg, nz = a.tx * sg; return free(a.x + nx * h, a.z + nz * h, nx, nz, 3); }));
        const need = Math.min(side(A, 1, g.tA + g.tl), side(B, -1, g.tB + g.tl)) - 0.1;
        // calçada no canto: do arco para dentro do quarteirão (para o centro do arco)
        const room = (q) => {
          const rr = q.tl * q.tn, bl = Math.hypot(q.Ax + q.Bx, q.Az + q.Bz) || 1, dO = rr / Math.sin(q.th / 2);
          const Ox = q.Px + ((q.Ax + q.Bx) / bl) * dO, Oz = q.Pz + ((q.Az + q.Bz) / bl) * dO;
          let mn = Infinity;
          for (let k = 0; k <= 8; k++) {
            const tt = k / 8, x = q.Px + q.Ax * q.tl * (1 - tt) + q.Bx * q.tl * tt, z = q.Pz + q.Az * q.tl * (1 - tt) + q.Bz * q.tl * tt;
            const dx = x - Ox, dz = z - Oz, l = Math.hypot(dx, dz) || 1, ax = Ox + (dx / l) * rr, az = Oz + (dz / l) * rr;
            mn = Math.min(mn, free(ax, az, -dx / l, -dz / l, need + 0.5));
          }
          return mn;
        };
        if (need > 0.5 && room(g) < need) {
          let pick = null;
          for (let r = r0 - 0.5; r > rMin; r -= 0.5) { const q = geo(r); if (q && room(q) >= need) { pick = q; break; } }
          g = pick || geo(rMin) || g;
        }
      }
      const { Px, Pz, tl, Ax, Az, Bx, Bz, nAx, nAz, nBx, nBz } = g;
      const rr = tl * g.tn;
      if (!(tl > 0.4)) continue;
      const TAx = Px + Ax * tl, TAz = Pz + Az * tl, TBx = Px + Bx * tl, TBz = Pz + Bz * tl;
      fillets.push([Px, Pz, TAx, TAz, TBx, TBz]);
      if (!draw) continue;
      const bl = Math.hypot(Ax + Bx, Az + Bz) || 1, dO = rr / Math.sin(g.th / 2);
      const Ox = Px + ((Ax + Bx) / bl) * dO, Oz = Pz + ((Az + Bz) / bl) * dO;
      const a0 = Math.atan2(TAz - Oz, TAx - Ox); let a1 = Math.atan2(TBz - Oz, TBx - Ox), da = a1 - a0;
      if (da > Math.PI) da -= Math.PI * 2; if (da < -Math.PI) da += Math.PI * 2;
      const lo = A.rank <= B.rank ? A : B, cl = col(lo.col), steps = Math.max(3, Math.ceil(Math.abs(da) / 0.12));
      // COTA: o canto é pavimento do cruzamento, então segue as pistas que une, não o terreno. O centro fica logo
      // abaixo da pista que passa ali; cada ponta do arco, logo abaixo da BORDA do braço em que encosta (a sarjeta é
      // contínua); o arco vai de uma cota à outra. Assim o leque acompanha o caimento das pistas por baixo delas e
      // nunca forma degrau sobre a faixa — em ladeira, corte raso ou braço com perfil próprio (antes o canto era
      // descartado nesses casos e a esquina ficava em quina viva, sem piso para quem faz a conversão).
      const g0 = (x, z) => Gd(x, z) + 0.2;
      const pv = (x, z, mg) => { const p = paveBelow(null, x, z, mg); return p < Infinity ? p - 0.04 : g0(x, z); };   // em aterro o canto fica na pista, não no chão
      // A cota é a da SEÇÃO REAL na borda (paveAt), não a do eixo: em ladeira a borda fica até 0,4 m fora da cota
      // do eixo, e o canto calculado pelo eixo deixava degrau sob a roda de quem faz a conversão. A parte à vista
      // (quina P → arco) é um leque próprio, com a quina na cota das duas bordas; do centro até a quina o piso
      // segue por baixo das pistas, só para não sobrar fresta.
      if (paveBelow(null, cx, cz, 0) === Infinity) continue;                    // nó sem pista a céu aberto (entroncamento em túnel): não há esquina a arredondar na superfície
      const yc = pv(cx, cz, 0);
      // PISTA NO CHÃO também no canto: o chão é furado sob ele (do centro do nó ao arco, 0,3 m para dentro do
      // meio-fio, como nas pistas). Sem o furo, em encosta o relevo entre as faixas terraplenadas das duas ruas
      // ficava acima do canto e o cobria (a borda do furo das pistas aparecia em degraus no lugar da esquina).
      if (yc - gh(cx, cz) < 0.5) {
        const R2 = rr + 0.3, poly = [[cx / m, cz / m]];
        for (let k = 0; k <= steps; k++) { const t = a0 + (da * k) / steps; poly.push([(Ox + Math.cos(t) * R2) / m, (Oz + Math.sin(t) * R2) / m]); }
        holes.push({ poly });
      }
      // mesmo nível = o que um greide de via alcança a essa distância do nó (viaduto que passa ao lado não entra)
      const pe = (x, z) => {
        const tol = 0.8 + 0.15 * Math.hypot(x - cx, z - cz), p = paveAt(x, z, yc, tol);
        if (p < Infinity) return p - 0.04;
        // fora da seção das pistas do nó: a pista que houver ali só vale se for do mesmo nível; senão o terreno, e
        // se nem ele (talude de viaduto/trincheira ao lado), a cota do próprio nó
        const q = pv(x, z, 0); if (Math.abs(q - yc) <= tol) return q;
        const g = g0(x, z); return Math.abs(g - yc) <= tol ? g : yc;
      };
      // cada ponto do arco fica na cota da borda em frente a ele (pé da perpendicular em cada braço, 0,4 m para
      // dentro), passando de um braço ao outro ao longo do arco: a sarjeta acompanha as duas pistas
      const eA = (u) => pe(Px + Ax * u - nAx * 0.4, Pz + Az * u - nAz * 0.4), eB = (u) => pe(Px + Bx * u - nBx * 0.4, Pz + Bz * u - nBz * 0.4);
      const yArc = (x, z, w) => { const fa = eA(Math.min(tl, Math.max(0, (x - Px) * Ax + (z - Pz) * Az))), fb = eB(Math.min(tl, Math.max(0, (x - Px) * Bx + (z - Pz) * Bz))); return fa + (fb - fa) * w * w * (3 - 2 * w); };
      const yp = Math.min(pe(Px - nAx * 0.4, Pz - nAz * 0.4), pe(Px - nBx * 0.4, Pz - nBz * 0.4));
      const nr = gn(cx, cz), i0 = rm.v(cx, yc, cz, nr[0], nr[1], nr[2], cl), nP = gn(Px, Pz), iP = rm.v(Px, yp, Pz, nP[0], nP[1], nP[2], cl);
      for (let k = 0; k <= steps; k++) {
        const t = a0 + (da * k) / steps, x = Ox + Math.cos(t) * rr, z = Oz + Math.sin(t) * rr, n2 = gn(x, z);
        rm.v(x, yArc(x, z, k / steps), z, n2[0], n2[1], n2[2], cl);
        if (k > 0) rm.tri(iP, iP + k + 1, iP + k, 0, 1, 0);
      }
      rm.tri(i0, iP + 1, iP, 0, 1, 0); rm.tri(i0, iP, iP + 1 + steps, 0, 1, 0);
    }
  }
  // (x,z) cai num canto de cruzamento (triângulo vértice-tangente-tangente, com 0,3 m de folga)
  // índice dos cantos por célula (com 1 m de folga, mais que a do teste): a linha de bordo consulta a cada trecho
  const fgrid = new Map();
  for (const f of fillets) {
    const i0 = Math.floor((Math.min(f[0], f[2], f[4]) - 1) / CELL), i1 = Math.floor((Math.max(f[0], f[2], f[4]) + 1) / CELL), j0 = Math.floor((Math.min(f[1], f[3], f[5]) - 1) / CELL), j1 = Math.floor((Math.max(f[1], f[3], f[5]) + 1) / CELL);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const c = i * 8191 + j; let l = fgrid.get(c); if (!l) fgrid.set(c, l = []); l.push(f); }
  }
  const inFillet = (x, z) => {
    for (const f of fgrid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
      const d1 = (f[2] - f[0]) * (z - f[1]) - (f[3] - f[1]) * (x - f[0]), d2 = (f[4] - f[2]) * (z - f[3]) - (f[5] - f[3]) * (x - f[2]), d3 = (f[0] - f[4]) * (z - f[5]) - (f[1] - f[5]) * (x - f[4]);
      const sg = d1 + d2 + d3 >= 0 ? 1 : -1, tol = 0.3 * Math.hypot(f[4] - f[2], f[5] - f[3]);
      if (d1 * sg > -tol && d2 * sg > -tol && d3 * sg > -tol) return true;
    }
    return false;
  };
  const pave = paveOf(rm, pave0, rm.i.length, nonPave);
  rm.part('rd:sinal');
  // 3ª passada: SINALIZAÇÃO HORIZONTAL, sobre o pavimento pronto (todas as pistas, emendas e nós já montados).
  // A pintura não sai de cada via sozinha: sai do que o pavimento final é em cada ponto.
  //  P1. área de conflito: onde outra pista no mesmo nível CRUZA (não é tangente) não há linha longitudinal;
  //      a linha para 1,2 m antes da borda dela. Vale para o que o ponto pisa, não para um recuo fixo do nó:
  //      num T a metade de lá da via principal segue pintada, a de cá abre só na boca da transversal.
  //  P2. pistas TANGENTES sobrepostas (alça que entra/sai, ramos de um Y, pistas gêmeas coladas) são um
  //      pavimento só: manda a de maior prioridade (via > alça, classe, largura); as linhas dela seguem
  //      direto e as da outra só começam onde o pavimento passa a ser só dela.
  //  P3. linha de bordo só existe na borda real do pavimento. Se logo fora dela há outra pista tangente, não é
  //      borda: vira linha de continuidade (branca 1 x 1 m) no mesmo sentido, amarela contínua em sentido oposto.
  //      Ao lado de um canto de cruzamento também não é borda: a linha para no ponto de tangência.
  //  P4. linha de retenção: onde acaba o pavimento exclusivo de quem chega (entrada da área de conflito).
  let curb = null;
  {
    const prio = (ln) => (ln.p.ramp ? 0 : 1000) + ln.st.rank * 10 + Math.min(9, ln.w / 4);
    const beats = (o, me) => { const a = prio(o), b = prio(me); return a !== b ? a > b : o.seq < me.seq; };
    const flow = (ln) => (ln.p.oneway === 1 || ln.p.oneway === -1 ? ln.p.oneway : 0);
    const cW = col(C.white), cY = col(C.yellow);
    let opp = false;
    // o que mais há no pavimento em (x,z,y), visto do trecho k0 de self:
    // 0 = só a própria pista; 1 = pista tangente de menor prioridade (self manda); 2 = conflito ou pista que manda
    const cover = (self, k0, x, z, y, pad) => {
      const sdx = self.X[k0 + 1] - self.X[k0], sdz = self.Z[k0 + 1] - self.Z[k0], sl = Math.hypot(sdx, sdz) || 1, me = self.ln, tun = me.kind === 'tunnel';
      let res = 0; opp = false;
      for (const s of grid.get(Math.floor(x / CELL) * 8191 + Math.floor(z / CELL)) || []) {
        const pr = segs[s], k = segs[s + 1], o = pr.ln;
        if (o === me || o.st.rail || (o.kind === 'tunnel') !== tun || (o.st.rank < 1 && o.st.rank < me.st.rank)) continue;
        const ax = pr.X[k], az = pr.Z[k], dx = pr.X[k + 1] - ax, dz = pr.Z[k + 1] - az, l2 = dx * dx + dz * dz || 1;
        const tr = ((x - ax) * dx + (z - az) * dz) / l2;
        if ((tr < 0 && k === 0) || (tr > 1 && k === pr.n - 2)) continue; // a pista acaba na ponta (sem tampa redonda)
        const t = tr < 0 ? 0 : tr > 1 ? 1 : tr, d = Math.hypot(x - ax - dx * t, z - az - dz * t), hw = (o.w / 2) * pr.SC[k];
        if (d >= hw + pad || Math.abs(pr.HS[k] + (pr.HS[k + 1] - pr.HS[k]) * t - y) >= 1) continue;
        const dot = (sdx * dx + sdz * dz) / (sl * Math.sqrt(l2));
        if (Math.abs(dot) <= 0.866) return 2;
        if (d >= hw - 0.1) continue;
        if (beats(o, me)) return 2;
        res = 1; if (dot * flow(o) * flow(me) < 0) opp = true;
      }
      return res;
    };
    // PROIBIDO ESTACIONAR (E3, C1): metro a metro, em cada lado de cada via com faixa de estacionamento, se ali
    // pode parar um carro. Uma regra só para as vagas (VAGAS NA RUA, abaixo) e para a LPP (markings): proibido
    // onde a faixa não é rente ao chão nem de seção cheia, onde a calçada não comporta a faixa (C1), sobre outra
    // pista do mesmo nível ou a de serviço (guia rebaixada, CTB art. 181, IX), no canto de um cruzamento, e a menos
    // de 5 m, ao longo da via, da pista que cruza (CTB art. 181, I). Ponto de ônibus (C3) é à parte: tem a MVE.
    // noPark.get(ln) = { s0, sides: [lado +, lado −] }, Uint8Array por metro desde s0 (1 = proibido).
    const noPark = new Map(), NPM = 12, NPZ = E * m + NPM; // só no bloco e 12 m além (vaga + folga + os 5 m)
    for (const pr of near) {
      const { ln, X, Z, SS, HS, SF, PF, LF, n } = pr, pk = ln.pk || 0;
      if (!pk || ln.kind || ln.st.rail || n < 2) continue;
      let np = noPark.get(ln);
      if (!np) {
        const s0 = Math.floor(ln.pts[0][3]), len = Math.ceil(ln.pts[ln.pts.length - 1][3]) - s0 + 1;
        noPark.set(ln, (np = { s0, sides: [new Uint8Array(len), new Uint8Array(len)] }));
      }
      const half = ln.w / 2, L = np.sides[0].length;
      for (const [si, sg] of [[0, 1], [1, -1]]) {
        const o = sg * (half - pk / 2), bad = new Uint8Array(L), cross = new Uint8Array(L), seen = new Uint8Array(L);
        let k = 0;
        for (let i = Math.max(0, Math.ceil(SS[0]) - np.s0); i < L && np.s0 + i <= SS[n - 1]; i++) {
          const s = np.s0 + i;
          while (k < n - 2 && SS[k + 1] < s) k++;
          const l = Math.max(1e-3, SS[k + 1] - SS[k]), t = Math.min(1, Math.max(0, (s - SS[k]) / l));
          const dx = X[k + 1] - X[k], dz = Z[k + 1] - Z[k], dl = Math.hypot(dx, dz) || 1;
          const x = X[k] + dx * t - (dz / dl) * o, z = Z[k] + dz * t + (dx / dl) * o, y = HS[k] + (HS[k + 1] - HS[k]) * t;
          if (x < -NPM || z < -NPM || x > NPZ || z > NPZ) continue;
          seen[i] = 1;
          if (Math.abs(LF[k]) >= 0.3 || Math.abs(LF[k + 1]) >= 0.3 || SF[k] < 0.97 || SF[k + 1] < 0.97 || PF[k] < 0.999 || PF[k + 1] < 0.999) bad[i] = 1;
          else { const v = nearDy(pr, x, z, y, 0, false); if ((v !== null && Math.abs(v) < 1.5) || inFillet(x, z)) bad[i] = 1; }
          if (cover(pr, k, x, z, y, 0) === 2) cross[i] = 1;
        }
        // a pista que cruza proíbe 5 m para cada lado dela
        const out = np.sides[si];
        for (let i = 0; i < L; i++) {
          if (!seen[i]) continue;
          let f = bad[i];
          for (let d = -5; d <= 5 && !f; d++) { const j = i + d; if (j >= 0 && j < L && seen[j] && cross[j]) f = 1; }
          if (f) out[i] = 1;
        }
      }
    }
    const forbid = (ln, sg, s) => {
      const np = noPark.get(ln);
      if (!np) return false;
      const a = np.sides[sg > 0 ? 0 : 1];
      return a[Math.min(a.length - 1, Math.max(0, Math.round(s) - np.s0))] === 1;
    };
    for (const pr of preps) {
      const { ln, X, Z, SS, HS, SC, PF, n, ex, ez, yAt } = pr, st = ln.st, half = ln.w / 2;
      if (!ex) continue;
      const om = (k, o) => o; // o leito não estreita (C1): a pintura fica onde markings() a põe
      for (const mk of markings(ln)) {
        const c0 = col(mk.col);
        for (let k = 0; k < n - 1; k++) {
          const s0 = SS[k], s1 = SS[k + 1];
          if (s1 - s0 < 1e-3) continue;
          if (mk.park && (Math.min(PF[k], PF[k + 1]) >= 0.999) !== (mk.park > 0)) continue; // pontilhada só com a faixa
          const at = (t, o) => [ex(k, o) + (ex(k + 1, o) - ex(k, o)) * t, yAt(k, o) + (yAt(k + 1, o) - yAt(k, o)) * t + mk.dy, ez(k, o) + (ez(k + 1, o) - ez(k, o)) * t];
          const atm = (t, o) => { const a = om(k, o), b = om(k + 1, o); return [ex(k, a) + (ex(k + 1, b) - ex(k, a)) * t, yAt(k, a) + (yAt(k + 1, b) - yAt(k, a)) * t + mk.dy, ez(k, a) + (ez(k + 1, b) - ez(k, a)) * t]; };
          for (const [a, b] of intervals(s0, s1, mk.dash)) {
            const ns = Math.max(1, Math.ceil((b - a) / (mk.all ? 2 : 1)));
            for (let i = 0; i < ns; i++) {
              const ta = (a + ((b - a) * i) / ns - s0) / (s1 - s0), tb = (a + ((b - a) * (i + 1)) / ns - s0) / (s1 - s0), tm = (ta + tb) / 2;
              let cl = c0;
              if (mk.lpp) {
                const sm = s0 + (s1 - s0) * tm;
                if (!forbid(ln, mk.lpp, sm) || (ln.bus && ln.bus.some(([b0, b1, bs]) => bs === mk.lpp && sm > b0 && sm < b1))) continue;
              }
              if (!mk.all) {
                const c = atm(tm, mk.off), y = c[1] - mk.dy;
                if (cover(pr, k, c[0], c[2], y, 1.2) === 2) continue;
                if (mk.edge) {
                  const e = at(tm, mk.edge * (half + EDGE)), ro = cover(pr, k, e[0], e[2], y, 0);
                  if (ro === 2) continue;
                  const f = at(tm, mk.edge * (half + 0.5)); if (inFillet(f[0], f[2])) continue; // ao lado de um canto não é borda
                  if (ro === 1 && !mk.lpp) { if (opp) cl = cY; else { const sm2 = s0 + (s1 - s0) * tm; if (((sm2 % 2) + 2) % 2 >= 1) continue; } }
                }
              }
              quad(rm, atm(ta, mk.off + mk.wd / 2), atm(tb, mk.off + mk.wd / 2), atm(tb, mk.off - mk.wd / 2), atm(ta, mk.off - mk.wd / 2), UP, cl);
            }
          }
        }
      }
      // C3: MVE do ponto de ônibus (amarela, 0,15 m): linha junto ao meio-fio, linha a MVE_W m dele e os fechamentos
      // a 45°, no lado do ponto, pelo pavimento real (a borda da seção SC); só no pavimento da própria via
      for (const [b0, b1, sg] of ln.bus || []) {
        if (b1 - b0 < 2 * MVE_W + 1) continue;
        const W = (s, c) => {
          if (s < SS[0] || s > SS[n - 1]) return null;
          let k = 0; while (k < n - 2 && SS[k + 1] < s) k++;
          const t = Math.min(1, Math.max(0, (s - SS[k]) / Math.max(1e-3, SS[k + 1] - SS[k]))), a = sg * (half - c / SC[k]), b = sg * (half - c / SC[k + 1]);
          const p = [ex(k, a) + (ex(k + 1, b) - ex(k, a)) * t, yAt(k, a) + (yAt(k + 1, b) - yAt(k, a)) * t, ez(k, a) + (ez(k + 1, b) - ez(k, a)) * t];
          return cover(pr, k, p[0], p[2], p[1], 0) === 2 ? null : (p[1] += 0.036, p);
        };
        const run = (sa, ca, sb, cb) => {
          const L = Math.hypot(sb - sa, cb - ca), ns = Math.max(1, Math.ceil(L)), us = (sb - sa) / L, uc = (cb - ca) / L, h = 0.075;
          for (let i = 0; i < ns; i++) {
            const s0 = sa + (sb - sa) * i / ns, c0 = ca + (cb - ca) * i / ns, s1 = sa + (sb - sa) * (i + 1) / ns, c1 = ca + (cb - ca) * (i + 1) / ns;
            const A = W(s0 - uc * h, c0 + us * h), B = W(s1 - uc * h, c1 + us * h), Cq = W(s1 + uc * h, c1 - us * h), D = W(s0 + uc * h, c0 - us * h);
            if (A && B && Cq && D) quad(rm, A, B, Cq, D, UP, cY);
          }
        };
        const ci = 0.2, co = MVE_W;
        run(b0, ci, b1, ci); run(b0 + co - ci, co, b1 - co + ci, co); run(b0, ci, b0 + co - ci, co); run(b1, ci, b1 - co + ci, co);
      }
      // P4: retenção só no braço de quem chega (mão direita) e que dá a preferência
      if (st.rail || ln.kind === 'tunnel') continue;
      const ow = flow(ln);
      for (const J of ln.jS) {
        if (!J[2]) continue;
        for (const dir of [1, -1]) { // 1: braço antes do nó (chega andando em +s); -1: braço depois (chega em -s)
          if (ow === -dir) continue; // mão única que sai do cruzamento
          const hi = ow ? half - 0.3 : dir > 0 ? half - 0.3 : -0.3, lo = ow ? -half + 0.3 : dir > 0 ? 0.3 : -half + 0.3;
          let seen = false, hit = null;
          for (let d = 0.5; d <= 30 && !hit; d += 0.5) {
            const s = J[0] - dir * d;
            if (s < SS[0] + 0.3 || s > SS[n - 1] - 0.3) { if (seen) break; continue; }
            let k = 0;
            while (k < n - 2 && SS[k + 1] < s) k++;
            const t = Math.min(1, Math.max(0, (s - SS[k]) / Math.max(1e-3, SS[k + 1] - SS[k]))), y = HS[k] + (HS[k + 1] - HS[k]) * t;
            const busy = [hi, (hi + lo) / 2, lo].some((o) => cover(pr, k, ex(k, o) + (ex(k + 1, o) - ex(k, o)) * t, ez(k, o) + (ez(k + 1, o) - ez(k, o)) * t, y, 1.2) === 2);
            if (busy) seen = true; else if (seen) hit = [k, s]; else break; // sem conflito já junto ao nó: não há o que reter
          }
          if (!hit) continue;
          const [k, s] = hit, sl = Math.max(1e-3, SS[k + 1] - SS[k]), ta = Math.min(1, Math.max(0, (s - 0.2 - SS[k]) / sl)), tb = Math.min(1, Math.max(0, (s + 0.2 - SS[k]) / sl));
          const at = (t, o) => [ex(k, o) + (ex(k + 1, o) - ex(k, o)) * t, yAt(k, o) + (yAt(k + 1, o) - yAt(k, o)) * t + 0.036, ez(k, o) + (ez(k + 1, o) - ez(k, o)) * t];
          quad(rm, at(ta, hi), at(tb, hi), at(tb, lo), at(ta, lo), UP, cW);
        }
      }
    }
    // VAGAS NA RUA (faixa de estacionamento, E1–E3), para a camada "Carros estacionados": uma vaga de PARK_L m a
    // cada PARK_L m da via, contadas do começo dela (o mesmo desenho nos blocos vizinhos); o bloco fica com as
    // que têm o centro nele. Vale para o que o ponto é no pavimento pronto, como a pintura:
    //  - a vaga inteira, com 1 m de folga, fora de trecho proibido (PROIBIDO ESTACIONAR, na sinalização: forbid);
    //  - nem na área do ponto de ônibus do seu lado (C3).
    // O carro fica no meio da faixa, de frente para o sentido do trânsito daquele lado.
    if (env.curb) {
      const SZ = E * m, HL = PARK_L / 2, got = [], gg = new Map();
      const clash = (x, z) => {
        for (let j = Math.floor(z / 8) - 1; j <= Math.floor(z / 8) + 1; j++) for (let i = Math.floor(x / 8) - 1; i <= Math.floor(x / 8) + 1; i++)
          for (const q of gg.get(i * 8191 + j) || []) if (Math.hypot(q[0] - x, q[2] - z) < PARK_L - 0.6) return true;
        return false;
      };
      for (const pr of near) {
        const { ln, X, Z, SS, HS, n } = pr, pk = ln.pk || 0;
        if (!pk || ln.kind || ln.st.rail) continue;
        const half = ln.w / 2, ow = flow(ln);
        let k = 0;
        // ponto a `s` m do começo da via, a `o` m do eixo (+ = à direita de quem anda em +s)
        const pos = (s, o) => {
          while (k < n - 2 && SS[k + 1] < s) k++;
          while (k > 0 && SS[k] > s) k--;
          const l = Math.max(1e-3, SS[k + 1] - SS[k]), t = Math.min(1, Math.max(0, (s - SS[k]) / l));
          const dx = X[k + 1] - X[k], dz = Z[k + 1] - Z[k], dl = Math.hypot(dx, dz) || 1, tx = dx / dl, tz = dz / dl;
          return { x: X[k] + dx * t - tz * o, z: Z[k] + dz * t + tx * o, y: HS[k] + (HS[k + 1] - HS[k]) * t, tx, tz, g: (HS[k + 1] - HS[k]) / dl, k };
        };
        const i0 = Math.ceil((SS[0] + HL + 0.5) / PARK_L - 0.5), i1 = Math.floor((SS[n - 1] - HL - 0.5) / PARK_L - 0.5);
        for (const sg of [1, -1]) {
          const o = sg * (half - pk / 2);
          const dir = ow ? ow : sg; // mão inglesa não existe aqui: do lado +o o trânsito vai em +s
          for (let i = i0; i <= i1; i++) {
            const sc = (i + 0.5) * PARK_L, c = pos(sc, o);
            if (c.x < 0 || c.x >= SZ || c.z < 0 || c.z >= SZ) continue;
            if (ln.bus && ln.bus.some(([b0, b1, bs]) => bs === sg && sc + HL > b0 && sc - HL < b1)) continue; // C3: área do ponto de ônibus
            let ok = true; // a vaga inteira, com 1 m de folga, em trecho onde se pode estacionar
            for (let s = Math.ceil(sc - HL - 1); s <= sc + HL + 1 && ok; s++) if (forbid(ln, sg, s)) ok = false;
            if (!ok || clash(c.x, c.z)) continue;
            const pa = paveAt(c.x, c.z, c.y, 0.8), y = pa < Infinity ? pa : c.y;
            const nl = Math.hypot(c.g, 1);
            const v = [c.x, y, c.z, Math.atan2(c.tx * dir, c.tz * dir), (-c.g * c.tx) / nl, (-c.g * c.tz) / nl], gk = Math.floor(c.x / 8) * 8191 + Math.floor(c.z / 8);
            got.push(v); let gl = gg.get(gk); if (!gl) gg.set(gk, gl = []); gl.push(v);
          }
        }
      }
      curb = got.flat();
    }
  }
  return { holes, blocks, curb, pave, net: env.net ? packNet(preps, fillets) : null };
}

// triângulos de piso (virados para cima) de rm.i[i0, i1), fora dos trechos `skip` ([de, até) aos pares):
// [ax, az, bx, bz, cx, cz, y médio] por triângulo, em metros do bloco
function paveOf(rm, i0, i1, skip) {
  const P = rm.p, I = rm.i, out = [];
  let s = 0;
  for (let t = i0; t < i1; t += 3) {
    while (s < skip.length && skip[s + 1] <= t) s += 2;
    if (s < skip.length && t >= skip[s]) continue;
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (ny <= 0.7 * Math.hypot(nx, ny, nz)) continue; // parede, mureta, teto de túnel
    out.push(P[a], P[a + 2], P[b], P[b + 2], P[c], P[c + 2], (P[a + 1] + P[b + 1] + P[c + 1]) / 3);
  }
  return new Float32Array(out);
}

// Camada "Vida" (life/life.js): os eixos das vias deste bloco, em metros do bloco, com a cota final da pista.
// Por pedaço: [n, classe, faixas, largura da faixa, largura, mão (1/-1/0), obra (0 chão, 1 ponte, 2 túnel), alça],
// depois n × [x, y, z, seção, leito, caimento +, caimento −]. `seção` é a fração da largura nominal que a pista TEM naquele ponto (a seção
// encolhe onde duas pistas não cabem lado a lado, regra 6 do modelo): as faixas do trânsito encolhem junto —
// quem anda numa faixa de 3,2 m sobre um asfalto que ali só tem 9 m anda com a roda fora da pista. `leito` = a fração
// que o ASFALTO tem ali (SC: menor que `seção` onde a faixa de estacionamento some, C1) — é até onde vai a pintura
// transversal (faixa de pedestres), que não pode passar para a calçada.
// Classe 20 = ponto de ônibus (1 ponto), classe 21 = as duas tangências do arco de meio-fio de uma esquina.
// `caimento ±` = DP/DM: quanto a borda esquerda (+normal) / direita do asfalto está acima do eixo — a seção é a reta
// do eixo a cada borda (yAt), e a pintura transversal acompanha essa superfície.
const NET_CLS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'busway', 'service', 'track', 'pedestrian'];
function packNet(preps, fillets = []) {
  const out = [];
  for (const pr of preps) {
    const ln = pr.ln;
    if (ln.st.rail) { // trilho (só o de superfície ou elevado chega aqui): 10 trem, 11 metrô, 12 bonde/VLT; pátios e desvios ficam fora
      if (ln.p.service || pr.n < 2) continue;
      const sub = ln.p.subclass, rc = ln.p.class !== 'transit' ? 10 : sub === 'tram' || sub === 'light_rail' ? 12 : 11;
      out.push(pr.n, rc, 1, ln.w, ln.w, 0, ln.kind === 'bridge' ? 1 : 0, 0);
      for (let k = 0; k < pr.n; k++) out.push(pr.X[k], pr.HS[k], pr.Z[k], 1, 1, 0, 0);
      continue;
    }
    const c = NET_CLS.indexOf(ln.key);
    if (c < 0) continue;
    const ow = ln.p.oneway === 1 || ln.p.oneway === -1 ? ln.p.oneway : 0;
    out.push(pr.n, c, ln.lanes || 1, ln.lw || ln.w, ln.w, ow, ln.kind === 'bridge' ? 1 : ln.kind === 'tunnel' ? 2 : 0, ln.p.ramp ? 1 : 0);
    for (let k = 0; k < pr.n; k++) out.push(pr.X[k], pr.HS[k], pr.Z[k], pr.SF[k] || 1, pr.SC[k] || 1, pr.DP ? pr.DP[k] : 0, pr.DM ? pr.DM[k] : 0);
  }
  // fim dos arcos de meio-fio das esquinas (classe 21, 2 pontos: as tangências nos dois braços): a pintura
  // transversal e os postes do cruzamento ficam na parte RETA da borda, depois deles (life/net.js)
  for (const f of fillets) out.push(2, 21, 0, 0, 0, 0, 0, 0, f[2], 0, f[3], 1, 1, 0, 0, f[4], 0, f[5], 1, 1, 0, 0);
  return new Float32Array(out);
}

// trechos pintados de [s0,s1]: tracejado por comprimento global (o corte nos cruzamentos vem do pavimento, P1)
function intervals(s0, s1, dash) {
  if (!dash) return [[s0, s1]];
  const out = [], [on, per] = dash;
  let t = s0;
  while (t < s1) {
    const ph = ((t % per) + per) % per;
    if (ph < on) { const b = Math.min(s1, t + (on - ph)); if (b - t > 0.05) out.push([t, b]); t = b + 1e-6; } else t += per - ph;
  }
  return out;
}
