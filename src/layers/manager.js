// Camadas de melhoria: cada melhoria visual é um módulo que pode ser ligado/desligado na hora.
// Uma camada é { id, name, desc, group, default, enable(ctx), disable(ctx), update?(ctx, dt) }.
// Opcionais: parent (id da camada-mãe: aparece recuada logo abaixo dela), color (quadrado de legenda) e
// hidden (fora da lista do painel: o controle dela fica em outra tela, que usa set()).
// O estado fica salvo no navegador (localStorage).

const STORE = 'mapsgame.layers.v1';

export class LayerManager {
  constructor(ctx, panel) {
    this.ctx = ctx;
    this.panel = panel;
    this.list = [];
    this.on = new Set();
    try { this.saved = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { this.saved = {}; }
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
    this.ctx.onLayersChanged?.();
  }

  update(dt) {
    for (const l of this.list) if (this.on.has(l.id)) l.update?.(this.ctx, dt);
  }

  render() {
    const p = this.panel;
    p.innerHTML = '<div class="lp-head"><strong>🗂️ Camadas de melhoria</strong><button type="button" data-close title="Fechar (L)">✕</button></div>';
    let group = null;
    for (const l of this.list) {
      if (l.hidden) continue;
      if (l.group !== group) {
        group = l.group;
        p.insertAdjacentHTML('beforeend', `<div class="lp-group">${group}</div>`);
      }
      const label = document.createElement('label');
      label.title = l.desc || '';
      if (l.parent) label.className = 'lp-child';
      label.innerHTML = `<input type="checkbox" ${this.on.has(l.id) ? 'checked' : ''}/>${l.color ? `<i class="lp-swatch" style="background:${l.color}"></i>` : ''} <span>${l.name}${l.desc ? `<br><small>${l.desc}</small>` : ''}</span>`;
      label.querySelector('input').addEventListener('change', (e) => this.set(l.id, e.target.checked));
      p.appendChild(label);
    }
    p.querySelector('[data-close]').addEventListener('click', () => p.classList.add('hidden'));
  }
}
