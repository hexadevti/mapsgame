// Painel de controle do trânsito: mostra o que a simulação (life.js) está fazendo e deixa mudar os parâmetros
// dela com tudo rodando. A lista de parâmetros vem de life.js (trafficDefs); aqui é só a tela.

import { trafficDefs, trafficParams, setTraffic, resetTraffic, respawnTraffic, trafficStats } from './life.js';

const fmt = (d, v) => (d.unit === '×' ? `${v.toFixed(2)}×` : `${Number.isInteger(d.step) ? Math.round(v) : v.toFixed(1)}${d.unit}`);

/** Monta o painel dentro de `panel`; devolve { toggle }. */
export function initTrafficPanel(panel) {
  panel.innerHTML = `<div class="lp-head"><strong>🚦 Controle de trânsito</strong><button type="button" data-close title="Fechar (T)">✕</button></div>
    <div class="tp-stats" data-stats></div>`;
  const rows = new Map(); // id → atualiza o controle a partir do valor atual
  let group = null;
  for (const d of trafficDefs) {
    if (d.group !== group) { group = d.group; panel.insertAdjacentHTML('beforeend', `<div class="lp-group">${group}</div>`); }
    const label = document.createElement('label');
    label.title = d.desc;
    if (d.type === 'bool') {
      label.innerHTML = `<input type="checkbox" /> <span>${d.name}<br><small>${d.desc}</small></span>`;
      const box = label.querySelector('input');
      box.addEventListener('change', () => { setTraffic(d.id, box.checked); box.blur(); });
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
    panel.appendChild(label);
  }
  panel.insertAdjacentHTML('beforeend', `<div class="tp-actions">
    <button type="button" data-respawn title="Tira todos os veículos e enche a rua de novo com os valores de agora (a frota só muda aos poucos sem isso)">Recriar veículos</button>
    <button type="button" data-reset title="Volta todos os valores ao padrão (duplo clique num controle volta só ele)">Restaurar padrões</button></div>`);
  const sync = () => { for (const f of rows.values()) f(); };
  sync();

  const stats = panel.querySelector('[data-stats]');
  const cell = (v, k) => `<div><b>${v}</b><span>${k}</span></div>`;
  const refresh = () => {
    const s = trafficStats();
    if (!s.on) { stats.innerHTML = '<p>Sem trânsito agora: ligue Carros, Motos, Ônibus ou Caminhões nas Camadas (e "Ruas realistas").</p>'; return; }
    const sp = s.mph ? `${Math.round(s.kmh / 1.609)} mph` : `${Math.round(s.kmh)} km/h`;
    stats.innerHTML = cell(`${s.count} / ${s.target}`, 'veículos / alvo') + cell(sp, 'velocidade média') + cell(`${s.stopped}`, `parados (${s.atSig} no sinal)`)
      + cell(`${s.by.cars} · ${s.by.motos} · ${s.by.bus} · ${s.by.trucks}`, 'carros · motos · ônibus · caminhões') + cell(`${s.signals}`, 'cruzamentos com semáforo') + cell(`${s.trains}`, s.rails ? 'trens e metrôs nos trilhos' : 'trens (sem trilho de superfície aqui)') + cell(`${s.edges} / ${s.nodes}`, 'trechos / nós da rede');
  };
  let timer = 0;
  const setOpen = (open) => {
    panel.classList.toggle('hidden', !open);
    clearInterval(timer);
    if (open) { refresh(); timer = setInterval(refresh, 500); }
  };
  panel.querySelector('[data-close]').addEventListener('click', () => setOpen(false));
  panel.querySelector('[data-respawn]').addEventListener('click', (e) => { e.currentTarget.blur(); respawnTraffic(); });
  panel.querySelector('[data-reset]').addEventListener('click', (e) => { e.currentTarget.blur(); resetTraffic(); sync(); });
  return { toggle: () => setOpen(panel.classList.contains('hidden')) };
}
