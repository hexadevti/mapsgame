#!/usr/bin/env node
// VALIDAÇÃO PELA TRAJETÓRIA DOS VEÍCULOS — o trânsito como instrumento de medida da pista.
//
//   node tools/validate/traffic.mjs --spot lat,lng [--spot ...] [--near lat,lng[,raio m]] [--detail] [--left]
//   node tools/validate/traffic.mjs --city "São Paulo" --radius 2
//
// Um veículo do jogo não tem volante: ele anda sobre o EIXO que o motor de vias entrega (roads.js → packNet),
// deslocado para a faixa, e atravessa os nós por uma curva entre a faixa de chegada e a de saída. Se a pista
// construída tem defeito (eixos que não se encontram alinhados, pista que muda de largura de um trecho para o
// outro, emenda de viaduto fora de cota), o veículo "desvia". Aqui a mesma rede (life/net.js: grafo, faixas,
// movimentos e curva de cruzamento — o MESMO código do jogo) é montada sobre tiles reais e TODO movimento
// possível é percorrido, faixa por faixa, medindo o que um motorista sentiria:
//
//   T1 guinada ............. aceleração lateral (v²·curvatura, janela de 6 m) na velocidade em que o jogo anda ali
//   T2 desvio em reta ...... num movimento "em frente", quanto o veículo sai da reta entre 15 m antes e 15 m
//                            depois do nó (a pista seguinte não está no prolongamento da faixa)
//   T3 roda fora da pista .. piso da malha sob as 4 rodas: falta de piso ou degrau entre roda e eixo
//   T4 salto vertical ...... a cota do caminho x o piso da malha, e quebra de rampa ao atravessar o nó
//
// Cada achado traz a CAUSA medida no modelo (ângulo entre os eixos no nó, salto lateral entre as faixas,
// larguras e nº de faixas dos dois trechos): é isso que aponta o que corrigir em roads.js.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, net as netStat } from './env.mjs';
import { loadModel, buildChunk, mercX, mercY, lngOf, latOf, MZ, F } from './tile.mjs';
import { Soup } from './soup.mjs';
import { Net, sample, laneOffset, movements, junctionCurve, exitLane, BUSWAY } from '../../src/life/net.js';
import { CITIES } from '../../src/cities.js';

const STEP = 0.5, LEAD = 60;                      // m entre amostras; m percorridos antes e depois do nó
const A_WARN = 3.0, A_ERR = 5.0;                  // m/s²: conforto de projeto ~ 0,2–0,3 g; acima de 0,5 g ninguém faz
const DEV_WARN = 0.6, DEV_ERR = 1.2;              // m fora da reta num movimento em frente
const WHEEL_STEP = 0.25, FLOAT = 0.2;             // m: degrau sob a roda; caminho descolado do piso
const KMH = [90, 70, 50, 50, 40, 30, 50];         // velocidade por classe (como life.js para o Brasil)
const MS = KMH.map((x) => x / 3.6);
const CLS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'busway'];
const CAR = { L: 4.5, W: 1.78 };

