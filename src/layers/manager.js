// Camadas de melhoria: cada melhoria visual é um módulo que pode ser ligado/desligado na hora.
// Uma camada é { id, name, desc, group, default, enable(ctx), disable(ctx), update?(ctx, dt) }.
// Opcionais: parent (id da camada de que ela depende: aparece recuada abaixo dela, em qualquer profundidade, e fica
// apagada enquanto a mãe está desligada), color (quadrado de legenda) e hidden (fora da lista do painel: o controle
// dela fica em outra tela, que usa set()).
// O estado fica salvo no navegador (localStorage).
//
// Hierarquia do painel: categoria (GROUPS, do chão para cima: o lugar, o que está construído nele, o que se move,
// o ar e por fim a câmera) → camada → camadas que dependem dela. A ordem das categorias é a de GROUPS, não a de add().

const STORE = 'mapsgame.layers.v1';
const STORE_CLOSED = 'mapsgame.layers.closed.v1';

export const GROUPS = [
  'Terreno e água', // o relevo e o que corre nele
  'Vegetação', // o que cresce no chão livre
  'Prédios', // volumes e fachadas
  'Vias', // ruas, calçadas, trilhos e pistas
  'Sinalização e iluminação', // o que fica fixo na via: semáforo, placa, pintura, poste
  'Trânsito', // o que anda ou estaciona nas vias
  'Céu e ar', // céu, nuvens e o ar entre a câmera e a cidade
  'Câmera', // o que a lente faz com a imagem pronta
  'Desempenho', // trocar qualidade por quadros por segundo
];

export class LayerManager {
  constructor(ctx, panel) {
    this.ctx = ctx;
    this.panel = panel;
    this.list = [];
    this.on = new Set();
    this.rows = null; // [{ l, label }] das camadas no painel
    try { this.saved = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { this.saved = {}; }
    try { this.closed = new Set(JSON.parse(localStorage.getItem(STORE_CLOSED) || '[]')); } catch { this.closed = new Set(); }
  }

  add(...layers) {
    for (const l of layers) {
      this.list.push(l);
      const want = this.saved[l.id] ?? l.default ?? true;
      if (want) this.set(l.id, true, false); else l.disable?.(this.ctx);
    }
    this.render();
    return this;
  }

  set(id, on, save = true) {
    const l = this.list.find((x) => x.id === id);
    if (!l || on === this.on.has(id)) return;
    if (on) { this.on.add(id); l.enable?.(this.ctx); } else { this.on.delete(id); l.disable?.(this.ctx); }
    if (save) {
      this.saved[id] = on;
      try { localStorage.setItem(STORE, JSON.stringify(this.saved)); } catch { /* sem armazenamento */ }
    }
    this.sync();
    this.ctx.onLayersChanged?.();
  }

  update(dt) {
    for (const l of this.list) if (this.on.has(l.id)) l.update?.(this.ctx, dt);
  }

  render() {
    const p = this.panel, top = p.querySelector('.lp-top'); // bloco fixo no topo (hora do dia, app.js): sobrevive ao redesenho
    p.innerHTML = '<div class="lp-head"><strong>🗂️ Camadas de melhoria</strong><button type="button" data-close title="Fechar (L)">✕</button></div>';
    if (top) p.appendChild(top);
    const shown = this.list.filter((l) => !l.hidden);
    const byId = new Map(shown.map((l) => [l.id, l]));
    const kids = (l) => shown.filter((x) => x.parent === l.id);
    const names = [...GROUPS, ...new Set(shown.map((l) => l.group).filter((g) => !GROUPS.includes(g)))];
    this.rows = [];
    this.secs = [];
    for (const group of names) {
      const roots = shown.filter((l) => l.group === group && !byId.has(l.parent));
      if (!roots.length) continue;
      const sec = document.createElement('details');
      sec.className = 'lp-sec';
      sec.open = !this.closed.has(group);
      sec.innerHTML = `<summary class="lp-group">${group}<span class="lp-count"></span></summary>`;
      sec.addEventListener('toggle', () => {
        if (sec.open) this.closed.delete(group); else this.closed.add(group);
        try { localStorage.setItem(STORE_CLOSED, JSON.stringify([...this.closed])); } catch { /* sem armazenamento */ }
      });
      const rows = [];
      const put = (l, depth) => {
        const label = document.createElement('label');
        label.title = l.desc || '';
        if (depth) { label.className = 'lp-child'; label.style.setProperty('--d', depth); }
        label.innerHTML = `<input type="checkbox"/>${l.color ? `<i class="lp-swatch" style="background:${l.color}"></i>` : ''} <span>${l.name}${l.desc ? `<br><small>${l.desc}</small>` : ''}</span>`;
        label.querySelector('input').addEventListener('change', (e) => this.set(l.id, e.target.checked));
        sec.appendChild(label);
        rows.push({ l, label });
        for (const k of kids(l)) put(k, depth + 1);
      };
      for (const l of roots) put(l, 0);
      p.appendChild(sec);
      this.rows.push(...rows);
      this.secs.push({ count: sec.querySelector('.lp-count'), rows });
    }
    p.querySelector('[data-close]').addEventListener('click', () => p.classList.add('hidden'));
    this.sync();
  }

  /** põe o painel de acordo com o estado: caixas marcadas, filhas de mãe desligada apagadas, contagem por categoria */
  sync() {
    if (!this.rows) return;
    const byId = new Map(this.list.map((l) => [l.id, l]));
    const blocked = (l) => { for (let a = byId.get(l.parent); a; a = byId.get(a.parent)) if (!this.on.has(a.id)) return true; return false; };
    for (const { l, label } of this.rows) {
      label.querySelector('input').checked = this.on.has(l.id);
      label.classList.toggle('lp-off', blocked(l));
    }
    for (const s of this.secs) s.count.textContent = `${s.rows.filter((r) => this.on.has(r.l.id) && !blocked(r.l)).length}/${s.rows.length}`;
  }
}
