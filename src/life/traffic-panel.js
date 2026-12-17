// Painel de controle do trânsito: mostra o que a simulação (life.js) está fazendo e deixa mudar os parâmetros
// dela com tudo rodando. A lista de parâmetros vem de life.js (trafficDefs); aqui é só a tela.

import { trafficDefs, trafficParams, setTraffic, resetTraffic, respawnTraffic, trafficStats, trafficSelected } from './life.js';

// ---- legenda da depuração: os mesmos símbolos e cores desenhados por cima do 3D (engine/worker.js, life/sim.js, life/life.js)
const svg = (inner) => `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">${inner}</svg>`;
const ngon = (n, r, a0, fill, cx = 10, cy = 10) => `<polygon fill="${fill}" points="${Array.from({ length: n }, (_, i) => { const a = a0 + (i / n) * Math.PI * 2; return (cx + Math.cos(a) * r).toFixed(1) + ',' + (cy + Math.sin(a) * r).toFixed(1); }).join(' ')}"/>`;
const S = {
  line: (c) => svg(`<rect x="1" y="8" width="18" height="4" rx="1" fill="${c}"/>`),
  vertex: svg('<rect x="1" y="9" width="18" height="2" fill="#ccc"/><rect x="6.5" y="6.5" width="7" height="7" fill="#101010" stroke="#888" stroke-width="0.6"/>'),
  oneway: svg('<rect x="1" y="9" width="18" height="2" fill="#ccc"/><polygon fill="#ccc" points="15,10 7,5 7,15"/>'),
  sig: (c, n) => svg(`<circle cx="10" cy="10" r="9" fill="#050505"/><circle cx="10" cy="10" r="6.8" fill="${c}"/>` + (n === 2 ? '<rect x="6.6" y="6" width="1.6" height="8" fill="#050505"/><rect x="11.8" y="6" width="1.6" height="8" fill="#050505"/>' : n === 1 ? '<rect x="9.2" y="6" width="1.6" height="8" fill="#050505"/>' : '')),
  bar: (c) => svg(`<rect x="2" y="7" width="16" height="6" fill="${c}"/>`),
  stop: svg(ngon(8, 9.5, Math.PI / 8, '#fff') + ngon(8, 7.8, Math.PI / 8, '#e60808') + '<rect x="5.5" y="9" width="9" height="2" fill="#fff"/>'),
  yield: svg(ngon(3, 9.5, Math.PI / 2, '#e60808', 10, 8.5) + ngon(3, 5, Math.PI / 2, '#fff', 10, 8.5)),
  zebra: svg('<rect x="2.5" y="5.5" width="15" height="9" fill="none" stroke="#ff1acc" stroke-width="1.5"/>'),
  node: (c) => svg(`<circle cx="10" cy="10" r="6.5" fill="#050505"/><circle cx="10" cy="10" r="4.8" fill="${c}"/>`),
  group: svg('<line x1="2" y1="16" x2="10" y2="9" stroke="#00bfff" stroke-width="1.6"/><line x1="18" y1="16" x2="10" y2="9" stroke="#00bfff" stroke-width="1.6"/>' + ngon(4, 5, 0, '#00bfff', 10, 9)),
  path: (c, ac = c) => svg(`<rect x="1" y="8" width="18" height="4" fill="${c}"/><polygon fill="${ac}" points="16,10 9,4.5 9,15.5"/>`),
  wide: svg('<rect x="1" y="4" width="18" height="12" fill="#ffd90d"/><polygon fill="#0d0d0d" points="15,10 8,6 8,14"/>'),
  ring: svg('<circle cx="10" cy="10" r="7" fill="none" stroke="#fff" stroke-width="2"/>'),
};
const LEGEND = [
  ['Legenda · mapa das vias', [
    [S.line('#e02020'), 'expressa'], [S.line('#ff8c1a'), 'primária'], [S.line('#ffd21a'), 'secundária'], [S.line('#ffffff'), 'local'],
    [S.line('#9a9a9a'), 'serviço'], [S.line('#9a7a50'), 'caminho, trilha'], [S.line('#30d040'), 'alça'], [S.line('#ff30d0'), 'ponte, viaduto'],
    [S.line('#00c8ff'), 'túnel'], [S.line('#7030c0'), 'trilho'], [S.vertex, 'vértice do dado'], [S.oneway, 'mão única (rumo)']]],
  ['Legenda · trânsito', [
    [S.sig('#0dff26', 1) + S.sig('#ffcc00', 1) + S.sig('#ff0808', 1), 'semáforo agora · tempo da via principal'], [S.sig('#0dff26', 2), 'semáforo · tempo da transversal'],
    [S.bar('#0dff26'), 'linha de retenção, na cor do sinal'], [S.bar('#1a4dff'), 'trecho interno: passa sempre'],
    [S.stop, 'PARE'], [S.yield, 'dê a preferência (ponta para o cruzamento)'], [S.bar('#ffffff'), 'linha de retenção do PARE'], [S.zebra, 'faixa de pedestres'],
    [S.node('#00bfff'), 'cruzamento com semáforo'], [S.node('#ff7300'), 'cruzamento com PARE / preferência'], [S.node('#ffffff'), 'cruzamento sem controle'], [S.group, 'nós do mesmo semáforo']]],
  ['Legenda · clique (botão esquerdo)', [
    [S.path('#ff7300'), 'veículo: por onde já passou'], [S.path('#26ff4d'), 'veículo: caminho planejado'], [S.wide, 'placa / semáforo: via e sentido a que vale'], [S.ring, 'o veículo ou a placa escolhida']]],
];

