// Camada "Arquitetura procedural" e o painel de controle dela (tecla B).
// O gerador (engine/archi.js) roda no worker dos blocos; aqui ficam só os parâmetros: a lista vem de
// engine/archi-defs.js (PARAMS, e STYLE_FIELDS para os números de UM estilo). Cada mudança refaz os blocos com
// prédios aos poucos (os atuais ficam na tela até lá), por isso o envio espera o controle parar de mexer.

import { PARAMS, STYLE_FIELDS, STYLES, BASE, archiDefaults } from '../engine/archi-defs.js';

const KEY = 'mapsgame.archi.v1', BALC0 = { p: 0, every: 2, depth: 1.2, wf: 0.85 };
const st = { P: archiDefaults(), world: null, on: false, timer: 0 };
try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && typeof s === 'object') st.P = { ...st.P, ...s, ov: s.ov && typeof s.ov === 'object' ? s.ov : {} }; } catch { /* sem valores guardados */ }

const snapshot = () => JSON.parse(JSON.stringify(st.P));
function push(now) {
  try { localStorage.setItem(KEY, JSON.stringify(st.P)); } catch { /* armazenamento cheio ou bloqueado */ }
  clearTimeout(st.timer);
  if (!st.on || !st.world) return;
  const go = () => st.world.setOption('archi', snapshot());
  if (now) go(); else st.timer = setTimeout(go, 350);
}

export const archiLayer = {
  id: 'archi', group: 'Prédios', name: 'Arquitetura procedural', default: false,
  desc: 'os prédios deixam de ser caixas: cada planta do mapa ganha um estilo (casa vitoriana, prédio paulistano, galpão...) com janelas, varandas e telhado; ajuste no painel Arquitetura (B)',
  enable: ({ world }) => { st.world = world; st.on = true; world.setOption('archi', snapshot()); },
  disable: ({ world }) => { st.world = world; st.on = false; clearTimeout(st.timer); world.setOption('archi', null); },
};

const dec = (step) => (String(step).split('.')[1] || '').length;
const fmt = (d, v) => `${(+v).toFixed(dec(d.step))}${d.unit || ''}`;
// valor de um campo do estilo (caminho "win.0", "balc.depth") antes dos ajustes do painel
function styleBase(id, path) {
  const S = { ...BASE, ...STYLES[id] }, [a, b] = path.split('.');
  if (b === undefined) return S[a];
  if (a === 'balc') return (S.balc && S.balc[b]) ?? BALC0[b];
  return S[a]?.[+b];
}