const args = process.argv.slice(2), opt = { spots: [], radius: 1, side: 1, out: path.join(ROOT, 'tools', 'validate', 'out') };
for (let i = 0; i < args.length; i++) {
  const a = args[i], v = () => args[++i], ll = () => { const p = v().split(',').map(Number); return { lat: p[0], lng: p[1], r: p[2] }; };
  if (a === '--spot') opt.spots.push(ll()); else if (a === '--near') opt.near = ll(); else if (a === '--city') opt.city = v(); else if (a === '--radius') opt.radius = +v();
  else if (a === '--detail') opt.detail = true; else if (a === '--left') opt.side = -1; else if (a === '--offline') netStat.offline = true; else if (a === '--out') opt.out = path.resolve(v());
  else { console.error(`opção desconhecida: ${a}`); process.exit(2); }
}
if (opt.near && !opt.spots.length) opt.spots.push(opt.near);
const N14 = 2 ** MZ, tiles = [];
if (opt.spots.length) { const seen = new Set(); for (const s of opt.spots) { const t = [Math.floor(mercX(s.lng) * N14), Math.floor(mercY(s.lat) * N14)]; if (!seen.has(t.join())) { seen.add(t.join()); tiles.push(t); } } }
else {
  const city = CITIES.find((c) => c.name.toLowerCase() === (opt.city || 'São Paulo').toLowerCase());
  if (!city) { console.error(`cidade não encontrada: ${opt.city}`); process.exit(2); }
  const KM = 40075016.686 * Math.cos(city.lat * Math.PI / 180), r = opt.radius * 1000 / KM * N14, cx = mercX(city.lng) * N14, cy = mercY(city.lat) * N14;
  for (let y = Math.floor(cy - r); y <= Math.floor(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.floor(cx + r); x++) if (Math.hypot(Math.max(x - cx, 0, cx - x - 1), Math.max(y - cy, 0, cy - y - 1)) <= r) tiles.push([x, y]);
}

const findings = [], totals = { tiles: 0, moves: 0, km: 0, nodes: 0 };
const deg = (r) => r * 180 / Math.PI;

async function runTile(tx, ty) {
  const t = await loadModel(tx, ty);
  if (!t.model) return;
  const { side, S } = t;
  const pos = (x, z) => ({ lat: +latOf((ty + z / side) / N14).toFixed(6), lng: +lngOf((tx + x / side) / N14).toFixed(6) });
  const near = opt.near ? { x: (mercX(opt.near.lng) * N14 - tx) * side, z: (mercY(opt.near.lat) * N14 - ty) * side, r: opt.near.r || 40 } : null;
  if (near && (near.x < -near.r || near.z < -near.r || near.x > side + near.r || near.z > side + near.r)) return;

  // ---- malha (piso) e rede de trânsito do tile, pelos mesmos caminhos do jogo
  const soup = new Soup(side), visible = [];
  for (let j = 0; j < F; j++) for (let i = 0; i < F; i++) {
    if (near && (Math.abs((i + 0.5) * S - near.x) > S / 2 + near.r + LEAD + 20 || Math.abs((j + 0.5) * S - near.z) > S / 2 + near.r + LEAD + 20)) continue;
    const c = await buildChunk(t, i, j), p = c.rm.p, ix = c.rm.i, pt = c.rm.paint;
    for (let a = 0; a < ix.length; a += 3) {
      const A = ix[a], B = ix[a + 1], C = ix[a + 2];
      if (pt[A] && pt[B] && pt[C]) continue;
      soup.add(p[A * 3] + c.ox, p[A * 3 + 1], p[A * 3 + 2] + c.oz, p[B * 3] + c.ox, p[B * 3 + 1], p[B * 3 + 2] + c.oz, p[C * 3] + c.ox, p[C * 3 + 1], p[C * 3 + 2] + c.oz, 0);
    }
    if (c.net?.length) visible.push({ z: 16, key: `${i}/${j}`, net: c.net, box: { x0: c.ox, z0: c.oz, S } });
  }
  const net = new Net();
  net.sync({ visible }, opt.side);
  totals.nodes += net.nodes.length;

  // ---- caminho de um veículo: trecho e (sentido dir, faixa lane) → movimento mv → trecho f
  const ag = { k: 0 };
  const drive = (e, dir, lane, mv) => {
    const en = dir > 0 ? e.enb : e.ena, f = mv.en.edge, fdir = mv.en.end === 0 ? 1 : -1;
    const fl = exitLane(e, lane, mv, opt.side);
    const off = laneOffset(e, lane, false, 0, opt.side), o3 = laneOffset(f, fl, false, 0, opt.side);
    const cv = junctionCurve(e, dir, en, f, fdir, mv.en, off, 0, o3, mv.ra, mv.rb);
    const turn = Math.acos(Math.min(1, Math.max(-1, mv.cs)));
    const vE = KMH[e.cls] / 3.6 * (e.ramp ? Math.min(1, 12.5 / (KMH[e.cls] / 3.6)) : 1), vF = KMH[f.cls] / 3.6 * (f.ramp ? Math.min(1, 12.5 / (KMH[f.cls] / 3.6)) : 1);
    const P = [];
    const put = (g, gd, s, o) => { // s = distância andada no trecho g
      const p = sample(g, gd > 0 ? s : g.len - s, ag), tx = p.tx * gd, tz = p.tz * gd;
      let x = p.x - tz * o * p.sc, z = p.z + tx * o * p.sc, y = p.y, u = -1;
      if (g === e && g.len - s < cv.ra) u = (cv.ra - (g.len - s)) / cv.tot; else if (g === f && s < cv.tot - cv.ra) u = (cv.ra + s) / cv.tot;
      if (u >= 0 && u < 1) { const w = 1 - u, b0 = w * w * w, b1 = 3 * w * w * u, b2 = 3 * w * u * u, b3 = u * u * u; x = b0 * cv.x0 + b1 * cv.x1 + b2 * cv.x2 + b3 * cv.x3; z = b0 * cv.z0 + b1 * cv.z1 + b2 * cv.z2 + b3 * cv.z3; y = cv.y0 + (cv.y3 - cv.y0) * u; }
      const rem = g === e ? g.len - s : -s; // distância até o nó (negativa: já passou)
      // como o jogo: freia antes do trecho mais lento e da curva do nó, faz a curva na velocidade dela, acelera depois
      const vc = mv.vc, rb = cv.tot - cv.ra;
      const v = g === e ? Math.min(vE, Math.sqrt(vF * vF + 4 * rem), Math.sqrt(vc * vc + 3.2 * Math.max(0, rem - cv.ra))) : Math.min(vF, Math.sqrt(vE * vE + 4 * s), Math.sqrt(vc * vc + 4.8 * Math.max(0, s - rb)));
      const vl = p.vl, vg = g === e ? vE : vF;
      P.push({ x, y, z, rem, v: Math.min(v, vl), vl: vl / vg, ax: p.x, az: p.z, g });
    };
    ag.k = 0;
    for (let s = Math.max(0, e.len - LEAD); s < e.len; s += STEP) put(e, dir, s, off);
    ag.k = fdir > 0 ? 0 : f.n - 2;
    for (let s = 0; s <= Math.min(LEAD, f.len); s += STEP) put(f, fdir, s, o3);
    return { P, e, f, dir, fdir, lane, fl, off, o3, turn, mv, en, cv };
  };

  // ---- medidas sobre um caminho
  const measure = (d) => {
    const P = d.P, n = P.length, out = { aLat: 0, dev: 0, wheel: 0, float: 0, kink: 0, slow: 1 };
    for (const q of P) if (Math.abs(q.rem) <= 30 && q.vl < out.slow) { out.slow = q.vl; out.slowAt = q; }
    if (n < 8) return out;
    for (let i = 0; i < n; i++) { const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1; P[i].hx = (b.x - a.x) / l; P[i].hz = (b.z - a.z) / l; }
    // T1: mudança de rumo numa janela de 6 m (3 m para cada lado), só na vizinhança do nó (|rem| <= 30 m)
    const W = 6;
    for (let i = W; i < n - W; i++) {
      const q = P[i]; if (Math.abs(q.rem) > 30) continue;
      const a = P[i - W], b = P[i + W], cr = a.hx * b.hz - a.hz * b.hx, dt = Math.atan2(cr, a.hx * b.hx + a.hz * b.hz);
      let arc = 0; for (let j = i - W + 1; j <= i + W; j++) arc += Math.hypot(P[j].x - P[j - 1].x, P[j].z - P[j - 1].z);
      const al = q.v * q.v * Math.abs(dt) / Math.max(arc, 1);
      if (al > out.aLat) { out.aLat = al; out.aAt = q; out.aTurn = deg(dt); }
    }
    // T2: desvio da reta num movimento em frente (15 m antes → 15 m depois)
    if (d.mv.ts === 0) {
      let ia = -1, ib = -1;
      for (let i = 0; i < n; i++) { if (ia < 0 && P[i].rem <= 15) ia = i; if (P[i].rem >= -15) ib = i; }
      if (ia >= 0 && ib > ia + 20 && P[ia].rem > 12 && P[ib].rem < -12) {
        const a = P[ia], b = P[ib], l = Math.hypot(b.x - a.x, b.z - a.z) || 1, nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l;
        // a reta de referência é a do RUMO de chegada e de saída (média): tira a curva suave legítima
        let mx = 0, mn = 0, at = null;
        for (let i = ia; i <= ib; i++) { const dd = (P[i].x - a.x) * nx + (P[i].z - a.z) * nz; if (dd > mx) { mx = dd; if (mx > -mn) at = P[i]; } if (dd < mn) { mn = dd; if (-mn > mx) at = P[i]; } }
        // curva de raio constante entre a e b dá flecha de um lado só; "desvio" é ir para um lado e voltar (S), ou flecha
        // muito maior que a que a mudança de rumo explica
        const turn = Math.abs(Math.atan2(a.hx * b.hz - a.hz * b.hx, a.hx * b.hx + a.hz * b.hz)), sag = l * Math.tan(turn / 4) / 2 + 0.05;
        out.dev = Math.max(Math.min(mx, -mn) * 2, Math.max(mx, -mn) - sag * 1.5);
        out.devAt = at; out.devS = [mn, mx];
      }
    }
    // T3 / T4: piso sob o eixo do veículo e sob as rodas
    let prevG = null;
    for (let i = 0; i < n; i++) {
      const q = P[i]; if (Math.abs(q.rem) > 30) continue;
      const fy = soup.floorAt(q.x, q.z, q.y);
      if (fy === fy && Math.abs(fy - q.y) > out.float) { out.float = Math.abs(fy - q.y); out.floatAt = q; }
      if (q.x < 12 || q.z < 12 || q.x > side - 12 || q.z > side - 12) continue;    // na divisa do tile o piso do vizinho não está aqui (a pista que sai do tile termina em corte oblíquo até ~meia largura antes)
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        // a roda é comparada com o EIXO DO VEÍCULO NA MESMA ESTAÇÃO (o ponto do eixo ao lado dela), não com o centro:
        // em ladeira a roda da frente fica acima do centro só pela rampa, e isso não é degrau
        const lo = sz * (CAR.L / 2 - 0.8), ax = q.x + q.hx * lo, az = q.z + q.hz * lo, wx = ax - q.hz * sx * CAR.W / 2, wz = az + q.hx * sx * CAR.W / 2;
        const y0 = fy === fy ? fy : q.y, ay = soup.floorAt(ax, az, y0), yr = ay === ay ? ay : y0;
        const wy = soup.floorAt(wx, wz, yr), dy = wy === wy ? Math.abs(wy - yr) : 9;
        if (dy > WHEEL_STEP + 0.08 * CAR.W && dy > out.wheel) { out.wheel = dy; out.wheelAt = q; }
      }
      // quebra de rampa do CAMINHO (cota do eixo que o veículo segue), janelas de 4 m
      if (i >= 8 && i < n - 8) { const k = Math.abs(P[i + 8].y - 2 * q.y + P[i - 8].y) / 4; if (k > out.kink) { out.kink = k; out.kinkAt = q; } }
      prevG = q.g;
    }
    return out;
  };

  // ---- causa no modelo: como os dois eixos se encontram no nó
  const cause = (d) => {
    const { e, f, dir, fdir, en, mv } = d, n = dir > 0 ? e.nb : e.na;
    // rumo de cada eixo medido FORA da zona do nó (entre 6 e 14 m)
    const hd = (g, gd, s0, s1) => { const a = { ...sample(g, gd > 0 ? s0 : g.len - s0, ag) }, b = sample(g, gd > 0 ? s1 : g.len - s1, ag), l = Math.hypot(b.x - a.x, b.z - a.z) || 1; return [(b.x - a.x) / l, (b.z - a.z) / l, a, { x: b.x, z: b.z }]; };
    const A = hd(e, dir, Math.max(0, e.len - 14), Math.max(0, e.len - 6)), B = hd(f, fdir, Math.min(6, f.len), Math.min(14, f.len));
    const ang = deg(Math.atan2(A[0] * B[1] - A[1] * B[0], A[0] * B[0] + A[1] * B[1]));
    // prolongando a faixa de chegada em linha reta até 10 m depois do nó: a que distância lateral fica da faixa de saída?
    const pa = A[3], ex = pa.x - A[1] * d.off + A[0] * 16, ez = pa.z + A[0] * d.off + A[1] * 16;
    const pb = sample(f, fdir > 0 ? Math.min(10, f.len) : f.len - Math.min(10, f.len), ag), bx = pb.x - pb.tz * fdir * d.o3, bz = pb.z + pb.tx * fdir * d.o3;
    const jump = (bx - ex) * -A[1] + (bz - ez) * A[0];
    const dsc = (g) => `${CLS[g.cls] || g.cls}${g.kind === 1 ? '/viaduto' : g.kind === 2 ? '/túnel' : ''}${g.ramp ? '/alça' : ''} ${g.ow ? 'mão única' : 'mão dupla'} ${g.lanes}fx×${g.lw.toFixed(1)} larg ${g.w.toFixed(1)}`;
    const why = [];
    if (mv.ts === 0 && Math.abs(jump) > 0.5) {
      if (e.ow !== f.ow && !!e.ow !== !!f.ow) why.push('mão dupla ↔ mão única: o eixo de uma é o meio da pista, o da outra é a divisa entre os sentidos');
      else if (e.nd !== f.nd) why.push(`nº de faixas muda (${e.nd} → ${f.nd}) com os eixos alinhados: as faixas não se correspondem`);
      else if (Math.abs(e.lw - f.lw) > 0.2) why.push(`largura da faixa muda (${e.lw.toFixed(1)} → ${f.lw.toFixed(1)} m)`);
      else why.push('os eixos não estão no prolongamento um do outro');
    }
    if (mv.ts === 0 && Math.abs(ang) > 8) why.push(`eixos fazem ${ang.toFixed(0)}° no nó sem curva de concordância`);
    return { node: n, ang, jump, txt: `${dsc(e)} (fx ${d.lane}) → ${dsc(f)} (fx ${d.fl}); nó com ${n.e.length} braços; eixos ${ang.toFixed(1)}°, faixa de saída a ${jump.toFixed(2)} m do prolongamento`, why };
  };

  const add = (type, sev, q, d, val, note) => { const c = cause(d); findings.push({ type, sev, ...pos(q.x, q.z), x: +q.x.toFixed(1), z: +q.z.toFixed(1), tile: `${tx}/${ty}`, d: +val.toFixed(3), note, move: c.txt, why: c.why, node: pos(c.node.x, c.node.z), n: 1, geo: { el: +d.e.len.toFixed(1), fl: +d.f.len.toFixed(1), ra: +d.cv.ra.toFixed(1), rb: +(d.cv.tot - d.cv.ra).toFixed(1), turn: Math.round(deg(d.turn)), ts: d.mv.ts, inner: d.mv.inner, arms: c.node.e.length, chord: +Math.hypot(d.cv.x3 - d.cv.x0, d.cv.z3 - d.cv.z0).toFixed(1), rem: +q.rem.toFixed(1), eo: d.e.ow, fo: d.f.ow, ec: d.e.cls, fc: d.f.cls, er: !!d.e.ramp, fr: !!d.f.ramp, ek: d.e.kind, fk: d.f.kind, nx: +c.node.x.toFixed(1), nz: +c.node.z.toFixed(1) } }); };

  // ---- todos os movimentos de todos os nós
  for (const e of net.edges) {
    if (e.cls > BUSWAY || e.dead) continue;
    for (const dir of e.ow ? [e.ow] : [1, -1]) {
      const n = dir > 0 ? e.nb : e.na;
      if (near && Math.hypot(n.x - near.x, n.z - near.z) > near.r) continue;
      if (n.x < 1 || n.z < 1 || n.x > side - 1 || n.z > side - 1) continue;         // nó na divisa do tile: o outro lado não está aqui
      for (const mv of movements(e, dir, opt.side, MS)) {
        if (mv.en.edge.cls > BUSWAY) continue;
        for (let lane = 0; lane < e.nd; lane++) {
          if (mv.need >= 0 && lane !== mv.need) continue;
          const d = drive(e, dir, lane, mv), r = measure(d);
          totals.moves++; totals.km += d.P.length * STEP / 1000;
          const mvN = mv.ts === 0 ? 'em frente' : mv.ts * opt.side > 0 ? 'conversão para fora' : 'conversão para dentro';
          if (opt.detail) { const c = cause(d); console.log(`\n${pos(c.node.x, c.node.z).lat},${pos(c.node.x, c.node.z).lng} [${c.node.x.toFixed(1)},${c.node.z.toFixed(1)}] ${mvN}: ${c.txt}\n   aLat ${r.aLat.toFixed(1)} m/s² (rumo ${(r.aTurn || 0).toFixed(1)}° em 6 m a ${((r.aAt?.v || 0) * 3.6).toFixed(0)} km/h) · desvio ${r.dev.toFixed(2)} m [${(r.devS || [0, 0]).map((v) => v.toFixed(2))}] · roda ${r.wheel.toFixed(2)} · piso ${r.float.toFixed(2)} · quebra ${(r.kink * 100).toFixed(1)} %${c.why.length ? '\n   causa: ' + c.why.join('; ') : ''}`); }
          if (mv.ts === 0 && r.dev > DEV_WARN) add('desvio em reta', r.dev > DEV_ERR ? 'erro' : 'aviso', r.devAt, d, r.dev, `sai ${r.dev.toFixed(2)} m da reta ao atravessar o nó`);
          if (r.aLat > A_WARN) add(mv.ts === 0 ? 'guinada em frente' : 'guinada na conversão', r.aLat > A_ERR ? 'erro' : 'aviso', r.aAt, d, r.aLat, `${r.aLat.toFixed(1)} m/s² (${(r.aLat / 9.81).toFixed(2)} g): rumo muda ${Math.abs(r.aTurn).toFixed(0)}° em 6 m a ${(r.aAt.v * 3.6).toFixed(0)} km/h`);
          if (r.slow < 0.5) add('curva fechada demais para a via', r.slow < 0.25 ? 'erro' : 'aviso', r.slowAt, d, 1 - r.slow, `o traçado só permite ${(r.slow * 100).toFixed(0)} % da velocidade da via (${(r.slow * KMH[r.slowAt.g.cls]).toFixed(0)} km/h)`);
          if (r.wheel > 0) add(r.wheel >= 9 ? 'roda fora da pista' : 'degrau sob a roda', 'erro', r.wheelAt, d, Math.min(r.wheel, 9), r.wheel >= 9 ? 'sem piso sob uma roda' : `${r.wheel.toFixed(2)} m entre a roda e o eixo do veículo`);
          if (r.float > FLOAT) add('veículo fora do piso', r.float > 0.5 ? 'erro' : 'aviso', r.floatAt, d, r.float, `caminho a ${r.float.toFixed(2)} m do piso da malha`);
          if (r.kink > 0.06) add('quebra de rampa no caminho', r.kink > 0.12 ? 'erro' : 'aviso', r.kinkAt, d, r.kink, `${(r.kink * 100).toFixed(1)} % em 8 m`);
        }
      }
    }
  }
  totals.tiles++;
}