const fmt = (d, v) => (d.unit === '×' ? `${v.toFixed(2)}×` : `${Number.isInteger(d.step) ? Math.round(v) : v.toFixed(1)}${d.unit}`);

/** Monta o painel dentro de `panel`; devolve { toggle }. `debug` = lista de { name, desc, get(), set(on) }: as camadas de depuração (mapa das vias, trânsito). */
export function initTrafficPanel(panel, debug = []) {
  panel.innerHTML = `<div class="lp-head"><strong>🚦 Controle de trânsito</strong><button type="button" data-close title="Fechar (T)">✕</button></div>
    <div class="tp-stats" data-stats></div><div class="tp-body"></div>`;
  const body = panel.querySelector('.tp-body'); // só os parâmetros rolam, em duas colunas (um grupo não se parte)
  const rows = new Map(); // id → atualiza o controle a partir do valor atual
  let group = null, sec = null;
  for (const d of trafficDefs) {
    if (d.group !== group) { group = d.group; sec = document.createElement('section'); sec.className = 'tp-sec'; sec.innerHTML = `<div class="lp-group">${group}</div>`; body.appendChild(sec); }
    const label = document.createElement('label');
    label.title = d.desc;
    if (d.type === 'bool') {
      label.innerHTML = `<input type="checkbox" /> <span>${d.name}<br><small>${d.desc}</small></span>`;
      const box = label.querySelector('input');
      box.addEventListener('change', () => { setTraffic(d.id, box.checked); box.blur(); sync(); });   // sync: as que dependem desta
      rows.set(d.id, () => { box.checked = trafficParams[d.id]; });
    } else {
      label.className = 'tp-row';
      label.innerHTML = `<span class="tp-name">${d.name}</span><output></output><input type="range" min="${d.min}" max="${d.max}" step="${d.step}" />`;
      const range = label.querySelector('input'), out = label.querySelector('output');
      const show = () => { out.textContent = fmt(d, trafficParams[d.id]); out.classList.toggle('tp-changed', trafficParams[d.id] !== d.def); };
      range.addEventListener('input', () => { setTraffic(d.id, parseFloat(range.value)); show(); });
      range.addEventListener('change', () => range.blur()); // devolve o teclado para a câmera
      label.addEventListener('dblclick', (e) => { e.preventDefault(); setTraffic(d.id, d.def); rows.get(d.id)(); }); // duplo clique: volta ao padrão
      rows.set(d.id, () => { range.value = trafficParams[d.id]; show(); });
    }
    const upd = rows.get(d.id), off = d.off, on = d.on && [].concat(d.on);
    if (off || on) rows.set(d.id, () => { upd(); label.classList.toggle('tp-off', !!(off && trafficParams[off])); label.classList.toggle('tp-hide', !!(on && !on.every((k) => trafficParams[k]))); });
    sec.appendChild(label);
  }
  if (debug.length) {
    sec = document.createElement('section'); sec.className = 'tp-sec'; sec.innerHTML = '<div class="lp-group">Depuração</div>';
    debug.forEach((dbg, i) => {
      const label = document.createElement('label');
      label.title = dbg.desc;
      label.innerHTML = `<input type="checkbox" /> <span>${dbg.name}<br><small>${dbg.short || dbg.desc}</small></span>`;
      const box = label.querySelector('input');
      box.addEventListener('change', () => { dbg.set(box.checked); box.blur(); });
      rows.set('#debug' + i, () => { box.checked = dbg.get(); });
      sec.appendChild(label);
    });
    body.appendChild(sec);
    for (const [title, items] of LEGEND) {
      sec = document.createElement('section'); sec.className = 'tp-sec tp-legend';
      sec.innerHTML = `<div class="lp-group">${title}</div>` + items.map(([sym, txt]) => `<div class="tp-leg"><span class="tp-sym">${sym}</span><span>${txt}</span></div>`).join('');
      body.appendChild(sec);
    }
  }
  panel.insertAdjacentHTML('beforeend', `<div class="tp-actions">
    <button type="button" data-respawn title="Tira todos os veículos e enche a rua de novo com os valores de agora (a frota só muda aos poucos sem isso)">Recriar veículos</button>
    <button type="button" data-reset title="Volta todos os valores ao padrão (duplo clique num controle volta só ele)">Restaurar padrões</button></div>`);
  const sync = () => { for (const f of rows.values()) f(); };
  sync();

  const stats = panel.querySelector('[data-stats]');
  const cell = (v, k) => `<div><b>${v}</b><span>${k}</span></div>`;
  // veículo escolhido com um clique (depuração ligada): o que ele é e o que o segura agora
  const KIND = { cars: 'carro', motos: 'moto', bus: 'ônibus', trucks: 'caminhão' }, BLK = { 0: 'livre', 1: 'veículo à frente', 2: 'veículo no trecho seguinte', 3: 'sinal fechado' };
  const SIGN = { stop: 'PARE', yield: 'Dê a preferência', speed: 'Velocidade máxima', sig: 'Semáforo' };
  const sel = () => { const v = trafficSelected(); if (v?.sign) return cell(SIGN[v.sign] + (v.sign === 'speed' ? ` ${v.limit} ${v.mph ? 'mph' : 'km/h'}` : v.sign === 'sig' ? ` (tempo ${v.ph + 1})` : ''),
    `placa escolhida: vale para o trecho em amarelo — ${Math.round(v.len)} m, ${v.lanes} faixa${v.lanes > 1 ? 's' : ''} no sentido, ${v.ow ? 'mão única' : 'mão dupla'}`); return v ? cell(`${KIND[v.kind] || v.kind} · ${Math.round(v.kmh)} km/h`, `escolhido: ${BLK[v.blk] ?? 'retido (' + v.blk + ')'}${v.wt > 1 ? ', parado há ' + Math.round(v.wt) + ' s' : ''} · ${v.ahead} trechos planejados${v.end ? ' (fim do caminho)' : ''}`) : ''; };
  const refresh = () => {
    const s = trafficStats();
    if (!s.on) { stats.innerHTML = '<p>Sem trânsito agora: ligue Carros, Motos, Ônibus ou Caminhões nas Camadas (e "Ruas realistas").</p>'; return; }
    const sp = s.mph ? `${Math.round(s.kmh / 1.609)} mph` : `${Math.round(s.kmh)} km/h`;
    stats.innerHTML = cell(`${s.count} / ${s.target}`, 'veículos / alvo') + cell(sp, 'velocidade média') + cell(`${s.stopped}`, `parados (${s.atSig} no sinal)`)
      + cell(`${s.by.cars} · ${s.by.motos} · ${s.by.bus} · ${s.by.trucks}`, 'carros · motos · ônibus · caminhões') + cell(`${s.signals}`, 'cruzamentos com semáforo') + cell(`${s.uturns ?? 0}`, 'retornos recusados') + cell(`${s.trains}`, s.rails ? 'trens e metrôs nos trilhos' : 'trens (sem trilho de superfície aqui)') + sel();+ cell(`${s.edges} / ${s.nodes}`, 'trechos / nós da rede');
  };
  let timer = 0;
  const setOpen = (open) => {
    panel.classList.toggle('hidden', !open);
    clearInterval(timer);
    if (open) { sync(); refresh(); timer = setInterval(refresh, 500); }
  };
  panel.querySelector('[data-close]').addEventListener('click', () => setOpen(false));
  panel.querySelector('[data-respawn]').addEventListener('click', (e) => { e.currentTarget.blur(); respawnTraffic(); });
  panel.querySelector('[data-reset]').addEventListener('click', (e) => { e.currentTarget.blur(); resetTraffic(); sync(); });
  return { toggle: () => setOpen(panel.classList.contains('hidden')), get open() { return !panel.classList.contains('hidden'); } };
}