/** Monta o painel dentro de `panel`; devolve { toggle }. `layer` = { get(), set(on) } da camada. */
export function initArchiPanel(panel, layer) {
  panel.innerHTML = `<div class="lp-head"><strong>🏛️ Arquitetura procedural</strong><button type="button" data-close title="Fechar (B)">✕</button></div>
    <label class="ap-master" title="${archiLayer.desc}"><input type="checkbox" data-on /> <span>Camada ligada<br><small>prédio = planta do mapa × estilo × parâmetros</small></span></label>
    <div class="tp-body"></div>
    <div class="tp-actions"><button type="button" data-reset title="Volta todos os valores ao padrão, incluídos os ajustes por estilo (duplo clique num controle volta só ele)">Restaurar padrões</button></div>`;
  const body = panel.querySelector('.tp-body'), master = panel.querySelector('[data-on]');
  const rows = [];
  const range = (sec, d, get, set) => {
    const label = document.createElement('label');
    label.className = 'tp-row'; label.title = d.desc || '';
    label.innerHTML = `<span class="tp-name">${d.name}</span><output></output><input type="range" min="${d.min}" max="${d.max}" step="${d.step}" />`;
    const inp = label.querySelector('input'), out = label.querySelector('output');
    const show = () => { const v = get(); inp.value = v; out.textContent = fmt(d, v); out.classList.toggle('tp-changed', Math.abs(v - d.def()) > 1e-9); };
    inp.addEventListener('input', () => { set(parseFloat(inp.value)); show(); push(); });
    inp.addEventListener('change', () => inp.blur()); // devolve o teclado para a câmera
    label.addEventListener('dblclick', (e) => { e.preventDefault(); set(null); show(); push(); });
    sec.appendChild(label);
    return show;
  };
  let group = null, sec = null, styleSec = null;
  const section = (title) => { const s = document.createElement('section'); s.className = 'tp-sec'; s.innerHTML = `<div class="lp-group">${title}</div>`; body.appendChild(s); return s; };
  // números do estilo escolhido: só aparecem quando o seletor "Estilo" não está em automático
  const buildStyle = () => {
    const id = st.P.style;
    styleSec.innerHTML = '';
    styleSec.hidden = !STYLES[id];
    if (!STYLES[id]) return;
    const s = STYLES[id];
    styleSec.innerHTML = `<div class="lp-group">Este estilo · ${s.n}</div><p class="ap-note">porte: ${s.cls.join(', ')} · uso: ${s.use.join(', ')}. Os valores abaixo mudam só este estilo e ficam guardados com ele.</p>`;
    for (const [path, name, min, max, step] of STYLE_FIELDS) {
      const b0 = styleBase(id, path);
      if (typeof b0 !== 'number') continue;
      range(styleSec, { name, min, max, step, def: () => b0 },
        () => st.P.ov[id]?.[path] ?? b0,
        (v) => { const o = (st.P.ov[id] = st.P.ov[id] || {}); if (v === null || Math.abs(v - b0) < 1e-9) delete o[path]; else o[path] = v; if (!Object.keys(o).length) delete st.P.ov[id]; })();
    }
  };
  for (const d of PARAMS) {
    if (d.group !== group) { group = d.group; sec = section(group); }
    if (d.type === 'select') {
      const label = document.createElement('label');
      label.className = 'tp-row ap-sel'; label.title = d.desc || '';
      label.innerHTML = `<span class="tp-name">${d.name}</span><select>${d.options.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select>`;
      const selEl = label.querySelector('select');
      selEl.addEventListener('change', () => { st.P[d.id] = selEl.value; selEl.blur(); if (d.id === 'style') buildStyle(); push(true); });
      rows.push(() => { selEl.value = st.P[d.id]; if (selEl.value !== st.P[d.id]) { st.P[d.id] = d.def; selEl.value = d.def; } });
      sec.appendChild(label);
    } else if (d.type === 'bool') {
      const label = document.createElement('label');
      label.title = d.desc || '';
      label.innerHTML = `<input type="checkbox" /> <span>${d.name}<br><small>${d.desc || ''}</small></span>`;
      const box = label.querySelector('input');
      box.addEventListener('change', () => { st.P[d.id] = box.checked; box.blur(); push(true); });
      rows.push(() => { box.checked = !!st.P[d.id]; });
      sec.appendChild(label);
    } else rows.push(range(sec, { ...d, def: () => d.def }, () => +st.P[d.id], (v) => { st.P[d.id] = v === null ? d.def : v; }));
    if (d.id === 'seed') { styleSec = document.createElement('section'); styleSec.className = 'tp-sec'; body.appendChild(styleSec); }
  }
  const sync = () => { for (const f of rows) f(); buildStyle(); master.checked = layer.get(); };
  sync();
  master.addEventListener('change', () => { layer.set(master.checked); master.blur(); });
  const setOpen = (open) => { panel.classList.toggle('hidden', !open); if (open) master.checked = layer.get(); };
  panel.querySelector('[data-close]').addEventListener('click', () => setOpen(false));
  panel.querySelector('[data-reset]').addEventListener('click', (e) => { e.currentTarget.blur(); st.P = archiDefaults(); sync(); push(true); });
  return { toggle: () => setOpen(panel.classList.contains('hidden')) };
}