const T0 = Date.now();
console.log(`Validação pela trajetória — ${tiles.length} tile(s) z${MZ}${opt.near ? `, perto de ${opt.near.lat},${opt.near.lng} (raio ${opt.near.r || 40} m)` : ''}`);
for (const [x, y] of tiles) { const t1 = Date.now(), f0 = findings.length; try { await runTile(x, y); console.log(`  tile ${x}/${y}: ${findings.length - f0} achados (${((Date.now() - t1) / 1000).toFixed(1)} s)`); } catch (e) { console.error(`  tile ${x}/${y}: FALHOU — ${e.stack || e}`); } }

// achados repetidos (mesmo tipo a menos de 10 m: outras faixas e movimentos do mesmo nó): fica o pior
const uniq = [];
for (const f of findings.sort((a, b) => (a.sev === b.sev ? b.d - a.d : a.sev === 'erro' ? -1 : 1))) {
  const dup = uniq.find((o) => o.type === f.type && o.tile === f.tile && Math.hypot(o.x - f.x, o.z - f.z) < 10);
  if (dup) dup.n++; else uniq.push(f);
}
const byType = new Map();
for (const f of uniq) { let o = byType.get(f.type); if (!o) byType.set(f.type, o = { n: 0, erro: 0, max: 0 }); o.n++; if (f.sev === 'erro') o.erro++; o.max = Math.max(o.max, f.d); }
const byWhy = new Map();
for (const f of uniq) for (const w of f.why.length ? f.why : ['(sem causa geométrica no nó: ver o movimento)']) { const k = w.replace(/[\d.,]+/g, '#'); byWhy.set(k, (byWhy.get(k) || 0) + 1); }
const link = (p) => `http://localhost:5174/?lat=${p.lat}&lng=${p.lng}`;
console.log(`\n${totals.tiles} tile(s), ${totals.nodes} nós, ${totals.moves} movimentos percorridos (${totals.km.toFixed(1)} km) — ${uniq.filter((f) => f.sev === 'erro').length} erros, ${uniq.filter((f) => f.sev === 'aviso').length} avisos (${((Date.now() - T0) / 1000).toFixed(0)} s)`);
console.log('\nPor tipo:'); for (const [t, o] of [...byType].sort((a, b) => b[1].erro - a[1].erro || b[1].n - a[1].n)) console.log(`  ${String(o.n).padStart(5)}  ${t}  (${o.erro} erros, pior ${o.max.toFixed(2)})`);
console.log('\nPor causa:'); for (const [w, c] of [...byWhy].sort((a, b) => b[1] - a[1])) console.log(`  ${String(c).padStart(5)}  ${w}`);
console.log('\nPiores:');
for (const f of uniq.slice(0, opt.near ? 40 : 25)) console.log(`  [${f.sev}] ${f.type}: ${f.note}${f.n > 1 ? ` (${f.n}×)` : ''}\n      ${f.move}${f.why.length ? '\n      causa: ' + f.why.join('; ') : ''}\n      ${link(f)}  (tile ${f.tile} @ ${f.x},${f.z})`);
if (!opt.near) {
  fs.mkdirSync(opt.out, { recursive: true });
  const file = path.join(opt.out, 'trafego.json');
  fs.writeFileSync(file, JSON.stringify({ totals, findings: uniq }, null, 1));
  console.log(`\nDados: ${file}`);
}
process.exit(0);
